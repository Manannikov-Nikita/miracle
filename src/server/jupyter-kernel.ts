import { randomUUID } from "node:crypto";
import type {
  JupyterCompletion,
  JupyterCompletionItem,
} from "../shared/jupyter.js";
import { problem } from "./project-store.js";
import { JUPYTER_MAX_BYTES, type JupyterTunnel } from "./jupyter-ssh.js";

interface KernelMessage {
  channel?: string;
  header?: { msg_type?: string };
  parent_header?: { msg_id?: string };
  content?: Record<string, unknown>;
}
type Output = Record<string, unknown>;

export class CellExecution {
  private outputs: Output[] = [];
  private displays = new Map<string, Output[]>();
  private waitForOutput = false;
  private sawIdle = false;
  private sawReply = false;
  private executionCount: number | null = null;

  constructor(private readonly requestId: string) {}

  private clear() {
    this.outputs = [];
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
        for (const previous of this.displays.get(displayId ?? "") ?? [])
          Object.assign(previous, bundle);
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

  result() {
    return { outputs: this.outputs, executionCount: this.executionCount };
  }
}

interface ShellRequest<T> {
  id: string;
  type: "execute_request" | "complete_request";
  content: Record<string, unknown>;
  timeoutMs: number;
  timeoutMessage: string;
  maxBytes: number;
  signal?: AbortSignal;
  receive: (message: KernelMessage) => T | undefined;
}

function requestKernel<T>(
  tunnel: JupyterTunnel,
  kernelId: string,
  session: string,
  request: ShellRequest<T>,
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
    const timeout = setTimeout(
      () => fail(problem(408, request.timeoutMessage)),
      request.timeoutMs,
    );
    const cancel = () => fail(problem(409, "Запрос к ядру отменён."));
    function close() {
      finished = true;
      clearTimeout(timeout);
      request.signal?.removeEventListener("abort", cancel);
      channel.close();
    }
    function fail(error: unknown) {
      if (finished) return;
      close();
      reject(error);
    }
    channel.addEventListener("error", () =>
      fail(
        problem(
          422,
          "Jupyter не открыл канал ядра. Проверьте поддержку WebSocket на сервере.",
        ),
      ),
    );
    channel.addEventListener("close", () =>
      fail(problem(422, "Связь с ядром Jupyter прервалась.")),
    );
    request.signal?.addEventListener("abort", cancel, { once: true });
    if (request.signal?.aborted) return cancel();
    channel.addEventListener("open", () => {
      if (finished) return;
      channel.send(
        JSON.stringify({
          channel: "shell",
          header: {
            msg_type: request.type,
            msg_id: request.id,
            username: "miracle",
            session,
            date: new Date().toISOString(),
            version: "5.3",
          },
          metadata: {},
          parent_header: {},
          buffers: [],
          content: request.content,
        }),
      );
    });
    channel.addEventListener("message", (event) => {
      if (finished || typeof event.data !== "string") return;
      bytes += Buffer.byteLength(event.data);
      if (bytes > request.maxBytes)
        return fail(problem(413, "Ответ ядра превышает допустимый размер."));
      try {
        const reply: KernelMessage = JSON.parse(event.data);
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
) {
  const id = randomUUID();
  const run = new CellExecution(id);
  return requestKernel(tunnel, kernelId, session, {
    id,
    type: "execute_request",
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
    receive: (message) => (run.consume(message) ? run.result() : undefined),
  });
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

export function completeRemoteCell(
  tunnel: JupyterTunnel,
  kernelId: string,
  code: string,
  cursorPos: number,
  session: string,
  signal: AbortSignal,
): Promise<JupyterCompletion> {
  // CodeMirror uses UTF-16 offsets; Jupyter 5.2+ uses Unicode code points.
  if (
    !Number.isInteger(cursorPos) ||
    cursorPos < 0 ||
    cursorPos > code.length ||
    (/[\uD800-\uDBFF]/.test(code.charAt(cursorPos - 1)) &&
      /[\uDC00-\uDFFF]/.test(code.charAt(cursorPos)))
  )
    throw problem(400, "Недопустимая позиция курсора.");
  const points = Array.from(code);
  const position = Array.from(code.slice(0, cursorPos)).length;
  return requestKernel(tunnel, kernelId, session + "-completion", {
    id: randomUUID(),
    type: "complete_request",
    content: { code, cursor_pos: position },
    signal,
    timeoutMs: 8_000,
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
      const candidates = matches.slice(0, 500) as string[];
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
