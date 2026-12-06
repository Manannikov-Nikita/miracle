import Fastify from "fastify";
import { afterEach, expect, it, vi } from "vitest";
import { registerJupyterRoutes } from "../src/server/jupyter-routes.js";
import * as kernelProtocol from "../src/server/jupyter-kernel.js";
import * as ssh from "../src/server/jupyter-ssh.js";

const endpoint = "/api/jupyter/connections";
const connection = {
  sshHost: "analysis",
  baseUrl: "https://jupyter.example/user/alice",
  token: "private-token",
};
const kernelspecs = {
  analysis: { spec: { language: "python", display_name: "Python (analysis)" } },
  ir: { spec: { language: "R", display_name: "R" } },
};

function setup() {
  const app = Fastify();
  const remote = vi.fn<ssh.JupyterTunnel["json"]>(async (path) => {
    if (path === "api/kernelspecs") return { kernelspecs };
    throw Error("Unexpected request to " + path);
  });
  const tunnel = {
    serverKey: connection.baseUrl,
    json: remote,
    close: vi.fn(async () => {}),
    channels: vi.fn<ssh.JupyterTunnel["channels"]>(),
  };
  vi.spyOn(ssh, "openJupyterTunnel").mockResolvedValue(tunnel);
  registerJupyterRoutes(app, () => {});
  const connect = async () => {
    const response = await app.inject({
      method: "POST",
      url: endpoint,
      payload: connection,
    });
    expect(response.statusCode).toBe(200);
    return response.json();
  };
  return { app, remote, tunnel, connect };
}
afterEach(() => vi.restoreAllMocks());

it("returns registered Python kernels without credentials and refuses other clients' kernels", async () => {
  const { app, connect, remote, tunnel } = setup();
  try {
    const first = await connect();
    expect(first).toEqual({
      id: expect.any(String),
      kernels: [{ name: "analysis", displayName: "Python (analysis)" }],
    });
    const second = await connect();
    remote.mockResolvedValueOnce({ id: "owned-kernel" });
    await app.inject({
      method: "POST",
      url: endpoint + "/" + first.id + "/kernels",
      payload: { name: "analysis", path: "reports/test.ipynb" },
    });
    expect(remote).toHaveBeenLastCalledWith("api/kernels", "POST", {
      name: "analysis",
      path: "reports/test.ipynb",
    });
    const foreign = await app.inject({
      method: "DELETE",
      url: endpoint + "/" + second.id + "/kernels/owned-kernel",
    });
    expect(foreign.statusCode).toBe(404);
    remote.mockResolvedValueOnce(null);
    await app.inject({ method: "DELETE", url: endpoint + "/" + first.id });
    expect(remote).toHaveBeenLastCalledWith(
      "api/kernels/owned-kernel",
      "DELETE",
    );
    expect(tunnel.close).toHaveBeenCalledTimes(1);
  } finally {
    await app.close();
  }
});

it("refuses a stale notebook save before sending PUT and preserves cell metadata during a current save", async () => {
  const { app, connect, remote } = setup();
  try {
    const { id } = await connect();
    const url = endpoint + "/" + id + "/contents";
    const content = {
      nbformat: 4,
      nbformat_minor: 5,
      cells: [{ id: "a", source: "2+2", metadata: { tags: ["keep"] } }],
      metadata: { custom: true },
    };
    const payload = {
      path: "analysis.ipynb",
      content,
      expectedLastModified: "t1",
    };
    remote.mockResolvedValueOnce({ path: payload.path, last_modified: "t2" });
    expect((await app.inject({ method: "PUT", url, payload })).statusCode).toBe(
      409,
    );
    expect(remote).toHaveBeenLastCalledWith(
      "api/contents/analysis.ipynb?content=0",
    );
    remote
      .mockResolvedValueOnce({ path: payload.path, last_modified: "t1" })
      .mockResolvedValueOnce({ path: payload.path, last_modified: "t3" });
    expect((await app.inject({ method: "PUT", url, payload })).json()).toEqual({
      ok: true,
      lastModified: "t3",
    });
    expect(remote).toHaveBeenLastCalledWith(
      "api/contents/analysis.ipynb",
      "PUT",
      { type: "notebook", format: "json", content },
    );
  } finally {
    await app.close();
  }
});

it("serializes saves from two tabs connected to the same remote notebook", async () => {
  const { app, connect, remote } = setup();
  try {
    const first = await connect(),
      second = await connect();
    let resume!: (value: unknown) => void;
    let began!: () => void;
    const pending = new Promise<unknown>((resolve) => {
      resume = resolve;
    });
    const started = new Promise<void>((resolve) => {
      began = resolve;
    });
    remote.mockImplementationOnce(async () => {
      began();
      return pending;
    });
    const payload = {
      path: "Untitled.ipynb",
      content: { nbformat: 4, cells: [] },
      expectedLastModified: "t1",
    };
    const save = app
      .inject({
        method: "PUT",
        url: endpoint + "/" + first.id + "/contents",
        payload,
      })
      .then((r) => r.statusCode);
    await started;
    // Without a shared lock, both tabs can pass the version check together.
    remote.mockResolvedValue({ path: payload.path, last_modified: "t1" });
    const other = await app.inject({
      method: "PUT",
      url: endpoint + "/" + second.id + "/contents",
      payload,
    });
    resume({ path: payload.path, last_modified: "t1" });
    expect(await save).toBe(200);
    expect(other.statusCode).toBe(409);
  } finally {
    await app.close();
  }
});

it("prioritizes execution over stale completions without interrupting Python", async () => {
  const { app, connect, remote } = setup();
  try {
    const { id } = await connect();
    const base = endpoint + "/" + id + "/kernels";
    remote.mockResolvedValueOnce({ id: "owned" });
    await app.inject({
      method: "POST",
      url: base,
      payload: { name: "analysis", path: "test.ipynb" },
    });
    let startedCompletion!: () => void,
      startedExecution!: () => void,
      finishExecution!: () => void;
    const completionStarted = new Promise<void>((resolve) => {
      startedCompletion = resolve;
    });
    const executionStarted = new Promise<void>((resolve) => {
      startedExecution = resolve;
    });
    vi.spyOn(kernelProtocol, "completeRemoteCell").mockImplementation(
      async (_t, _id, _code, _pos, _s, signal) => {
        startedCompletion();
        return new Promise((_res, rej) =>
          signal.addEventListener(
            "abort",
            () =>
              rej(Object.assign(new Error("cancelled"), { statusCode: 409 })),
            { once: true },
          ),
        );
      },
    );
    vi.spyOn(kernelProtocol, "executeRemoteCell").mockImplementation(
      async () => {
        startedExecution();
        await new Promise<void>((resolve) => {
          finishExecution = resolve;
        });
        return { outputs: [], executionCount: 1 };
      },
    );
    const complete = () =>
      app
        .inject({
          method: "POST",
          url: base + "/owned/complete",
          payload: { code: "df.", cursorPos: 3 },
        })
        .then((r) => r.statusCode);
    const stale = complete();
    await completionStarted;
    const execute = app
      .inject({
        method: "POST",
        url: base + "/owned/execute",
        payload: { code: "2+2" },
      })
      .then((r) => r.statusCode);
    await executionStarted;
    const busy = await complete();
    finishExecution();
    expect(await execute).toBe(200);
    expect(await stale).toBe(409);
    expect(busy).toBe(409);
    expect(
      remote.mock.calls.some(([path]) => path.endsWith("/interrupt")),
    ).toBe(false);
  } finally {
    await app.close();
  }
});
