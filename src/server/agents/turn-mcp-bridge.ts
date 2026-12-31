import { mkdtemp, rmdir } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";

type Target = { url: string; token: string };
export interface TurnMcpBridge {
  command: string;
  args: string[];
  bind(mcp: Target): void;
  unbind(): void;
  close(): void;
  readonly connected: boolean;
}

// The provider only sees a stdio command. Credentials stay in the Miracle process.
const relay = `
const socket = require("node:net").connect(process.argv[1]);
for (const stream of [process.stdin, process.stdout, socket])
  stream.on("error", () => process.exit(1));
socket.on("close", () => process.exit(0));
process.stdin.pipe(socket).pipe(process.stdout);
`;
const maxBytes = 2 * 1024 * 1024;
const maxReaders = 8;
type Binding = Target & {
  controller: AbortController;
  pending: number;
  readers: number;
};

export async function createTurnMcpBridge({
  allowReaders = false,
}: { allowReaders?: boolean } = {}): Promise<TurnMcpBridge> {
  if (process.platform === "win32") throw new Error("Unix socket required");
  // mkdtemp creates a private directory (0700). macOS has a 104-byte socket path limit.
  const directory = await mkdtemp("/tmp/miracle-mcp-");
  const path = directory + "/rpc";
  let binding: Binding | undefined;
  let listener: Server | undefined;
  let socket: Socket | undefined;
  let resetPrimary: (() => void) | undefined;
  const readers = new Set<Socket>();
  let closed = false;

  function stopListening() {
    // close() unlinks the socket but keeps the already accepted streams alive.
    const old = listener;
    listener = undefined;
    if (old?.listening) old.close();
  }

  function unbind() {
    if (binding && allowReaders) stopListening();
    binding?.controller.abort();
    binding = undefined;
    for (const reader of readers) reader.destroy();
    readers.clear();
    resetPrimary?.();
  }
  function close() {
    if (closed) return;
    closed = true;
    unbind();
    socket?.destroy();
    stopListening();
    void rmdir(directory).catch(() => {});
  }

  // Every stdio relay owns its framing and JSON-RPC response stream. Only the
  // primary connection survives a turn. Reader identity never comes from input.
  function attach(client: Socket, reader?: Binding) {
    const cancel = reader && new AbortController();
    const signal =
      reader &&
      cancel &&
      AbortSignal.any([reader.controller.signal, cancel.signal]);
    let frame: Buffer | undefined;
    let size = 0;
    let discard = false;

    function send(line: string) {
      if (client.destroyed || (reader && reader !== binding)) return;
      if (reader && client.writableLength >= maxBytes) {
        client.destroy();
        return;
      }
      client.write(line + "\n");
    }
    function fail(id: unknown, code: number, message: string) {
      send(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }));
    }

    async function forward(line: string) {
      let request;
      try {
        request = JSON.parse(line);
      } catch {
        return fail(null, -32700, "Parse error");
      }
      const id = request?.id;
      if (
        request?.jsonrpc !== "2.0" ||
        typeof request.method !== "string" ||
        (id !== undefined && typeof id !== "string" && typeof id !== "number")
      )
        return fail(null, -32600, "Invalid Request");
      const turn = reader ?? binding;
      if (client.destroyed || turn !== binding) return;
      if (!turn || turn.pending >= 32) {
        if (id !== undefined)
          fail(id, -32000, turn ? "Too many requests" : "No active turn");
        return;
      }
      turn.pending++;
      try {
        const response = await fetch(turn.url, {
          method: "POST",
          headers: {
            Authorization: "Bearer " + turn.token,
            "Content-Type": "application/json",
            Accept: "application/json",
            ...(reader && { "x-miracle-reader": "1" }),
          },
          body: line,
          signal: signal ?? turn.controller.signal,
          redirect: "error",
        });
        if (!response.ok || response.status === 202 || id === undefined) {
          await response.body?.cancel();
          if (response.ok || id === undefined) return;
          throw new Error();
        }
        const value = await response.json();
        if (turn !== binding) return;
        const result = JSON.stringify(value);
        if (
          value?.jsonrpc !== "2.0" ||
          value.id !== id ||
          result.includes(turn.token)
        )
          throw new Error();
        send(result);
      } catch {
        if (turn === binding && id !== undefined)
          fail(id, -32603, "MCP request failed");
      } finally {
        turn.pending--;
      }
    }

    function receive(chunk: Buffer) {
      let offset = 0;
      while (offset < chunk.length && !client.destroyed) {
        const newline = chunk.indexOf(10, offset);
        const end = newline < 0 ? chunk.length : newline;
        if (!discard) {
          const length = size + end - offset;
          if (length > maxBytes) {
            discard = true;
            frame = undefined;
            fail(null, -32600, "Request too large");
          } else if (newline >= 0 && !size) {
            if (length) void forward(chunk.toString("utf8", offset, end));
          } else {
            // Bound retained bytes even when a client sends one byte at a time.
            if (!frame || frame.length < length) {
              const next = Buffer.allocUnsafe(
                Math.min(maxBytes, Math.max(length, size * 2, 4096)),
              );
              frame?.copy(next, 0, 0, size);
              frame = next;
            }
            chunk.copy(frame, size, offset, end);
            size = length;
            if (newline >= 0) void forward(frame.toString("utf8", 0, size));
          }
        }
        if (newline < 0) break;
        frame = undefined;
        size = 0;
        discard = false;
        offset = newline + 1;
      }
    }

    if (reader) {
      readers.add(client);
      client
        .on("error", () => client.destroy())
        .on("close", () => {
          readers.delete(client);
          cancel?.abort();
        });
    } else {
      client.on("error", close).on("close", close);
      resetPrimary = () => {
        // Never let a partial request survive into another turn.
        if (size) discard = true;
        frame = undefined;
        size = 0;
      };
    }
    client.on("data", receive);
  }

  function listen() {
    const server = createServer((client) => {
      // A pending accept from an old listener cannot use the next binding.
      if (closed || listener !== server) return client.destroy();
      if (!socket) {
        socket = client;
        if (!allowReaders || !binding) stopListening();
        attach(client);
      } else {
        if (!allowReaders || !binding || binding.readers >= maxReaders)
          return client.destroy();
        binding.readers++;
        attach(client, binding);
      }
    });
    listener = server;
    server.listen(path);
    return server;
  }
  try {
    await new Promise<void>((resolve, reject) => {
      const server = listen();
      server.once("error", reject);
      server.once("listening", () => {
        server.off("error", reject).on("error", close);
        resolve();
      });
    });
  } catch (error) {
    close();
    throw error;
  }
  return {
    command: process.execPath,
    args: ["--input-type=commonjs", "--eval", relay, path],
    bind(target) {
      if (closed) throw new Error("MCP bridge closed");
      unbind();
      binding = {
        ...target,
        controller: new AbortController(),
        pending: 0,
        readers: 0,
      };
      if (allowReaders && !listener) listen().on("error", close);
    },
    unbind,
    close,
    get connected() {
      return !!socket && !socket.destroyed;
    },
  };
}
