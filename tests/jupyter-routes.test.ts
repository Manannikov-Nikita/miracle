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

it("searches remote notebook names and cell sources through the Contents API, excluding the draft, checkpoints and outputs", async () => {
  const { app, connect, remote, tunnel } = setup();
  try {
    const { id } = await connect();
    const root = "reports";
    const entry = (path: string, type: string, size?: number) => ({
      name: path.split("/").at(-1),
      path,
      type,
      size,
    });
    const file = "reports/sub/needle report.ipynb";
    const models: Record<string, unknown> = {
      "api/contents/reports": {
        type: "directory",
        path: root,
        content: [
          entry("reports/sub", "directory"),
          entry("reports/.ipynb_checkpoints", "directory"),
          entry("reports/draft.ipynb", "notebook"),
          entry("reports/large.ipynb", "notebook", 20 * 1024 * 1024),
          entry("reports/data.csv", "file"),
          entry("outside/cannot.ipynb", "notebook"),
        ],
      },
      "api/contents/reports/sub": {
        type: "directory",
        path: "reports/sub",
        content: [entry(file, "notebook")],
      },
      "api/contents/reports/sub/needle%20report.ipynb": {
        type: "notebook",
        path: file,
        last_modified: "version1",
        content: {
          cells: [
            {
              id: "one",
              cell_type: "code",
              source: ["# 🐍\n", "foo = 'needle'"],
              outputs: [{ text: "needle" }],
            },
            { cell_type: "markdown", source: "Legacy needle cell" },
            {
              cell_type: "code",
              source: "2 + 2",
              outputs: [{ text: "needle" }],
            },
          ],
        },
      },
    };
    remote.mockImplementation(async (path) => {
      if (!models[path]) throw Error("Unexpected request " + path);
      return models[path];
    });
    const response = await app.inject({
      method: "GET",
      url: endpoint + "/" + id + "/search",
      query: { q: "needle", path: root, excludePath: "reports/draft.ipynb" },
    });
    expect(response.statusCode).toBe(200);
    const { items, incomplete } = response.json();
    expect(items).toHaveLength(3);
    expect(incomplete).toBe(true);
    expect(items[0].target).toEqual({
      kind: "notebook",
      connectionId: id,
      path: file,
    });
    expect(items[1].target).toMatchObject({
      path: file,
      cellIndex: 0,
      cellId: "one",
      lastModified: "version1",
      match: { start: 12, end: 18, text: "needle" },
    });
    expect(items[2].target).toMatchObject({
      path: file,
      cellIndex: 1,
      lastModified: "version1",
      match: { text: "needle" },
    });
    expect(items[1].snippet.text).toContain("foo = 'needle'");
    expect(
      remote.mock.calls
        .slice(1)
        .map(([path]) => path)
        .sort(),
    ).toEqual(Object.keys(models).sort());
    expect(tunnel.channels).not.toHaveBeenCalled();
    const unsafe = await app.inject({
      method: "GET",
      url: endpoint + "/" + id + "/search",
      query: { q: "needle", path: "../outside" },
    });
    expect(unsafe.statusCode).toBe(400);
  } finally {
    await app.close();
  }
});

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

it("cancels the in-flight Contents reads when a new search supersedes the old one", async () => {
  const { app, connect, remote } = setup();
  try {
    const { id } = await connect();
    const paths = Array.from({ length: 8 }, (_, i) => "file" + i + ".ipynb");
    const reads: AbortSignal[] = [];
    let started!: () => void;
    const batch = new Promise<void>((resolve) => {
      started = resolve;
    });
    let first = true;
    remote.mockImplementation(async (path, method, _data, read) => {
      expect(method).toBe("GET");
      if (path === "api/contents") {
        const content = first
          ? paths.map((path) => ({ type: "notebook", name: path, path }))
          : [];
        first = false;
        return { type: "directory", path: "", content };
      }
      reads.push(read!.signal);
      if (reads.length === 3) started();
      return new Promise((_resolve, reject) =>
        read!.signal.addEventListener(
          "abort",
          () => reject(Error("cancelled")),
          { once: true },
        ),
      );
    });
    const url = endpoint + "/" + id + "/search";
    const previous = app
      .inject({ method: "GET", url, query: { q: "previous" } })
      .then((r) => r.statusCode);
    await batch;
    const replacement = await app.inject({
      method: "GET",
      url,
      query: { q: "replacement" },
    });
    expect(await previous).toBe(409);
    expect(replacement.json()).toEqual({ items: [], incomplete: false });
    expect(reads).toHaveLength(3);
    expect(reads.every((r) => r.aborted)).toBe(true);
  } finally {
    await app.close();
  }
});

it("caps remote notebook reads and reports when the global byte budget ends a search", async () => {
  const { app, connect, remote } = setup();
  try {
    const { id } = await connect();
    const files = Array.from({ length: 100 }, (_, i) => "book" + i + ".ipynb");
    let loaded = 0,
      simulateLargeBodies = false;
    remote.mockImplementation(async (url, _method, _data, read) => {
      const path = url.split("/")[2] ?? "";
      if (!path)
        return {
          type: "directory",
          path,
          content: files.map((path) => ({
            type: "notebook",
            name: path,
            path,
          })),
        };
      loaded++;
      expect(read!.maxBytes).toBe(2 * 1024 * 1024);
      if (simulateLargeBodies) read!.onBytes(read!.maxBytes);
      return { type: "notebook", path, content: { cells: [] } };
    });
    const search = () =>
      app.inject({
        method: "GET",
        url: endpoint + "/" + id + "/search",
        query: { q: "absent" },
      });
    expect((await search()).json()).toEqual({ items: [], incomplete: true });
    expect(loaded).toBe(64);
    simulateLargeBodies = true;
    loaded = 0;
    expect((await search()).json()).toEqual({ items: [], incomplete: true });
    expect(loaded).toBeLessThan(12);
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
