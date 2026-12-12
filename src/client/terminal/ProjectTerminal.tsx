import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Folder, Terminal as CommandIcon } from "@phosphor-icons/react";
import { Terminal, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import {
  terminalProtocol,
  terminalPasteLimit,
} from "../../shared/project-terminal";
import { api } from "../api";
import { useAppearance } from "../appearance";
import { completionFont } from "../editor-completion-theme";
import {
  attachTerminalCompletion,
  type TerminalMenu,
} from "./terminal-completion";
import "@xterm/xterm/css/xterm.css";
import "./terminal.css";

function terminalTheme(): ITheme {
  const root = document.documentElement;
  const style = getComputedStyle(root);
  const color = (name: string) => style.getPropertyValue(name).trim();
  const light = root.dataset.theme === "light";
  return {
    background: color("--bg"),
    foreground: color("--text"),
    cursor: color("--accent"),
    cursorAccent: color("--bg"),
    selectionBackground: light ? "#9bb2df80" : "#8ba5b466",
    black: light ? "#25272a" : "#36383e",
    red: light ? "#a52c3b" : "#ed8591",
    green: light ? "#29663b" : "#90c99a",
    yellow: light ? "#835c12" : "#e4be7c",
    blue: light ? "#355d9a" : "#8cb3e5",
    magenta: light ? "#83438d" : "#caa3df",
    cyan: light ? "#216a73" : "#8dc6c7",
    white: light ? "#656c77" : "#d2d6dc",
    ...(light && {
      brightBlack: "#5c6470",
      brightRed: "#ac283d",
      brightGreen: "#296439",
      brightYellow: "#785409",
      brightBlue: "#355d9a",
      brightMagenta: "#83438d",
      brightCyan: "#166772",
      brightWhite: "#37404e",
    }),
  };
}

export default function ProjectTerminal({ active }: { active: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal>(null);
  const appearance = useAppearance();
  const [generation, setGeneration] = useState(0);
  const [status, setStatus] = useState("");
  const [ended, setEnded] = useState(false);
  const [menu, setMenu] = useState<TerminalMenu>();
  const listId = useId();

  useLayoutEffect(() => {
    const textarea = terminal.current?.textarea;
    if (!textarea || !menu) return;
    const id = listId + "-" + menu.selected;
    textarea.setAttribute("aria-controls", listId);
    textarea.setAttribute("aria-activedescendant", id);
    document.getElementById(id)?.scrollIntoView({ block: "nearest" });
    return () => {
      textarea.removeAttribute("aria-controls");
      textarea.removeAttribute("aria-activedescendant");
    };
  }, [menu, listId]);

  useEffect(() => {
    const element = host.current!;
    const abort = new AbortController();
    const term = new Terminal({
      cursorBlink: true,
      fontFamily: completionFont,
      fontSize: 13,
      lineHeight: 1.2,
      theme: terminalTheme(),
      scrollback: 10000,
      minimumContrastRatio: 4.5,
      macOptionIsMeta: true,
    });
    terminal.current = term;
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(element);
    if (term.textarea)
      term.textarea.setAttribute("aria-label", "Ввод в терминал");
    function resize() {
      if (!abort.signal.aborted && element.clientWidth && element.clientHeight)
        fit.fit();
    }
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    void document.fonts?.load('13px "JetBrains Mono"').then(resize);

    let socket: WebSocket | undefined;
    let completion: ReturnType<typeof attachTerminalCompletion> | undefined;
    let connecting = true;
    let initialSize = 0;
    const initialInput: Uint8Array<ArrayBuffer>[] = [];
    function sendBytes(bytes: Uint8Array<ArrayBuffer>) {
      if (bytes.length > terminalPasteLimit) {
        setStatus("Слишком большая вставка. Вставьте до 1 МиБ за раз.");
        return;
      }
      if (connecting) {
        if (
          initialSize + bytes.length > terminalPasteLimit ||
          initialInput.length >= 2048
        ) {
          setStatus("Дождитесь подключения терминала и повторите ввод.");
          return;
        }
        initialInput.push(bytes);
        initialSize += bytes.length;
        return;
      }
      if (socket?.readyState !== WebSocket.OPEN) return;
      if (socket.bufferedAmount + bytes.length > 2 * terminalPasteLimit) {
        setStatus(
          "Терминал ещё обрабатывает предыдущий ввод. Повторите вставку позже.",
        );
        return;
      }
      setStatus("");
      socket.send(bytes);
    }
    const encoder = new TextEncoder();
    term.onData((data) => sendBytes(encoder.encode(data)));
    term.onBinary((data) =>
      sendBytes(Uint8Array.from(data, (char) => char.charCodeAt(0))),
    );
    const sendSize = () => {
      if (socket?.readyState === WebSocket.OPEN)
        socket.send(
          JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }),
        );
    };
    term.onResize(sendSize);
    function finish(message: string) {
      if (abort.signal.aborted) return;
      connecting = false;
      initialInput.length = 0;
      completion?.dismiss();
      term.options.disableStdin = true;
      setStatus(message);
      setEnded(true);
    }
    setEnded(false);
    setStatus("Подключение…");
    void api<{ token: string; promptId?: string }>("/api/terminal/tickets", {
      method: "POST",
      signal: abort.signal,
      body: JSON.stringify({ cols: term.cols, rows: term.rows }),
    })
      .then(({ token, promptId }) => {
        if (abort.signal.aborted) return;
        const url = new URL("/api/terminal/socket", window.location.href);
        url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
        const connection = new WebSocket(url, [terminalProtocol, token]);
        socket = connection;
        if (promptId) {
          completion = attachTerminalCompletion(
            term,
            element,
            connection,
            promptId,
            setMenu,
            abort.signal,
          );
        }
        connection.binaryType = "arraybuffer";
        connection.onopen = () => {
          connecting = false;
          sendSize();
          if (initialSize) {
            // Flush bytes typed or pasted while the POST and upgrade were pending
            // as one input operation, before any subsequent keyboard event.
            const first = new Uint8Array(initialSize);
            let offset = 0;
            for (const part of initialInput) {
              first.set(part, offset);
              offset += part.length;
            }
            initialInput.length = 0;
            initialSize = 0;
            sendBytes(first);
          }
          setStatus("");
        };
        connection.onmessage = ({
          data,
        }: MessageEvent<ArrayBuffer | string>) => {
          if (typeof data === "string") {
            if (data === "input-full") {
              completion?.dismiss();
              setStatus(
                "Программа ещё не прочитала предыдущий ввод. Повторите ввод позже.",
              );
            } else if (data.startsWith("{")) {
              const result = JSON.parse(data);
              if (result.type === "completions") completion?.receive(result);
            }
            return;
          }
          const bytes = new Uint8Array(data);
          term.write(bytes, () => {
            if (connection.readyState === WebSocket.OPEN)
              connection.send(
                JSON.stringify({ type: "ack", bytes: bytes.byteLength }),
              );
          });
        };
        connection.onclose = ({ code, reason }) => {
          if (code === 1000 && /^exit:\d+$/.test(reason))
            finish(`Оболочка завершилась с кодом ${reason.slice(5)}`);
          else if (code === 1000 && /^signal:\d+$/.test(reason))
            finish(`Оболочка завершилась по сигналу ${reason.slice(7)}`);
          else if (reason === "spawn")
            finish("Не удалось запустить оболочку проекта");
          else if (reason === "expired") finish("Локальная сессия завершена");
          else finish("Соединение с терминалом закрыто");
        };
      })
      .catch((error: unknown) =>
        finish(
          error instanceof Error
            ? error.message
            : "Не удалось открыть терминал",
        ),
      );
    return () => {
      abort.abort();
      observer.disconnect();
      if (socket) {
        socket.onopen = socket.onmessage = socket.onclose = null;
        socket.close();
      }
      terminal.current = null;
      term.dispose();
    };
  }, [generation]);

  useEffect(() => {
    if (terminal.current) terminal.current.options.theme = terminalTheme();
  }, [appearance]);
  useEffect(() => {
    if (!active) return;
    terminal.current?.focus();
    const frame = requestAnimationFrame(() => terminal.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [active, generation]);

  return (
    <section className="project-terminal" aria-label="Терминал проекта">
      <div className="project-terminal-body">
        <div className="project-terminal-viewport" ref={host} />
        {menu && (
          <div
            id={listId}
            className="terminal-completions"
            style={{ ...menu.position, fontFamily: completionFont }}
            role="listbox"
            aria-label={menu.kind === "directory" ? "Каталоги" : "Команды"}
            onMouseDown={(event) => event.preventDefault()}
          >
            {menu.items.map(({ label }, index) => (
              <div
                key={label}
                id={listId + "-" + index}
                role="option"
                aria-selected={menu.selected === index}
                onClick={() => menu.pick(index)}
                title={label}
              >
                {menu.kind === "directory" ? (
                  <Folder size={16} aria-hidden="true" />
                ) : (
                  <CommandIcon size={16} aria-hidden="true" />
                )}
                <span>
                  <strong>{label.slice(0, menu.highlight)}</strong>
                  {label.slice(menu.highlight)}
                </span>
                {menu.selected === index && <kbd aria-hidden="true">Tab</kbd>}
              </div>
            ))}
          </div>
        )}
      </div>
      {status && (
        <footer className="project-terminal-status">
          <span role="status">{status}</span>
          {ended && (
            <button
              type="button"
              className="small secondary"
              onClick={() => setGeneration((n) => n + 1)}
            >
              Запустить снова
            </button>
          )}
        </footer>
      )}
    </section>
  );
}
