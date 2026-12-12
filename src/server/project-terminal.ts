import { randomBytes } from "node:crypto";
import { writeSync } from "node:fs";
import { createRequire } from "node:module";
import { userInfo } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { isIP } from "node:net";
import type { FastifyInstance } from "fastify";
import type { IPty } from "node-pty";
import {
  terminalProtocol,
  terminalPasteLimit,
  type TerminalCompletionRequest,
  type TerminalCompletionResult,
} from "../shared/project-terminal.js";
import { createTerminalCandidates } from "./terminal-candidates.js";
import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";

const size = z.object({
  cols: z.int().min(2).max(2048),
  rows: z.int().min(1).max(1024),
});
const control = z.discriminatedUnion("type", [
  size.extend({ type: z.literal("resize") }),
  z.object({ type: z.literal("ack"), bytes: z.int().positive() }),
  z.object({ type: z.literal("prompt"), data: z.string().max(65536) }),
  z.object({
    type: z.literal("complete"),
    id: z.int().positive(),
    kind: z.enum(["command", "directory"]),
    prefix: z.string().max(4096),
  }),
]);
const require = createRequire(import.meta.url);
const maxOutstanding = 256 * 1024;

function loopback(address: string | undefined) {
  const ip = address?.replace(/^::ffff:/, "") || "";
  return ip === "::1" || (isIP(ip) === 4 && ip.startsWith("127."));
}

// All Miracle runtime targets use node-pty's UnixTerminal. Its public Unix fd
// is nonblocking; the cross-platform IPty declaration omits this accessor.
interface UnixPty extends IPty {
  readonly fd: number;
  once(event: "close", listener: () => void): void;
}

function boundedPtyInput(pty: UnixPty, socket: WebSocket) {
  const queue: Buffer[] = [];
  let pending = 0;
  let timer: NodeJS.Timeout | undefined;
  let closed = false;
  function dispose() {
    closed = true;
    clearTimeout(timer);
    queue.length = 0;
  }
  pty.once("close", dispose);
  socket.once("close", dispose);
  function flush() {
    timer = undefined;
    if (closed) return;
    // One bounded, nonblocking write per turn leaves other terminals responsive.
    const first = queue[0];
    let written = 0;
    try {
      written = writeSync(pty.fd, first, 0, Math.min(first.length, 32 * 1024));
    } catch (error) {
      if (
        !["EAGAIN", "EWOULDBLOCK", "EINTR"].includes(
          (error as NodeJS.ErrnoException).code || "",
        )
      ) {
        dispose();
        socket.close(1011, "input");
        return;
      }
    }
    pending -= written;
    if (written === first.length) queue.shift();
    else if (written) queue[0] = first.subarray(written);
    if (queue.length) timer = setTimeout(flush, written ? 0 : 25);
  }
  return (data: Buffer) => {
    if (closed || !data.length) return;
    if (
      pending + data.length > 2 * terminalPasteLimit ||
      queue.length >= 2048
    ) {
      socket.send("input-full");
      return;
    }
    queue.push(data);
    pending += data.length;
    if (!timer) flush();
  };
}

// Keep at most one lookup running and one pending per terminal, even when
// a slow PATH entry or a mounted directory stalls a read.
function completions(socket: WebSocket, shell: string, promptId: string) {
  const candidates = createTerminalCandidates();
  let context: { cwd: string; home: string; path: string } | undefined;
  let queued: TerminalCompletionRequest | undefined;
  let busy = false;
  async function lookup() {
    if (busy) return;
    busy = true;
    try {
      while (queued && context && socket.readyState === WebSocket.OPEN) {
        const prompt = context;
        const request = queued;
        queued = undefined;
        const names = await candidates({ ...prompt, ...request, shell }).catch(
          () => [],
        );
        if (
          prompt === context &&
          !queued &&
          socket.readyState === WebSocket.OPEN
        ) {
          socket.send(
            JSON.stringify({
              type: "completions",
              id: request.id,
              candidates: names,
            } satisfies TerminalCompletionResult),
          );
        }
      }
    } finally {
      busy = false;
    }
  }
  return (
    message: TerminalCompletionRequest | { type: "prompt"; data: string },
  ) => {
    if (message.type === "prompt") {
      queued = context = undefined;
      const [id, cwd, home, path, extra] = message.data
        .split(";")
        .map((value) => value.replaceAll("%3B", ";").replaceAll("%25", "%"));
      if (
        id === promptId &&
        path !== undefined &&
        extra === undefined &&
        isAbsolute(cwd) &&
        !/\p{Cc}/u.test(message.data)
      ) {
        context = { cwd, home, path };
      }
    } else if (context) {
      queued = message;
      void lookup();
    }
  };
}

function attachShell(
  socket: WebSocket,
  cwd: string,
  dimensions: z.infer<typeof size>,
  promptId: string,
) {
  let pty: UnixPty;
  let complete: ReturnType<typeof completions> | undefined;
  try {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      COLORTERM: "truecolor",
      TERM_PROGRAM: "Miracle",
    };
    for (const key of Object.keys(env)) {
      if (
        key.startsWith("MIRACLE_") ||
        [
          "APP_ORIGIN",
          "NODE_CHANNEL_FD",
          "NODE_CHANNEL_SERIALIZATION_MODE",
        ].includes(key)
      )
        delete env[key];
    }
    const shell =
      env.SHELL && isAbsolute(env.SHELL)
        ? env.SHELL
        : userInfo().shell || "/bin/sh";
    const args: string[] = [];
    const name = basename(shell);
    if (name === "zsh" || name === "bash") {
      const scripts = join(import.meta.dirname, "terminal-shell");
      env.MIRACLE_PROMPT_ID = promptId;
      if (name === "zsh") {
        if (env.ZDOTDIR !== undefined) env.MIRACLE_ZDOTDIR = env.ZDOTDIR;
        env.ZDOTDIR = scripts;
      } else {
        args.push("--rcfile", join(scripts, "bashrc"));
      }
      complete = completions(socket, shell, promptId);
    }
    const { spawn } = require("node-pty") as typeof import("node-pty");
    pty = spawn(shell, args, {
      ...dimensions,
      cwd,
      env,
      name: "xterm-256color",
    }) as UnixPty;
  } catch {
    socket.close(1011, "spawn");
    return;
  }
  const writeInput = boundedPtyInput(pty, socket);
  let pending = 0;
  let paused = false;
  let exited = false;
  let forceKill: NodeJS.Timeout | undefined;
  const output = pty.onData((data) => {
    if (socket.readyState !== WebSocket.OPEN) return;
    const bytes = Buffer.from(data);
    pending += bytes.length;
    socket.send(bytes);
    if (!paused && pending >= maxOutstanding) {
      pty.pause();
      paused = true;
    }
  });
  pty.onExit(({ exitCode, signal }) => {
    exited = true;
    clearTimeout(forceKill);
    socket.close(1000, signal ? `signal:${signal}` : `exit:${exitCode}`);
  });
  socket.on("message", (data, binary) => {
    if (exited || socket.readyState !== WebSocket.OPEN) return;
    try {
      if (binary && Buffer.isBuffer(data)) {
        writeInput(data);
        return;
      }
      const message = control.parse(JSON.parse(data.toString()));
      if (message.type === "resize") {
        pty.resize(message.cols, message.rows);
      } else if (message.type === "ack") {
        if (message.bytes > pending) throw new Error("Invalid acknowledgement");
        pending -= message.bytes;
        if (paused && pending < maxOutstanding / 2) {
          paused = false;
          pty.resume();
        }
      } else {
        complete?.(message);
      }
    } catch {
      socket.close(1008, "input");
    }
  });
  socket.once("close", () => {
    output.dispose();
    if (exited) return;
    if (paused) pty.resume();
    pty.kill();
    // Interactive shells can trap SIGHUP. Reap only this still-live PTY.
    forceKill = setTimeout(() => {
      if (!exited) pty.kill("SIGKILL");
    }, 1500);
    forceKill.unref();
  });
}

/** A CSRF-protected POST binds a short-lived, single-use upgrade ticket to the
 * local browser cookie. No shell is created until that browser opens its socket. */
export function registerProjectTerminal(
  app: FastifyInstance,
  projectRoot: string,
  currentOrigin: () => string,
  readSession: (
    cookie: string | undefined,
  ) => { id: string; expires: number } | undefined,
) {
  const tickets = new Map<
    string,
    {
      sessionId: string;
      expires: number;
      dimensions: z.infer<typeof size>;
      promptId: string;
    }
  >();
  const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: terminalPasteLimit,
    perMessageDeflate: false,
    handleProtocols: () => terminalProtocol,
  });
  app.post("/api/terminal/tickets", async (req, reply) => {
    if (
      !req.sessionId ||
      !loopback(req.ip) ||
      req.headers.origin !== currentOrigin()
    ) {
      return reply
        .code(403)
        .send({ error: "Терминал доступен только в локальном окне Miracle" });
    }
    const dimensions = size.parse(req.body);
    const now = Date.now();
    for (const [key, ticket] of tickets)
      if (ticket.expires <= now) tickets.delete(key);
    if (tickets.size + sockets.clients.size >= 32)
      return reply
        .code(429)
        .send({ error: "Открыто слишком много терминалов" });
    const token = randomBytes(32).toString("base64url");
    const promptId = randomBytes(16).toString("hex");
    tickets.set(token, {
      sessionId: req.sessionId,
      expires: now + 15_000,
      dimensions,
      promptId,
    });
    return reply.code(201).send({ token, promptId });
  });
  app.server.on("upgrade", (req, socket, head) => {
    if (req.url !== "/api/terminal/socket") {
      socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      return;
    }
    const [name, token, extra] = (req.headers["sec-websocket-protocol"] || "")
      .split(",")
      .map((part) => part.trim());
    const ticket = tickets.get(token);
    const origin = currentOrigin();
    const session = readSession(req.headers.cookie);
    if (
      !loopback(req.socket.remoteAddress) ||
      req.headers.host !== new URL(origin).host ||
      req.headers.origin !== origin ||
      name !== terminalProtocol ||
      extra !== undefined ||
      !ticket ||
      ticket.expires <= Date.now() ||
      !session ||
      ticket.sessionId !== session.id
    ) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    tickets.delete(token);
    sockets.handleUpgrade(req, socket, head, (client) => {
      client.on("error", () => client.terminate());
      const expiry = setTimeout(
        () => client.close(1008, "expired"),
        session.expires - Date.now(),
      );
      expiry.unref();
      client.once("close", () => clearTimeout(expiry));
      attachShell(client, projectRoot, ticket.dimensions, ticket.promptId);
    });
  });
  app.addHook("preClose", async () => {
    tickets.clear();
    for (const client of sockets.clients) client.terminate();
    sockets.close();
  });
}
