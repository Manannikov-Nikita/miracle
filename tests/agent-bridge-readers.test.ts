import { once } from "node:events";
import { existsSync, statSync } from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import { connect, type Socket } from "node:net";
import { dirname } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createTurnMcpBridge,
  type TurnMcpBridge,
} from "../src/server/agents/turn-mcp-bridge";

describe.skipIf(process.platform === "win32")(
  "native reader MCP relays",
  () => {
    let bridge: TurnMcpBridge;
    let path: string;
    let url: string;
    let server: Server;
    let held: ServerResponse | undefined;
    let requests: {
      authorization: string | undefined;
      reader: string | undefined;
      method: string;
    }[];
    const clients = new Set<Socket>();

    beforeEach(async () => {
      requests = [];
      held = undefined;
      server = createServer(async (req, res) => {
        let raw = "";
        for await (const chunk of req) raw += chunk;
        const { id, method } = JSON.parse(raw);
        requests.push({
          authorization: req.headers.authorization,
          reader: req.headers["x-miracle-reader"] as string | undefined,
          method,
        });
        if (method === "hold") {
          held = res;
          return;
        }
        const result = method === "leak" ? req.headers.authorization : method;
        res.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
      });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string")
        throw new Error("Missing test endpoint");
      url = "http://127.0.0.1:" + address.port + "/agent/mcp";
      bridge = await createTurnMcpBridge({ allowReaders: true });
      path = bridge.args.at(-1)!;
      bridge.bind({ url, token: "first-secret" });
    });

    afterEach(() => {
      bridge?.close();
      for (const client of clients) client.destroy();
      clients.clear();
      server.close();
      server.closeAllConnections();
    });

    function open() {
      const client = connect(path);
      clients.add(client);
      const lines = createInterface({ input: client })[Symbol.asyncIterator]();
      const read = async () => {
        const row = await lines.next();
        if (row.done) throw new Error("Unexpected bridge disconnect");
        return JSON.parse(row.value);
      };
      const send = (method: string) =>
        client.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method }) + "\n");
      return { client, send, read };
    }

    it("isolates frames, replies and reader permissions even for identical RPC ids", async () => {
      const root = open();
      root.send("initialize");
      expect(await root.read()).toMatchObject({ result: "initialize" });
      expect(statSync(dirname(path)).mode & 0o777).toBe(0o700);
      const a = open();
      const b = open();
      a.client.write('{"jsonrpc":"2.0","id":1,"method":"rd');
      b.send("two");
      expect(await b.read()).toMatchObject({ result: "two" });
      a.client.write('1"}\n');
      expect(await a.read()).toMatchObject({ result: "rd1" });
      a.send("leak");
      const failure = await a.read();
      expect(failure).toMatchObject({ error: { code: -32603 } });
      expect(JSON.stringify(failure)).not.toContain("first-secret");
      b.client.destroy();
      root.send("still-root");
      expect(await root.read()).toMatchObject({ result: "still-root" });
      expect(requests.map(({ method, reader }) => [method, reader])).toEqual([
        ["initialize", undefined],
        ["two", "1"],
        ["rd1", "1"],
        ["leak", "1"],
        ["still-root", undefined],
      ]);
      expect(
        requests.every((req) => req.authorization === "Bearer first-secret"),
      ).toBe(true);
    });

    it("revokes readers, queued accepts and partial frames before replacing the binding", async () => {
      const root = open();
      root.send("root");
      await root.read();
      const stale = open();
      stale.send("hold");
      await vi.waitFor(() => expect(held).toBeDefined());
      // Linux may reset a socket that still has unread frame bytes on revoke.
      // Wait for the actual close in both cases and reject any other error.
      const disconnected = new Promise<void>((resolve, reject) => {
        stale.client.on("error", (error: NodeJS.ErrnoException) => {
          if (error.code !== "ECONNRESET") reject(error);
        });
        stale.client.once("close", () => resolve());
      });
      stale.client.write('{"jsonrpc":"2.0","id":2,"method":"old');
      const late = connect(path);
      const rejected = new Promise((resolve) =>
        late.on("error", () => {}).once("close", resolve),
      );
      late.write('{"jsonrpc":"2.0","id":3,"method":"late"}\n');
      bridge.unbind();
      expect(existsSync(path)).toBe(false);
      bridge.bind({ url, token: "second-secret" });
      await Promise.all([disconnected, rejected]);
      expect(stale.client.bytesRead).toBe(0);
      expect(late.bytesRead).toBe(0);
      await vi.waitFor(() => expect(held?.destroyed).toBe(true));
      const reader = open();
      reader.send("next");
      expect(await reader.read()).toMatchObject({ result: "next" });
      root.send("reused");
      expect(await root.read()).toMatchObject({ result: "reused" });
      expect(requests).toEqual([
        {
          method: "root",
          authorization: "Bearer first-secret",
          reader: undefined,
        },
        { method: "hold", authorization: "Bearer first-secret", reader: "1" },
        { method: "next", authorization: "Bearer second-secret", reader: "1" },
        {
          method: "reused",
          authorization: "Bearer second-secret",
          reader: undefined,
        },
      ]);
      const lostReader = once(reader.client, "close");
      root.client.end();
      await lostReader;
      await vi.waitFor(() => expect(existsSync(dirname(path))).toBe(false));
    });

    it("bounds each reader's frame and limits new reader connections per turn", async () => {
      const root = open();
      root.send("root");
      await root.read();
      for (let i = 0; i < 8; i++) {
        const peer = open();
        if (i === 0) {
          peer.client.write("x".repeat(2 * 1024 * 1024 + 1) + "\n");
          expect(await peer.read()).toMatchObject({ error: { code: -32600 } });
        }
        peer.send("read");
        expect(await peer.read()).toMatchObject({ result: "read" });
        peer.client.end();
      }
      const excess = connect(path);
      await once(excess, "close");
      expect(requests).toHaveLength(9);
      bridge.bind({ url, token: "fresh-secret" });
      const peer = open();
      peer.send("allowed");
      expect(await peer.read()).toMatchObject({ result: "allowed" });
      expect(requests.at(-1)).toMatchObject({
        authorization: "Bearer fresh-secret",
        reader: "1",
      });
      root.send("root");
      expect(await root.read()).toMatchObject({ result: "root" });
    });
  },
);
