import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it, vi } from "vitest";
import { describeError } from "../src/client/error-message";
import { JupyterService } from "../src/server/jupyter-service.js";

vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  spawn: vi.fn(),
}));

it.each([
  { transport: "ssh", status: 403, token: undefined },
  { transport: "ssh", status: 403, token: "expired-fixture" },
  { transport: "ssh", status: 401, token: "" },
  { transport: "direct", status: 401, token: "expired-fixture" },
  { transport: "direct", status: 403, token: undefined },
] as const)("identifies the rejected Jupyter API request ($transport, $status, $token)", async ({
  transport, status, token,
}) => {
  const runtime = new JupyterService();
  const requests: string[] = [];
  const server = createServer((req, res) => {
    requests.push(req.url!);
    res.writeHead(status).end("private-response " + req.headers.authorization);
  });
  const kill = vi.fn(() => true);
  const input = { transport, baseUrl: "http://127.0.0.1:8888/user/demo/", token, sshHost: "fixture" };
  if (transport === "ssh") {
    // Serve HTTP on the exact socket requested by the tunnel.
    vi.mocked(spawn).mockImplementationOnce((_command, args) => {
      const flags = args as string[];
      const child = Object.assign(new EventEmitter(), { kill });
      server.once("error", (error) => child.emit("error", error));
      server.listen(flags[flags.indexOf("-L") + 1].split(":")[0]);
      return child as unknown as ChildProcess;
    });
  } else {
    await new Promise<void>((ready, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", ready);
    });
    input.baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/user/demo/`;
  }
  try {
    const error = await runtime.connect(input).catch((reason: Error) => reason);
    expect(error).toMatchObject({ statusCode: 422, code: "JUPYTER_API_ACCESS_DENIED" });
    expect(requests).toEqual(["/user/demo/api/kernelspecs"]);
    expect(runtime.listConnections()).toEqual([]);
    expect(kill).toHaveBeenCalledTimes(transport === "ssh" ? 1 : 0);
    const { message } = error as Error;
    expect(message).not.toMatch(/private-response|expired-fixture|user\/demo/);
    const { title, hint } = describeError(message);
    expect(title.includes("SSH-туннель открыт")).toBe(transport === "ssh");
    expect(title).toContain("списка доступных ядер");
    expect(title).toContain(`HTTP ${status}`);
    expect(hint).toMatch(token ? /срок действия.*прав/ : /Добавьте.*токен.*профил/i);
  } finally {
    await runtime.close();
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  }
});
