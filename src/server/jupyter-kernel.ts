import { randomUUID } from "node:crypto";
import { stripVTControlCharacters } from "node:util";
import {
  isJupyterKeywordArgument,
  type JupyterCompletion,
  type JupyterCompletionItem,
  type JupyterExecution,
  type JupyterInspection,
} from "../shared/jupyter.js";
import { problem } from "./project-store.js";
import { JUPYTER_MAX_BYTES, type JupyterTunnel } from "./jupyter-ssh.js";
import { JupyterProgress } from "./jupyter-progress.js";

interface KernelMessage {
  channel?: string;
  header?: { msg_type?: string };
  parent_header?: { msg_id?: string };
  content?: Record<string, unknown>;
}
type Output = Record<string, unknown>;

export class CellExecution {
  private outputs: Output[] = [];
  private progress = new JupyterProgress();
  private displays = new Map<string, Output[]>();
  private waitForOutput = false;
  private sawIdle = false;
  private sawReply = false;
  private executionCount: number | null = null;
  private status?: "ok" | "error";

  constructor(readonly requestId: string) {}

  private clear() {
    this.outputs = [];
    this.progress.clear();
    this.displays.clear();
    this.waitForOutput = false;
  }

  consume(message: KernelMessage) {
    if (message.parent_header?.msg_id !== this.requestId) return false;
    const type = message.header?.msg_type;
    const content = message.content ?? {};
    if (message.channel === "shell" && type === "execute_reply") {
      if (content.status === "abort" || content.status === "aborted")
        throw problem(409, "Ядро отменило выполнение ячейки.");
      this.sawReply = true;
      if (content.status === "ok" || content.status === "error")
        this.status = content.status;
      if (typeof content.execution_count === "number")
        this.executionCount = content.execution_count;
    } else if (message.channel === "iopub") {
      this.receiveOutput(type, content);
    }
    return this.sawReply && this.sawIdle;
  }

  private receiveOutput(
    type: string | undefined,
    content: Record<string, unknown>,
  ) {
    if (type === "status") {
      this.sawIdle ||= content.execution_state === "idle";
      return;
    }
    if (type === "clear_output") {
      if (content.wait) this.waitForOutput = true;
      else this.clear();
      return;
    }
    if (type === "comm_open" || type === "comm_msg" || type === "comm_close") {
      this.progress.receive(type, content);
      return;
    }
    if (
      !type ||
      ![
        "display_data",
        "execute_result",
        "update_display_data",
        "error",
        "stream",
      ].includes(type)
    )
      return;
    if (this.waitForOutput) this.clear();
    if (type !== "update_display_data") this.progress.display(content.data);
    if (type === "stream") {
      this.outputs.push({
        output_type: type,
        name: content.name,
        text: content.text,
      });
    } else if (type === "error") {
      this.outputs.push({
        output_type: type,
        ename: content.ename,
        evalue: content.evalue,
        traceback: content.traceback,
      });
    } else {
      const displayId = (
        content.transient as { display_id?: string } | undefined
      )?.display_id;
      const bundle = { data: content.data, metadata: content.metadata ?? {} };
      if (type === "update_display_data") {
        const previousOutputs = this.displays.get(displayId ?? "") ?? [];
        for (const previous of previousOutputs) {
          this.progress.replace(previous.data);
          Object.assign(previous, bundle);
        }
        if (previousOutputs.length) this.progress.display(content.data);
      } else {
        const output: Output = { output_type: type, ...bundle };
        if (type === "execute_result")
          output.execution_count = content.execution_count;
        this.outputs.push(output);
        if (displayId) {
          const previous = this.displays.get(displayId) ?? [];
          previous.push(output);
          this.displays.set(displayId, previous);
        }
      }
    }
  }

  // Only inspect the active text stream on demand. Leave the notebook and
  // project event log untouched until the execution finishes.
  streamPreview() {
    const progress = this.progress.preview();
    if (progress) return { output_type: "stream", name: "stdout", text: progress };
    const last = this.outputs.at(-1);
    if (last?.output_type !== "stream") return;
    let remaining = 4096;
    const chunks: string[] = [];
    for (let i = this.outputs.length - 1; i >= 0 && remaining && chunks.length < 128; i--) {
      const part = this.outputs[i];
      if (part.output_type !== "stream" || part.name !== last.name || typeof part.text !== "string") break;
      const text = part.text.slice(-remaining);
      chunks.push(text);
      remaining -= text.length;
    }
    const text = chunks.reverse().join("");
    if (text) return { output_type: "stream", name: last.name === "stderr" ? "stderr" : "stdout", text };
  }

  result(): JupyterExecution {
    return {
      outputs: this.progress.finish(this.outputs),
      executionCount: this.executionCount,
      status: this.status,
    };
  }
}

interface ShellRequest<T> {
  id: string;
  type: "execute_request" | "complete_request" | "inspect_request";
  content: Record<string, unknown>;
  timeoutMs: number;
  timeoutMessage: string;
  maxBytes: number;
  waitForReady?: boolean;
  onSent?: () => void;
  signal?: AbortSignal;
  receive: (message: KernelMessage) => T | undefined;
}

// Only an unanswered handshake can trigger a fresh connection. Never replay
// an execute_request, even if its reply was lost.
const stalledHandshake = new Error("Jupyter readiness probe stalled");
const reconnectAfter = 5;

function requestKernel<T>(
  tunnel: JupyterTunnel,
  kernelId: string,
  session: string,
  request: ShellRequest<T>,
  previousProbes = 0,
) {
  const channel = tunnel.channels(
    "api/kernels/" +
      encodeURIComponent(kernelId) +
      "/channels?session_id=" +
      session,
  );
  return new Promise<T>((resolve, reject) => {
    let bytes = 0;
    let finished = false;
    let sent = false;
    const probes = new Set<string>();
    let shellReady = false,
      iopubReady = false;
    let retry: ReturnType<typeof setInterval> | undefined;
    const timeout = setTimeout(
      () => fail(problem(408, request.timeoutMessage)),
      request.timeoutMs,
    );
    const opening = setTimeout(
      () => fail(problem(408, "Канал ядра Jupyter не открылся за 15 секунд. Проверьте подключение к серверу.")),
      15_000,
    );
    const cancel = () => fail(problem(409, "Запрос к ядру отменён."));
    function close() {
      finished = true;
      clearTimeout(timeout);
      clearTimeout(opening);
      clearInterval(retry);
      request.signal?.removeEventListener("abort", cancel);
      channel.close();
    }
    function fail(error: unknown) {
      if (finished) return;
      close();
      reject(error);
    }
    function connectionLost() {
      const message = sent && request.type === "execute_request"
        ? "Связь с ядром Jupyter прервалась после отправки кода. Исход выполнения неизвестен. Проверьте состояние данных перед повторным запуском."
        : "Связь с ядром Jupyter прервалась. Проверьте подключение и поддержку WebSocket на сервере.";
      fail(problem(422, message, "JUPYTER_KERNEL_DISCONNECTED"));
    }
    channel.addEventListener("error", connectionLost);
    channel.addEventListener("close", connectionLost);
    request.signal?.addEventListener("abort", cancel, { once: true });
    if (request.signal?.aborted) return cancel();
    function send(id: string, type: string, content: Record<string, unknown>) {
      channel.send(
        JSON.stringify({
          channel: "shell",
          header: {
            msg_type: type,
            msg_id: id,
            username: "miracle",
            session,
            date: new Date().toISOString(),
            version: "5.3",
          },
          metadata: {},
          parent_header: {},
          buffers: [],
          content,
        }),
      );
      if (id === request.id) {
        sent = true;
        request.onSent?.();
      }
    }
    // On each connection Jupyter can open the WebSocket before shell and IOPub
    // are both connected. Retry only the side-effect-free readiness probe.
    function probe() {
      if (finished || sent) return;
      if (request.type === "execute_request" && !previousProbes && probes.size >= reconnectAfter)
        return fail(stalledHandshake);
      if (previousProbes + probes.size >= 15)
        return fail(problem(408, "Ядро не готово к выполнению."));
      const id = randomUUID();
      probes.add(id);
      send(id, "kernel_info_request", {});
    }
    channel.addEventListener("open", () => {
      if (finished) return;
      clearTimeout(opening);
      if (request.waitForReady) {
        retry = setInterval(probe, 1000);
        probe();
      } else {
        send(request.id, request.type, request.content);
      }
    });
    channel.addEventListener("message", (event) => {
      if (finished || typeof event.data !== "string") return;
      bytes += Buffer.byteLength(event.data);
      if (bytes > request.maxBytes)
        return fail(problem(413, "Ответ ядра превышает допустимый размер."));
      try {
        const reply: KernelMessage = JSON.parse(event.data);
        if (probes.has(reply.parent_header?.msg_id ?? "")) {
          shellReady ||=
            reply.channel === "shell" &&
            reply.header?.msg_type === "kernel_info_reply";
          iopubReady ||=
            reply.channel === "iopub" &&
            reply.header?.msg_type === "status" &&
            reply.content?.execution_state === "idle";
          if (shellReady && iopubReady) {
            probes.clear();
            clearInterval(retry);
            send(request.id, request.type, request.content);
          }
          return;
        }
        if (reply.parent_header?.msg_id !== request.id) return;
        const result = request.receive(reply);
        if (result !== undefined) {
          close();
          resolve(result);
        }
      } catch (error) {
        fail(
          error instanceof Error && "statusCode" in error
            ? error
            : problem(422, "Ядро вернуло некорректное сообщение."),
        );
      }
    });
  });
}

export function executeRemoteCell(
  tunnel: JupyterTunnel,
  kernelId: string,
  code: string,
  session: string,
  signal?: AbortSignal,
  waitForReady = false,
  onSent?: () => void,
  progress?: (message: string) => void,
  run = new CellExecution(randomUUID()),
) {
  const id = run.requestId;
  const request: ShellRequest<JupyterExecution> = {
    id,
    type: "execute_request",
    waitForReady,
    onSent,
    signal,
    content: {
      code,
      silent: false,
      store_history: true,
      user_expressions: {},
      allow_stdin: false,
      stop_on_error: true,
    },
    timeoutMs: 600_000,
    timeoutMessage: "Ячейка превысила лимит выполнения в 10 минут.",
    maxBytes: JUPYTER_MAX_BYTES,
    receive(message) {
      progress?.(message.header?.msg_type === "status"
        ? String(message.content?.execution_state) : message.header?.msg_type ?? "message");
      return run.consume(message) ? run.result() : undefined;
    },
  };
  // Reusing a session can restore a stalled pair of ZMQ channels. A fresh
  // session reconnects to the same kernel without resetting its variables.
  return requestKernel(tunnel, kernelId, session, request).catch((error) => {
    if (error !== stalledHandshake) throw error;
    return requestKernel(tunnel, kernelId, randomUUID(), request, reconnectAfter);
  });
}

function boundedMatches(matches: string[]) {
  const limit = 500;
  if (matches.length <= limit) return matches;
  // IPython mixes callable arguments with hundreds of global names. Keep the
  // kernel's ordering within both groups, including on kernels without metadata.
  const parameters: string[] = [], others: string[] = [];
  for (const match of matches) {
    if (isJupyterKeywordArgument(match)) {
      parameters.push(match);
      if (parameters.length === limit) break;
    } else if (others.length < limit) {
      others.push(match);
    }
  }
  return parameters.concat(others.slice(0, limit - parameters.length));
}

function completionItems(metadata: unknown, matches: string[]) {
  if (
    !metadata ||
    typeof metadata !== "object" ||
    !("_jupyter_types_experimental" in metadata)
  )
    return [];
  const entries = metadata._jupyter_types_experimental;
  if (!Array.isArray(entries)) return [];
  const remaining = new Set(matches);
  const items: JupyterCompletionItem[] = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== "object" || !remaining.has(entry.text))
      continue;
    const type =
      typeof entry.type === "string" &&
      /^[a-z][a-z0-9_-]{0,31}$/i.test(entry.type)
        ? entry.type
        : undefined;
    const signature =
      typeof entry.signature === "string"
        ? entry.signature.slice(0, 512).replace(/\s+/g, " ").trim()
        : undefined;
    if (!type && !signature) continue;
    items.push({
      text: entry.text,
      ...(type && { type }),
      ...(signature && { signature }),
    });
    remaining.delete(entry.text);
    if (!remaining.size) break;
  }
  return items;
}

function kernelCursorPosition(code: string, cursorPos: number) {
  // CodeMirror uses UTF-16 offsets; Jupyter 5.2+ uses Unicode code points.
  if (
    !Number.isInteger(cursorPos) ||
    cursorPos < 0 ||
    cursorPos > code.length ||
    (/[\uD800-\uDBFF]/.test(code.charAt(cursorPos - 1)) &&
      /[\uDC00-\uDFFF]/.test(code.charAt(cursorPos)))
  )
    throw problem(400, "Недопустимая позиция курсора.");
  return Array.from(code.slice(0, cursorPos)).length;
}

export function completeRemoteCell(
  tunnel: JupyterTunnel,
  kernelId: string,
  code: string,
  cursorPos: number,
  session: string,
  signal: AbortSignal,
  waitForReady = false,
): Promise<JupyterCompletion> {
  const position = kernelCursorPosition(code, cursorPos);
  const points = Array.from(code);
  return requestKernel(tunnel, kernelId, session + "-completion", {
    id: randomUUID(),
    type: "complete_request",
    waitForReady,
    content: { code, cursor_pos: position },
    signal,
    timeoutMs: waitForReady ? 23_000 : 8_000,
    timeoutMessage: "Ядро не успело подготовить подсказки.",
    maxBytes: 2 * 1024 * 1024,
    receive(message) {
      if (
        message.channel !== "shell" ||
        message.header?.msg_type !== "complete_reply"
      )
        return;
      const {
        status,
        matches,
        cursor_start: start,
        cursor_end: end,
      } = message.content ?? {};
      if (
        status !== "ok" ||
        !Array.isArray(matches) ||
        !matches.every((item) => typeof item === "string") ||
        typeof start !== "number" ||
        !Number.isInteger(start) ||
        start < 0 ||
        start > position ||
        typeof end !== "number" ||
        !Number.isInteger(end) ||
        end < position ||
        end > points.length
      )
        throw problem(422, "Ядро вернуло некорректные подсказки.");
      const candidates = boundedMatches(matches);
      const items = completionItems(message.content?.metadata, candidates);
      return {
        matches: candidates,
        ...(items.length > 0 && { items }),
        cursorStart: points.slice(0, start).join("").length,
        cursorEnd: points.slice(0, end).join("").length,
      };
    },
  });
}

export function inspectRemoteCell(
  tunnel: JupyterTunnel,
  kernelId: string,
  code: string,
  cursorPos: number,
  session: string,
  signal: AbortSignal,
  waitForReady = false,
): Promise<JupyterInspection> {
  const position = kernelCursorPosition(code, cursorPos);
  return requestKernel(tunnel, kernelId, session + "-inspect", {
    id: randomUUID(),
    type: "inspect_request",
    waitForReady,
    content: { code, cursor_pos: position, detail_level: 0 },
    signal,
    timeoutMs: waitForReady ? 23_000 : 8_000,
    timeoutMessage: "Ядро не успело подготовить подсказку по параметрам.",
    maxBytes: 2 * 1024 * 1024,
    receive(message) {
      if (message.channel !== "shell" || message.header?.msg_type !== "inspect_reply") return;
      const { status, found, data } = message.content ?? {};
      if (status !== "ok" || typeof found !== "boolean")
        throw problem(422, "Ядро вернуло некорректную подсказку по параметрам.");
      if (!found || !data || typeof data !== "object" || !("text/plain" in data))
        return { text: null };
      const plain = data["text/plain"];
      const text = typeof plain === "string" ? plain :
        Array.isArray(plain) && plain.every(line => typeof line === "string") ? plain.join("") : "";
      return { text: stripVTControlCharacters(text).slice(0, 32 * 1024).trim() || null };
    },
  });
}
