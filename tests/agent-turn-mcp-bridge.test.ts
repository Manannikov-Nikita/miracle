import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { existsSync, statSync } from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import { connect } from "node:net";
import { dirname } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createTurnMcpBridge,
  type TurnMcpBridge,
} from "../src/server/agents/turn-mcp-bridge";

describe.skipIf(process.platform === "win32")("per-turn MCP bridge", () => {
  let bridge: TurnMcpBridge;
  let server: Server;
  let child: ChildProcessWithoutNullStreams | undefined;
  let endpoint: string;
  let held: ServerResponse | undefined;
  let requests: { authorization: string | undefined; method: string }[];

  beforeEach(async () => {
    requests = [];
    held = undefined;
    server = createServer(async (req, res) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const { id, method, params } = JSON.parse(raw);
      requests.push({ authorization: req.headers.authorization, method });
      if (id === undefined) return res.writeHead(202).end();
      if (method === "hold") {
        held = res;
        return;
      }
      if (method === "failed")
        return res.writeHead(500).end(req.headers.authorization);
      res.setHeader("Content-Type", "application/json");
      const result =
        method === "leak" ? req.headers.authorization : (params ?? {});
      res.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Missing test endpoint");
    endpoint = "http://127.0.0.1:" + address.port + "/agent/mcp";
    bridge = await createTurnMcpBridge();
  });
  afterEach(() => {
    bridge?.close();
    child?.kill();
    child = undefined;
    server.close();
    server.closeAllConnections();
  });

  function launch() {
    const process = (child = spawn(bridge.command, bridge.args));
    const lines = createInterface({ input: process.stdout })[
      Symbol.asyncIterator
    ]();
    const send = (
      id: string | number | undefined,
      method: string,
      params?: unknown,
    ) =>
      process.stdin.write(
        JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n",
      );
    const read = async () => {
      const line = await lines.next();
      if (line.done) throw new Error("Unexpected bridge disconnect");
      return JSON.parse(line.value);
    };
    return { process, send, read };
  }
  const bind = (token: string) => bridge.bind({ url: endpoint, token });

  it("only lets the same running relay use the current turn, and exits on close", async () => {
    const path = bridge.args.at(-1)!;
    expect(statSync(dirname(path)).mode & 0o777).toBe(0o700);
    const { process, send, read } = launch();
    send(0, "tools/list");
    expect(await read()).toMatchObject({ id: 0, error: { code: -32000 } });
    expect(requests).toEqual([]);
    expect(bridge.connected).toBe(true);
    expect(existsSync(path)).toBe(false);
    const second = connect(path);
    await once(second, "error");
    bind("token-a");
    expect(process.spawnargs.join(" ")).not.toContain("token-a");
    send(1, "initialize", { greeting: "Добрый день 🌍" });
    expect(await read()).toMatchObject({
      id: 1,
      result: { greeting: "Добрый день 🌍" },
    });
    send(undefined, "notifications/initialized");
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    send(2, "hold");
    await vi.waitFor(() => expect(held).toBeDefined());
    bridge.unbind();
    send(3, "tools/call");
    expect(await read()).toMatchObject({ id: 3, error: { code: -32000 } });
    bind("token-b");
    held!.end(JSON.stringify({ jsonrpc: "2.0", id: 2, result: "obsolete" }));
    send("new", "tools/call");
    expect(await read()).toEqual({ jsonrpc: "2.0", id: "new", result: {} });
    expect(requests).toEqual([
      { authorization: "Bearer token-a", method: "initialize" },
      { authorization: "Bearer token-a", method: "notifications/initialized" },
      { authorization: "Bearer token-a", method: "hold" },
      { authorization: "Bearer token-b", method: "tools/call" },
    ]);
    const exited = once(process, "exit");
    bridge.close();
    await exited;
    expect(bridge.connected).toBe(false);
    await vi.waitFor(() => expect(existsSync(dirname(path))).toBe(false));
  });

  it("blocks malformed, oversized and secret-bearing messages and recovers at a newline", async () => {
    bind("token-private");
    const { process, send, read } = launch();
    process.stdin.write("bad json\n");
    expect(await read()).toMatchObject({ error: { code: -32700 } });
    send(1, "tools/call", { text: "Ж".repeat(1024 * 1024) });
    expect(await read()).toMatchObject({ error: { code: -32600 } });
    expect(requests).toEqual([]);
    for (const method of ["leak", "failed"]) {
      send(2, method);
      const answer = await read();
      expect(answer).toMatchObject({ id: 2, error: { code: -32603 } });
      expect(JSON.stringify(answer)).not.toContain("token-private");
    }
    send(3, "ping");
    expect(await read()).toMatchObject({ id: 3, result: {} });
    process.stdin.end();
    await vi.waitFor(() => expect(bridge.connected).toBe(false));
  });

  it("removes its unused listener if startup is cancelled", async () => {
    const path = bridge.args.at(-1)!;
    expect(existsSync(path)).toBe(true);
    bridge.close();
    bridge.close();
    await vi.waitFor(() => expect(existsSync(dirname(path))).toBe(false));
    expect(() => bind("late")).toThrow("closed");
  });
});
