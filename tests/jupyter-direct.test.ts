import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import { connectionInput, openDirectJupyter } from "../src/server/jupyter-ssh.js";
import { JupyterService } from "../src/server/jupyter-service.js";

async function listen(server: Server) {
  await new Promise<void>((ready, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", ready);
  });
  return "http://localhost:" + (server.address() as AddressInfo).port;
}

async function stop(server: Server) {
  server.closeAllConnections();
  await new Promise<void>((done) => server.close(() => done()));
}

it("uses the direct Jupyter API and kernel channel with the same base path and token", async () => {
  const requests: { path: string; auth?: string; origin?: string }[] = [];
  const server = createServer((req, res) => {
    requests.push({ path: req.url!, auth: req.headers.authorization });
    res.end(JSON.stringify({ kernelspecs: { python: { spec: { display_name: "Python", language: "python" } } } }));
  });
  server.on("upgrade", (req, socket) => {
    requests.push({ path: req.url!, auth: req.headers.authorization, origin: req.headers.origin });
    const accept = createHash("sha1")
      .update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: " + accept + "\r\n\r\n");
    socket.write(Buffer.from([0x81, 2, 0x6f, 0x6b])); // Text frame "ok".
    socket.once("data", () => socket.end(Buffer.from([0x88, 0])));
  });
  const origin = await listen(server);
  const input = connectionInput.parse({ transport: "direct", baseUrl: origin + "/user/demo/lab", token: "fixture" });
  const runtime = new JupyterService();
  const api = openDirectJupyter(input);
  try {
    const first = await runtime.connect(input);
    expect(first.kernels).toEqual([{ name: "python", displayName: "Python" }]);
    expect(runtime.listConnections()).toEqual([{ id: first.id, kernels: first.kernels, transport: "direct", host: new URL(origin).host }]);
    const second = await runtime.connect(connectionInput.parse({ ...input, baseUrl: origin + "/user/demo/" }));
    expect(second.fileScope).toBe(first.fileScope);
    const different = await runtime.connect({ ...input, token: "different" });
    expect(different.fileScope).not.toBe(first.fileScope);
    const socket = api.channels("api/kernels/test/channels?session_id=abc");
    const received = await new Promise((resolve, reject) => {
      socket.addEventListener("message", event => { resolve(event.data); socket.close(); });
      socket.addEventListener("error", reject);
    });
    expect(received).toBe("ok");
    expect(requests[0]).toEqual({ path: "/user/demo/api/kernelspecs", auth: "token fixture" });
    expect(requests.at(-1)).toEqual({ path: "/user/demo/api/kernels/test/channels?session_id=abc", auth: "token fixture", origin });
  } finally {
    await runtime.close();
    await api.close();
    await stop(server);
  }
});

it("rejects foreign redirects for HTTP and WebSocket without contacting the destination", async () => {
  const foreignRequests: string[] = [];
  const foreign = createServer((req, res) => { foreignRequests.push(req.url!); res.end(); });
  foreign.on("upgrade", (req, socket) => { foreignRequests.push(req.url!); socket.destroy(); });
  const foreignUrl = await listen(foreign);
  const server = createServer((_req, res) => res.writeHead(307, { location: foreignUrl + "/next" }).end());
  server.on("upgrade", (_req, socket) => {
    socket.end("HTTP/1.1 307 Temporary Redirect\r\nLocation: " + foreignUrl + "/next\r\nContent-Length: 0\r\n\r\n");
  });
  const baseUrl = await listen(server);
  const api = openDirectJupyter({ baseUrl, token: "fixture" });
  try {
    await expect(api.json("api/kernelspecs")).rejects.toThrow("перенаправление");
    const socket = api.channels("api/kernels/test/channels");
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener("error", () => resolve());
      socket.addEventListener("open", () => { socket.close(); reject(Error("Unexpected redirect")); });
    });
    expect(foreignRequests).toEqual([]);
  } finally {
    await api.close();
    await Promise.all([stop(server), stop(foreign)]);
  }
});

it("rejects plain HTTP to a remote host before creating a connection", () => {
  expect(() => openDirectJupyter({ baseUrl: "http://remote.invalid/lab", token: "fixture" })).toThrow("HTTPS");
});
