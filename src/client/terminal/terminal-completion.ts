import type { Terminal } from "@xterm/xterm";
import {
  terminalPromptOsc,
  type TerminalCompletionRequest,
  type TerminalCompletionResult,
} from "../../shared/project-terminal";
import { terminalWord } from "./completion-word";

export interface TerminalMenu {
  kind: TerminalCompletionRequest["kind"];
  items: { label: string; insert: string }[];
  highlight: number;
  selected: number;
  pick(index: number): void;
  position: {
    left: number;
    top?: number;
    bottom?: number;
    width: number;
    maxHeight: number;
  };
}

// Check the shell's actual echo, not just keystrokes. Do not offer completions
// in a password prompt, an alternate screen, or while viewing scrollback.
function echoed(term: Terminal, text: string) {
  const b = term.buffer.active;
  if (
    b.type !== "normal" ||
    b.baseY !== b.viewportY ||
    term.textarea !== document.activeElement ||
    term.hasSelection()
  )
    return false;
  let row = b.baseY + b.cursorY;
  let line = b.getLine(row);
  let before = line?.translateToString(false, 0, b.cursorX) ?? "";
  while (line?.isWrapped && before.length < text.length && row > 0) {
    line = b.getLine(--row);
    before = (line?.translateToString(false) ?? "") + before;
  }
  return before.endsWith(text);
}

function position(
  term: Terminal,
  host: HTMLElement,
  highlight: number,
  labels: string[],
) {
  const screen = host.querySelector(".xterm-screen")?.getBoundingClientRect();
  if (!screen?.width || !screen.height) return;
  const rect = host.getBoundingClientRect();
  const cell = screen.width / term.cols;
  const row = screen.height / term.rows;
  const { cursorX, cursorY } = term.buffer.active;
  const x = screen.left - rect.left + (cursorX - highlight) * cell;
  const y = screen.top - rect.top + cursorY * row;
  const below = rect.height - y - row - 5;
  const above = y - 5;
  const height = Math.min(7, labels.length) * 28 + 10;
  const up = below < height && above > below;
  const maxHeight = Math.min(height, up ? above : below);
  const width = Math.min(
    rect.width,
    Math.max(
      244,
      Math.min(440, Math.max(...labels.map((s) => s.length)) * cell + 96),
    ),
  );
  if (maxHeight < 38) return;
  return {
    width,
    maxHeight,
    left: Math.max(0, Math.min(x - 30, rect.width - width)),
    ...(up ? { bottom: rect.height - above } : { top: y + row + 5 }),
  };
}

export function attachTerminalCompletion(
  term: Terminal,
  host: HTMLElement,
  socket: WebSocket,
  promptId: string,
  render: (menu?: TerminalMenu) => void,
  signal: AbortSignal,
) {
  let input: string | undefined;
  let timer: ReturnType<typeof setTimeout>;
  let serial = 0;
  let menu: TerminalMenu | undefined;

  function dismiss() {
    clearTimeout(timer);
    serial++;
    if (menu) {
      menu = undefined;
      render();
    }
  }

  term.parser.registerOscHandler(terminalPromptOsc, (data) => {
    if (!data.startsWith(promptId + ";")) return false;
    dismiss();
    input = undefined;
    if (socket.readyState === WebSocket.OPEN && data.length <= 65536) {
      socket.send(JSON.stringify({ type: "prompt", data }));
      input = "";
    }
    return true;
  });

  function suggest() {
    if (!input || socket.readyState !== WebSocket.OPEN || !echoed(term, input))
      return;
    const word = terminalWord(input);
    if (!word) return;
    // Don't obscure a fresh argument for every command with an empty list prefix.
    if (
      !word.prefix &&
      !/(?:^|\s)(?:cd|pushd|ls|rmdir|du|tree|find)\s+$/.test(input)
    )
      return;
    socket.send(
      JSON.stringify({
        type: "complete",
        id: ++serial,
        kind: word.kind,
        prefix: word.prefix,
      } satisfies TerminalCompletionRequest),
    );
  }

  term.onData((data) => {
    dismiss();
    if (input === undefined) return;
    const text = data.replace(/^\x1b\[200~([^\r\n]*)\x1b\[201~$/, "$1");
    if (text === "\x7f" || text === "\b")
      input = Array.from(input).slice(0, -1).join("");
    else if (text === "\x15") input = "";
    else if (/\p{Cc}/u.test(text) || input.length + text.length > 4096) {
      // Enter, control sequences, editing in the middle of a command and
      // native completion all hand control back to the shell until its next prompt.
      input = undefined;
      return;
    } else input += text;
    if (input) timer = setTimeout(suggest, 90);
  });

  function pick(index: number) {
    const item = menu?.items[index];
    dismiss();
    if (item && input && echoed(term, input)) term.input(item.insert, true);
  }

  term.attachCustomKeyEventHandler((event) => {
    if (
      !menu ||
      event.type !== "keydown" ||
      event.isComposing ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey ||
      event.shiftKey
    )
      return true;
    const { key } = event;
    if (!["ArrowDown", "ArrowUp", "Tab", "Escape"].includes(key)) return true;
    if (!input || !echoed(term, input)) {
      dismiss();
      return true;
    }
    event.preventDefault();
    event.stopPropagation();
    if (key === "Escape") dismiss();
    else if (key === "Tab") pick(menu.selected);
    else {
      const count = menu.items.length;
      const selected =
        (menu.selected + count + (key === "ArrowDown" ? 1 : -1)) % count;
      menu = { ...menu, selected };
      render(menu);
    }
    return false;
  });
  term.textarea?.addEventListener("blur", dismiss, { signal });
  term.onResize(() => {
    if (!menu) return;
    const location = position(
      term,
      host,
      menu.highlight,
      menu.items.map((item) => item.label),
    );
    if (!location) return dismiss();
    menu = { ...menu, position: location };
    render(menu);
  });
  term.onScroll(() => {
    if (term.buffer.active.baseY !== term.buffer.active.viewportY) dismiss();
  });
  term.onSelectionChange(() => {
    if (term.hasSelection()) dismiss();
  });
  signal.addEventListener("abort", dismiss, { once: true });

  return {
    dismiss,
    receive({ id, candidates }: TerminalCompletionResult) {
      if (id !== serial || !input || !echoed(term, input)) return;
      const word = terminalWord(input);
      if (!word) return;
      const start = word.prefix.lastIndexOf("/") + 1;
      const highlight = word.prefix.length - start;
      const items = candidates.flatMap((candidate) => {
        const insert = word.suffix(candidate);
        return insert ? [{ label: candidate.slice(start), insert }] : [];
      });
      if (!items.length) return;
      const location = position(
        term,
        host,
        highlight,
        items.map((item) => item.label),
      );
      if (!location) return;
      menu = {
        kind: word.kind,
        items,
        highlight,
        selected: 0,
        position: location,
        pick,
      };
      render(menu);
    },
  };
}
