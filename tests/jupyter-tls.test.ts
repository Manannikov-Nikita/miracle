import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import type { TLSSocket } from "node:tls";
import { beforeAll, expect, it, vi } from "vitest";
import { openDirectJupyter, openJupyterTunnel } from "../src/server/jupyter-ssh.js";
import { certificates, closeTls } from "./clickhouse-fixture.js";

// The local HTTPS listener stands in for the Unix socket exposed by OpenSSH.
// REST and WebSocket both use the real production dispatcher.
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  spawn: vi.fn(),
}));
const trust = vi.hoisted(() => ({ roots: [] as string[] }));
vi.mock("node:tls", async (original) => ({
  ...(await original<typeof import("node:tls")>()),
  getCACertificates: () => trust.roots,
}));
let certs: ReturnType<typeof certificates>;
beforeAll(() => {
  certs = certificates();
}, 20_000);

it.each(["ssh", "direct"].flatMap(transport =>
  ["trusted", "wrong CA", "wrong hostname"].map(mode => ({ transport, mode })),
))(
  "applies verified TLS to Jupyter REST and WebSocket ($transport, $mode)",
  async ({ transport, mode }) => {
    trust.roots = [mode === "wrong CA" ? certs.wrongCa : certs.caCert];
    const seen: string[] = [];
    const headers: (string | undefined)[] = [];
    const server = createServer(
      { cert: certs.serverCert, key: certs.serverKey },
      (req, res) => {
        seen.push(req.url!);
        headers.push(req.headers.authorization);
        if (req.url?.endsWith("/redirect"))
          res.writeHead(307, { location: "/followed" }).end();
        else res.end(JSON.stringify({ ok: true }));
      },
    );
    server.on("upgrade", (req, socket) => {
      seen.push(req.url!);
      headers.push(req.headers.authorization);
      expect((socket as TLSSocket).encrypted).toBe(true);
      socket.end(
        "HTTP/1.1 302 Found\r\nLocation: /followed\r\nContent-Length: 0\r\n\r\n",
      );
    });
    const base = new URL("https://localhost/user/analyst/");
    if (mode === "wrong hostname") base.hostname = "127.0.0.1";
    if (transport === "ssh") {
      vi.mocked(spawn).mockImplementationOnce((_command, args) => {
        const flags = args as string[];
        const socketPath = flags[flags.indexOf("-L") + 1].split(":")[0];
        const child = Object.assign(new EventEmitter(), { kill: () => true });
        server.once("error", (error) => child.emit("error", error));
        server.listen(socketPath);
        return child as unknown as ChildProcess;
      });
    } else {
      await new Promise<void>((ready, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", ready);
      });
      base.port = String((server.address() as AddressInfo).port);
    }
    const input = { baseUrl: base.href, token: "fixture-token" };
    const tunnel = transport === "direct"
      ? openDirectJupyter(input) : await openJupyterTunnel({ ...input, sshHost: "test" });
    try {
      if (mode === "trusted") {
        expect(await tunnel.json("api/kernelspecs")).toEqual({ ok: true });
        await expect(tunnel.json("../outside")).rejects.toThrow();
        expect(() => tunnel.channels("http://localhost/outside")).toThrow();
        await expect(
          tunnel.json("api/redirect", "POST", { code: "print(2)" }),
        ).rejects.toThrow();
      } else {
        await expect(tunnel.json("api/kernelspecs")).rejects.toThrow();
      }
      const ws = tunnel.channels("api/kernels/sample/channels");
      await new Promise<void>((resolve, reject) => {
        ws.addEventListener("open", () => {
          ws.close();
          reject(Error("Unexpected WebSocket upgrade"));
        });
        ws.addEventListener("error", () => resolve());
      });
      expect(seen).toEqual(
        mode === "trusted"
          ? [
              "/user/analyst/api/kernelspecs",
              "/user/analyst/api/redirect",
              "/user/analyst/api/kernels/sample/channels",
            ]
          : [],
      );
      expect(headers).toEqual(seen.map(() => "token fixture-token"));
    } finally {
      await tunnel.close();
      await closeTls(server);
    }
  },
);
