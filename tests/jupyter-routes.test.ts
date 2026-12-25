import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import Fastify from "fastify";
import { afterEach, expect, it, vi } from "vitest";
import { registerJupyterRoutes } from "../src/server/jupyter-routes.js";
import { JupyterService } from "../src/server/jupyter-service.js";
import { Database, migrate } from "../src/server/db.js";
import { ProjectStore, problem } from "../src/server/project-store.js";
import { SecretBox } from "../src/server/secrets.js";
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

function setup(store?: ProjectStore) {
  const app = Fastify();
  const remote = vi.fn<ssh.JupyterTunnel["json"]>(async (path) => {
    if (path === "api/kernelspecs") return { kernelspecs };
    throw Error("Unexpected request to " + path);
  });
  const tunnel = {
    serverKey: connection.baseUrl,
    json: remote,
    download: vi.fn<ssh.JupyterTunnel["download"]>(),
    close: vi.fn(async () => {}),
    channels: vi.fn<ssh.JupyterTunnel["channels"]>(),
  };
  vi.spyOn(ssh, "openJupyterTunnel").mockResolvedValue(tunnel);
  registerJupyterRoutes(app, () => {}, new JupyterService(store));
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

it("downloads original Jupyter bytes to a free project path and respects write locks", async () => {
  const projectRoot = mkdtempSync(join(tmpdir(), "miracle-jupyter-download-"));
  const db = new Database(join(projectRoot, ".miracle"));
  migrate(db, () => {});
  const store = new ProjectStore(db, new SecretBox(Buffer.alloc(32)), {
    projectRoot, dataDir: db.dataDir, workspaceId: crypto.randomUUID(), instanceId: crypto.randomUUID(),
  });
  const { app, connect, tunnel, remote } = setup(store);
  try {
    const { id } = await connect();
    const url = `${endpoint}/${id}/files/download`;
    const post = (path: string, directory = "data") =>
      app.inject({ method: "POST", url, payload: { path, directory } });
    const path = "résultats/a #1.parquet";
    const bytes = Buffer.from([0, 0xff, 0x80, 0x41]);
    tunnel.download.mockImplementation(async () => Readable.from([bytes]));
    remote.mockClear();
    mkdirSync(join(projectRoot, "data"));
    writeFileSync(join(projectRoot, "data/a #1.parquet"), "local");
    const result = await post(path);
    expect(result.statusCode).toBe(201);
    expect(result.json()).toEqual({ name: "a #1 (копия).parquet", path: "data/a #1 (копия).parquet" });
    expect(readFileSync(join(projectRoot, result.json().path))).toEqual(bytes);
    expect(readFileSync(join(projectRoot, "data/a #1.parquet"), "utf8")).toBe("local");
    expect(tunnel.download).toHaveBeenCalledWith("files/r%C3%A9sultats/a%20%231.parquet", expect.any(AbortSignal));
    expect((await post("../outside")).statusCode).toBe(400);
    expect(tunnel.download).toHaveBeenCalledTimes(1);
    expect((await post(path, "../outside")).statusCode).toBeGreaterThanOrEqual(400);
    const check = vi.spyOn(store.work, "checkProjectFileEntries").mockImplementation(() => {
      throw problem(409, "Файл занят");
    });
    expect((await post("folder/locked.ipynb", "")).statusCode).toBe(409);
    expect(check).toHaveBeenCalledWith(["locked.ipynb"], false);
    expect(readdirSync(projectRoot).sort()).toEqual([".miracle", "data"]);
    expect(remote).not.toHaveBeenCalled();
  } finally {
    await app.close();
    db.close();
    rmSync(projectRoot, { recursive: true, force: true });
  }
});

it("creates a notebook with its requested name in the selected directory", async () => {
  const { app, connect, remote } = setup();
  try {
    const { id } = await connect();
    const url = `${endpoint}/${id}/contents`;
    const directory = "résultats";
    const name = "сводка ?.ipynb";
    const path = "résultats/сводка ?.ipynb";
    const staged = {
      type: "notebook", path: "résultats/Untitled.ipynb", writable: true, last_modified: "t1",
    };
    const moved = { ...staged, path, last_modified: "t2" };
    const model = {
      ...moved, name, format: "json",
      content: { nbformat: 4, nbformat_minor: 5, cells: [], metadata: {} },
    };
    remote.mockClear()
      .mockRejectedValueOnce(Object.assign(Error("missing"), { statusCode: 404 }))
      .mockResolvedValueOnce(staged).mockResolvedValueOnce(staged)
      .mockResolvedValueOnce(moved).mockResolvedValueOnce(model);
    const create = (filename: string) => app.inject({ method: "POST", url, payload: { path: directory, name: filename } });
    for (const invalid of [".ipynb", "notes", "../outside.ipynb", "a\\b.ipynb", "a\u0000.ipynb"]) {
      expect((await create(invalid)).statusCode).toBe(400);
    }
    expect(remote).not.toHaveBeenCalled();

    const result = await create(name);
    expect(result.statusCode).toBe(200);
    expect(result.json()).toEqual(model);
    const target = "api/contents/r%C3%A9sultats/%D1%81%D0%B2%D0%BE%D0%B4%D0%BA%D0%B0%20%3F.ipynb";
    expect(remote.mock.calls).toEqual([
      [target + "?content=0"],
      ["api/contents/r%C3%A9sultats", "POST", { type: "notebook" }],
      ["api/contents/r%C3%A9sultats/Untitled.ipynb?content=0"],
      ["api/contents/r%C3%A9sultats/Untitled.ipynb", "PATCH", { path }],
      [target],
    ]);

    remote.mockClear().mockResolvedValueOnce({ ...moved, type: "file" });
    expect((await create(name)).statusCode).toBe(409);
    expect(remote.mock.calls).toEqual([[target + "?content=0"]]);
  } finally {
    await app.close();
  }
});

it("cleans up only the staged notebook after a destination conflict", async () => {
  const { app, connect, remote } = setup();
  const patchStarted = Promise.withResolvers<void>();
  const patchReply = Promise.withResolvers<never>();
  try {
    const { id } = await connect(), peer = await connect();
    const url = `${endpoint}/${id}/contents`;
    const staged = { type: "notebook", path: "Untitled.ipynb", writable: true, last_modified: "t1" };
    const existing = { type: "file", path: "report.ipynb", last_modified: "t2" };
    remote.mockClear()
      .mockRejectedValueOnce(Object.assign(Error("missing"), { statusCode: 404 }))
      .mockResolvedValueOnce(staged)
      .mockResolvedValueOnce(staged)
      .mockImplementationOnce(async () => {
        patchStarted.resolve();
        return patchReply.promise;
      })
      .mockResolvedValueOnce(staged)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(existing);
    const pending = app.inject({ method: "POST", url, payload: { path: "", name: "report.ipynb" } });
    await Promise.race([
      patchStarted.promise,
      pending.then(reply => { throw Error("Creation returned before PATCH: " + reply.statusCode); }),
    ]);
    const competing = await app.inject({
      method: "POST", url: `${endpoint}/${peer.id}/files`, payload: { path: "report.ipynb" },
    });
    expect(competing.statusCode).toBe(409);
    patchReply.reject(Object.assign(Error("exists"), { statusCode: 409 }));
    expect((await pending).statusCode).toBe(409);
    expect((await app.inject({ method: "GET", url, query: { path: "report.ipynb", content: "0" } })).json()).toEqual(existing);
    expect(remote.mock.calls.filter(([, method]) => method === "DELETE")).toEqual([
      ["api/contents/Untitled.ipynb", "DELETE"],
    ]);
  } finally {
    patchReply.promise.catch(() => {});
    patchReply.reject(Error("Test closed during PATCH"));
    await app.close();
  }
});

it("keeps the destination when Jupyter moved the notebook before losing the response", async () => {
  const { app, connect, remote } = setup();
  try {
    const { id } = await connect();
    const url = `${endpoint}/${id}/contents`;
    const staged = { type: "notebook", path: "Untitled.ipynb", writable: true, last_modified: "t1" };
    const moved = { ...staged, path: "report.ipynb", last_modified: "t2" };
    const missing = Object.assign(Error("missing"), { statusCode: 404 });
    remote.mockClear()
      .mockRejectedValueOnce(missing)
      .mockResolvedValueOnce(staged)
      .mockResolvedValueOnce(staged)
      .mockRejectedValueOnce(Object.assign(Error("response lost"), { statusCode: 422 }))
      .mockRejectedValueOnce(missing)
      .mockResolvedValueOnce(moved);
    const result = await app.inject({ method: "POST", url, payload: { path: "", name: moved.path } });
    expect(result.statusCode).toBe(422);
    const current = await app.inject({ method: "GET", url, query: { path: moved.path, content: "0" } });
    expect(current.json()).toEqual(moved);
    expect(remote.mock.calls.filter(([, method]) => method === "DELETE")).toHaveLength(0);
  } finally {
    await app.close();
  }
});

it("keeps a successful case-only rename when the old spelling still resolves", async () => {
  const { app, connect, remote } = setup();
  try {
    const { id } = await connect();
    const url = `${endpoint}/${id}/contents`;
    const staged = { type: "notebook", path: "Untitled.ipynb", writable: true, last_modified: "t1" };
    const moved = { ...staged, path: "untitled.ipynb" };
    remote.mockClear()
      .mockRejectedValueOnce(Object.assign(Error("missing"), { statusCode: 404 }))
      .mockResolvedValueOnce(staged)
      .mockResolvedValueOnce(staged)
      .mockRejectedValueOnce(Object.assign(Error("response lost"), { statusCode: 422 }))
      .mockResolvedValueOnce({ type: "directory", path: "", content: [moved] });
    const result = await app.inject({ method: "POST", url, payload: { path: "", name: moved.path } });
    expect(result.statusCode).toBe(422);
    expect(remote.mock.calls.filter(([, method]) => method === "DELETE")).toHaveLength(0);
  } finally {
    await app.close();
  }
});

it("preserves a staged notebook edited after Jupyter created it", async () => {
  const { app, connect, remote } = setup();
  try {
    const { id } = await connect();
    const url = `${endpoint}/${id}/contents`;
    const staged = { type: "notebook", path: "Untitled.ipynb", writable: true, last_modified: "t1" };
    const edited = { ...staged, last_modified: "t2" };
    remote.mockClear()
      .mockRejectedValueOnce(Object.assign(Error("missing"), { statusCode: 404 }))
      .mockResolvedValueOnce(staged)
      .mockResolvedValueOnce(edited)
      .mockResolvedValueOnce(edited);
    const result = await app.inject({ method: "POST", url, payload: { path: "", name: "report.ipynb" } });
    expect(remote.mock.calls.filter(([, method]) => method === "PATCH" || method === "DELETE")).toHaveLength(0);
    expect(result.statusCode).toBe(409);
  } finally {
    await app.close();
  }
});

it("renames a notebook in its directory using only metadata and a native PATCH", async () => {
  const { app, connect, remote } = setup();
  try {
    const { id } = await connect();
    const url = `${endpoint}/${id}/contents`;
    const path = "résultats/notes #1.ipynb";
    const name = "сводка ?.ipynb";
    const destination = "résultats/" + name;
    const target = "api/contents/r%C3%A9sultats/notes%20%231.ipynb";
    const old = { type: "notebook", path, writable: true, last_modified: "t1" };
    const moved = { ...old, path: destination, last_modified: "t2" };
    remote.mockResolvedValueOnce(old);
    const metadata = await app.inject({ method: "GET", url, query: { path, content: "0" } });
    expect(metadata.json()).toEqual(old);
    expect(remote).toHaveBeenLastCalledWith(target + "?content=0");
    remote.mockClear().mockResolvedValueOnce(old).mockResolvedValueOnce(moved);
    const result = await app.inject({ method: "PATCH", url, payload: { path, name, expectedLastModified: "t1" } });
    expect(result.statusCode).toBe(200);
    expect(result.json()).toEqual({ path: destination, name, lastModified: "t2", previousPath: path, previousLastModified: "t1" });
    expect(remote.mock.calls).toEqual([[target + "?content=0"], [target, "PATCH", { path: destination }]]);
  } finally {
    await app.close();
  }
});

it("rejects unsafe names, stale revisions, wrong models, read-only notebooks and occupied destinations", async () => {
  const { app, connect, remote } = setup();
  try {
    const { id } = await connect();
    const path = "draft.ipynb";
    const url = `${endpoint}/${id}/contents`;
    const rename = (name = "new.ipynb") => app.inject({ method: "PATCH", url, payload: { path, name, expectedLastModified: "t1" } });
    remote.mockClear();
    for (const invalid of [".ipynb", "  .ipynb", "../new.ipynb", "a/b.ipynb", "a\\b.ipynb", "a\u0000.ipynb", "no-extension", "x".repeat(250) + ".ipynb"]) {
      expect((await rename(invalid)).statusCode).toBe(400);
    }
    expect(remote).not.toHaveBeenCalled();
    const old = { type: "notebook", path, writable: true, last_modified: "t1" };
    remote.mockResolvedValueOnce({ ...old, type: "directory" });
    expect((await rename()).statusCode).toBe(400);
    remote.mockResolvedValueOnce({ ...old, last_modified: "t2" });
    const stale = await rename();
    expect(stale.statusCode).toBe(409);
    expect(stale.json().code).toBe("REVISION_CONFLICT");
    remote.mockResolvedValueOnce({ ...old, writable: false });
    expect((await rename()).statusCode).toBe(403);
    remote.mockResolvedValueOnce(old);
    expect((await rename(path)).statusCode).toBe(200);
    remote.mockResolvedValueOnce(old).mockRejectedValueOnce(Object.assign(Error("exists"), { statusCode: 409 }));
    expect((await rename()).statusCode).toBe(409);
    expect(remote.mock.calls.filter(([, method]) => method)).toEqual([["api/contents/draft.ipynb", "PATCH", { path: "new.ipynb" }]]);
  } finally {
    await app.close();
  }
});

it("reserves both names during a rename and releases them after a remote conflict", async () => {
  const { app, connect, remote } = setup();
  const started = Promise.withResolvers<void>();
  const response = Promise.withResolvers<unknown>();
  try {
    const first = await connect(), peer = await connect();
    const path = "old.ipynb", name = "new.ipynb";
    const old = { type: "notebook", path, writable: true, last_modified: "t1" };
    const rename = () => app.inject({
      method: "PATCH", url: `${endpoint}/${first.id}/contents`,
      payload: { path, name, expectedLastModified: "t1" },
    }).then((reply) => reply.statusCode);
    remote.mockResolvedValueOnce(old).mockImplementationOnce(async () => {
      started.resolve();
      return response.promise;
    });
    const pending = rename();
    await started.promise;
    for (const candidate of [path, name]) {
      const competing = await app.inject({
        method: "PUT", url: `${endpoint}/${peer.id}/contents`,
        payload: { path: candidate, expectedLastModified: "t1", content: { nbformat: 4, cells: [] } },
      });
      expect(competing.statusCode).toBe(409);
    }
    response.reject(Object.assign(Error("exists"), { statusCode: 409 }));
    expect(await pending).toBe(409);
    remote.mockResolvedValueOnce(old).mockResolvedValueOnce({ ...old, path: name });
    expect(await rename()).toBe(200);
  } finally {
    response.resolve(null);
    await app.close();
  }
});

it("creates a named Jupyter file without overwriting an existing file", async () => {
  const { app, connect, remote } = setup();
  try {
    const { id } = await connect();
    const url = `${endpoint}/${id}/files`;
    const path = "reports/read me.#config";
    const target = "api/contents/reports/read%20me.%23config";
    const created = {
      path,
      name: "read me.#config",
      type: "file",
      last_modified: "t1",
    };
    remote.mockImplementation(async (resource, method, data) => {
      if (resource === target + "?content=0" && method === undefined)
        return Promise.reject(
          Object.assign(Error("missing"), { statusCode: 404 }),
        );
      if (resource === target && method === "PUT") {
        expect(data).toEqual({ type: "file", format: "text", content: "" });
        return created;
      }
      throw Error("Unexpected request " + resource);
    });
    const add = () => app.inject({ method: "POST", url, payload: { path } });
    const response = await add();
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      path,
      name: "read me.#config",
      type: "file",
    });
    remote.mockResolvedValueOnce(created);
    expect((await add()).statusCode).toBe(409);
    expect(
      remote.mock.calls.filter(([, method]) => method === "PUT"),
    ).toHaveLength(1);
    const invalid = await app.inject({
      method: "POST",
      url,
      payload: { path: "../outside" },
    });
    expect(invalid.statusCode).toBe(400);
  } finally {
    await app.close();
  }
});

it.each(["file", "notebook"])("deletes only the selected writable %s at the confirmed revision", async (type) => {
  const { app, connect, remote } = setup();
  try {
    const { id } = await connect();
    const path = type === "file" ? "notes/test.txt" : "notes/test.ipynb";
    const target = "api/contents/" + path;
    const metadata = { type, path, writable: true, last_modified: "t1" };
    remote.mockImplementation(async (resource, method) => {
      if (resource === target + "?content=0") return metadata;
      if (resource === target && method === "DELETE") return null;
      throw Error("Unexpected request " + resource);
    });
    const remove = (expectedLastModified: string) => app.inject({
      method: "DELETE", url: endpoint + "/" + id + "/files",
      query: { path, expectedLastModified },
    });
    expect((await remove("old")).statusCode).toBe(409);
    metadata.type = "directory";
    expect((await remove("t1")).statusCode).toBe(400);
    metadata.type = type;
    metadata.writable = false;
    expect((await remove("t1")).statusCode).toBe(403);
    metadata.writable = true;
    expect((await remove("t1")).statusCode).toBe(200);
    expect(remote.mock.calls.filter(([, method]) => method === "DELETE")).toEqual([[target, "DELETE"]]);
  } finally {
    await app.close();
  }
});

it("creates a named Jupyter directory without putting over an existing entry", async () => {
  const { app, connect, remote } = setup();
  try {
    const { id } = await connect();
    const name = "сводка ? #1", path = "reports/" + name;
    const target = "api/contents/reports/" + encodeURIComponent(name);
    const model = { type: "directory", path, writable: true, last_modified: "t1" };
    const create = (path: string) => app.inject({ method: "POST", url: `${endpoint}/${id}/directories`, payload: { path } });
    remote.mockClear();
    for (const invalid of ["", "/", "../private", "reports/", "reports/  ", "a\\b", "x".repeat(256)])
      expect((await create(invalid)).statusCode).toBe(400);
    expect(remote).not.toHaveBeenCalled();
    remote.mockResolvedValueOnce(model).mockResolvedValueOnce({ ...model, type: "file" })
      .mockRejectedValueOnce(Object.assign(Error("denied"), { statusCode: 403 }));
    for (const code of [409, 409, 403]) expect((await create(path)).statusCode).toBe(code);
    expect(remote.mock.calls.every(([, method]) => !method)).toBe(true);
    const missing = Object.assign(Error("missing"), { statusCode: 404 });
    remote.mockClear().mockRejectedValueOnce(missing).mockResolvedValueOnce(model);
    const response = await create(path);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ ...model, name });
    expect(remote.mock.calls).toEqual([[target + "?content=0"], [target, "PUT", { type: "directory" }]]);
    remote.mockRejectedValueOnce(missing).mockResolvedValueOnce({ ...model, path: "other" });
    expect((await create(path)).statusCode).toBe(422);
  } finally {
    await app.close();
  }
});

it("renames only a writable current Jupyter directory to an available sibling name", async () => {
  const { app, connect, remote } = setup();
  try {
    const { id } = await connect();
    const path = "reports/old", name = "итог #1", destination = "reports/" + name;
    const old = { type: "directory", path, writable: true, last_modified: "t1" };
    const rename = (newName = name, source = path) => app.inject({
      method: "PATCH", url: `${endpoint}/${id}/directories`,
      payload: { path: source, name: newName, expectedLastModified: "t1" },
    });
    remote.mockClear();
    for (const invalid of ["", " ", ".", "..", "a/b", "a\\b", "x".repeat(256)])
      expect((await rename(invalid)).statusCode).toBe(400);
    for (const source of ["", "/", "a/../old"])
      expect((await rename(name, source)).statusCode).toBe(400);
    expect(remote).not.toHaveBeenCalled();
    remote.mockResolvedValueOnce({ ...old, type: "file" }).mockResolvedValueOnce({ ...old, path: "other" })
      .mockResolvedValueOnce({ ...old, writable: false }).mockResolvedValueOnce({ ...old, last_modified: "newer" })
      .mockResolvedValueOnce(old).mockResolvedValueOnce({ ...old, path: destination });
    for (const code of [400, 400, 403, 409, 409]) expect((await rename()).statusCode).toBe(code);
    remote.mockResolvedValueOnce(old);
    expect((await rename("old")).statusCode).toBe(200);
    expect(remote.mock.calls.every(([, method]) => !method)).toBe(true);
    const missing = Object.assign(Error("missing"), { statusCode: 404 });
    remote.mockClear().mockResolvedValueOnce(old).mockRejectedValueOnce(missing)
      .mockResolvedValueOnce({ ...old, path: destination, last_modified: "t2" });
    const result = await rename();
    expect(result.statusCode).toBe(200);
    expect(result.json()).toEqual({
      path: destination, name, previousPath: path, previousLastModified: "t1", lastModified: "t2", directory: true,
    });
    expect(remote.mock.calls).toEqual([
      ["api/contents/reports/old?content=0"],
      ["api/contents/reports/" + encodeURIComponent(name) + "?content=0"],
      ["api/contents/reports/old", "PATCH", { path: destination }],
    ]);
    remote.mockResolvedValueOnce(old).mockRejectedValueOnce(missing)
      .mockResolvedValueOnce({ ...old, type: "file", path: destination });
    expect((await rename()).statusCode).toBe(422);
  } finally {
    await app.close();
  }
});

it("reserves both Jupyter subtrees while renaming, and releases both on remote conflict", async () => {
  const { app, connect, remote } = setup();
  const pending = Promise.withResolvers<never>(), started = Promise.withResolvers<void>();
  try {
    const first = await connect(), second = await connect();
    const model = { type: "directory", path: "old", writable: true, last_modified: "t1" };
    remote.mockResolvedValueOnce(model)
      .mockRejectedValueOnce(Object.assign(Error("missing"), { statusCode: 404 }))
      .mockImplementationOnce(async () => { started.resolve(); return pending.promise; });
    const renaming = app.inject({
      method: "PATCH", url: `${endpoint}/${first.id}/directories`,
      payload: { path: "old", name: "new", expectedLastModified: "t1" },
    }).then(reply => reply.statusCode);
    await started.promise;
    const create = (path: string) => app.inject({
      method: "POST", url: `${endpoint}/${second.id}/directories`, payload: { path },
    });
    for (const path of ["old/sub", "new/sub"]) expect((await create(path)).statusCode).toBe(409);
    pending.reject(Object.assign(Error("exists"), { statusCode: 409 }));
    expect(await renaming).toBe(409);
    for (const path of ["old/sub", "new/sub"]) {
      remote.mockRejectedValueOnce(Object.assign(Error("missing"), { statusCode: 404 }))
        .mockResolvedValueOnce({ ...model, path });
      expect((await create(path)).statusCode).toBe(200);
    }
  } finally {
    await app.close();
  }
});

it("deletes only the confirmed Jupyter directory with a single native request", async () => {
  const { app, connect, remote } = setup();
  try {
    const { id } = await connect();
    const path = "reports/план & итог";
    const target = "api/contents/reports/" + encodeURIComponent("план & итог");
    const model = { type: "directory", path, writable: true, last_modified: "t1" };
    const remove = (value = path, version = "t1") => app.inject({
      method: "DELETE", url: `${endpoint}/${id}/directories`,
      query: { path: value, expectedLastModified: version },
    });
    remote.mockClear();
    for (const invalid of ["", "/", ".", "..", "reports/../other", "reports/"])
      expect((await remove(invalid)).statusCode).toBe(400);
    expect(remote).not.toHaveBeenCalled();
    remote.mockResolvedValueOnce({ ...model, type: "file" })
      .mockResolvedValueOnce({ ...model, type: "notebook" })
      .mockResolvedValueOnce({ ...model, path: "other" })
      .mockResolvedValueOnce({ ...model, writable: false })
      .mockResolvedValueOnce(model);
    for (const expected of [400, 400, 400, 403])
      expect((await remove()).statusCode).toBe(expected);
    expect((await remove(path, "old")).statusCode).toBe(409);
    expect(remote.mock.calls.every(([url, method]) => url === target + "?content=0" && !method)).toBe(true);
    remote.mockClear().mockResolvedValueOnce(model).mockResolvedValueOnce(null);
    expect((await remove()).statusCode).toBe(200);
    expect(remote.mock.calls).toEqual([[target + "?content=0"], [target, "DELETE"]]);
  } finally {
    await app.close();
  }
});

it("guards the Jupyter subtree across connections and releases it after a rejected deletion", async () => {
  const { app, connect, remote } = setup();
  try {
    const first = await connect(), second = await connect();
    const pending = Promise.withResolvers<null>();
    const started = Promise.withResolvers<void>();
    remote.mockImplementation(async (resource, method) => {
      if (method === "DELETE") {
        if (resource !== "api/contents/reports") return null;
        started.resolve();
        return pending.promise;
      }
      const path = resource.slice("api/contents/".length).split("?")[0];
      return { type: path.endsWith(".txt") ? "file" : "directory", path, writable: true, last_modified: "t1" };
    });
    const remove = (id: string, path: string) => app.inject({
      method: "DELETE", url: `${endpoint}/${id}/${path.endsWith(".txt") ? "files" : "directories"}`,
      query: { path, expectedLastModified: "t1" },
    }).then(response => response.statusCode);
    const deleting = remove(first.id, "reports");
    await started.promise;
    expect(await remove(second.id, "reports/notes.txt")).toBe(409);
    expect(await remove(second.id, "reports/sub")).toBe(409);
    expect(await remove(second.id, "reports-2/note.txt")).toBe(200);
    pending.reject(Object.assign(Error("Denied"), { statusCode: 422 }));
    expect(await deleting).toBe(422);
    expect(await remove(second.id, "reports/notes.txt")).toBe(200);
  } finally {
    await app.close();
  }
});

it("opens extensionless UTF-8 files and saves only a current writable text document", async () => {
  const { app, connect, remote } = setup();
  try {
    const { id } = await connect();
    const url = `${endpoint}/${id}/files`;
    const path = "reports/README";
    const stored = {
      path,
      name: "README",
      type: "file",
      writable: true,
      last_modified: "t1",
      format: "text",
      content: "\ufeffПривет\r\n",
      size: 17,
    };
    remote.mockImplementation(async (resource, method, data) => {
      if (
        resource.startsWith("api/contents/reports/README?") &&
        method !== "PUT"
      )
        return stored;
      if (resource === "api/contents/reports/README" && method === "PUT") {
        expect(data).toEqual({
          type: "file",
          format: "text",
          content: "\ufeffПока\r\n",
        });
        return { ...stored, last_modified: "t2" };
      }
      throw Error("Unexpected request " + resource);
    });
    const view = await app.inject({ method: "GET", url, query: { path } });
    expect(view.json()).toMatchObject({
      kind: "text",
      content: "\ufeffПривет\r\n",
      lastModified: "t1",
      writable: true,
    });
    const save = (expectedLastModified: string) =>
      app.inject({
        method: "PUT",
        url,
        payload: { path, content: "\ufeffПока\r\n", expectedLastModified },
      });
    expect((await save("older")).statusCode).toBe(409);
    expect((await save("t1")).json()).toEqual({ ok: true, lastModified: "t2" });
    stored.writable = false;
    expect((await save("t1")).statusCode).toBe(403);
    expect(
      remote.mock.calls.filter(([, method]) => method === "PUT"),
    ).toHaveLength(1);
  } finally {
    await app.close();
  }
});

it.each([
  { format: "base64", content: "/wABXg==" },
  { format: "text", content: "\u0000binary" },
])(
  "protects binary Jupyter data advertised as $format and downloads the original bytes",
  async ({ format, content }) => {
    const { app, connect, remote, tunnel } = setup();
    try {
      const { id } = await connect();
      const url = `${endpoint}/${id}/files`;
      const path = "reports/données.bin";
      remote.mockImplementation(async () => ({
        path,
        name: "données.bin",
        type: "file",
        writable: true,
        last_modified: "t1",
        size: 4,
        format,
        content,
      }));
      const view = await app.inject({ method: "GET", url, query: { path } });
      expect(view.json()).toMatchObject({ kind: "binary", path, size: 4 });
      expect(view.json()).not.toHaveProperty("content");
      const save = await app.inject({
        method: "PUT",
        url,
        payload: { path, content: "replace", expectedLastModified: "t1" },
      });
      expect(save.statusCode).toBe(415);
      expect(remote.mock.calls.some(([, method]) => method === "PUT")).toBe(
        false,
      );
      const bytes = Buffer.from([255, 0, 1, 94]);
      tunnel.download.mockImplementation(async (resource) => {
        if (resource !== "files/reports/donn%C3%A9es.bin")
          throw Error("Unexpected download " + resource);
        return Readable.from([bytes]);
      });
      const download = await app.inject({
        method: "GET",
        url: url + "/download",
        query: { path },
      });
      expect(download.headers["content-type"]).toBe("application/octet-stream");
      expect(download.headers["content-disposition"]).toContain(
        "UTF-8''donn%C3%A9es.bin",
      );
      expect(download.rawPayload).toEqual(bytes);
    } finally {
      await app.close();
    }
  },
);

it("retains the in-flight cell result when the remote service refuses a restart", async () => {
  const { app, remote, connect } = setup();
  const running = Promise.withResolvers<void>(),
    finishCell = Promise.withResolvers<void>(),
    restarting = Promise.withResolvers<void>(),
    refuse = Promise.withResolvers<void>();
  try {
    const { id } = await connect(),
      base = `${endpoint}/${id}/kernels`;
    remote.mockResolvedValueOnce({ id: "owned" });
    await app.inject({
      method: "POST",
      url: base,
      payload: { name: "analysis", path: "a.ipynb" },
    });
    vi.spyOn(kernelProtocol, "executeRemoteCell").mockImplementation(
      async (_t, _id, _code, _session, _signal, _ready, sent) => {
        sent!();
        running.resolve();
        await finishCell.promise;
        return {
          status: "ok",
          executionCount: 4,
          outputs: [{ text: "saved" }],
        };
      },
    );
    const output = app
      .inject({
        method: "POST",
        url: base + "/owned/execute",
        payload: { code: "4" },
      })
      .then((r) => r.json());
    await running.promise;
    remote.mockImplementationOnce(async () => {
      restarting.resolve();
      await refuse.promise;
      throw Object.assign(Error("unavailable"), { statusCode: 422 });
    });
    const restart = app
      .inject({ method: "POST", url: base + "/owned/restart" })
      .then((r) => r.statusCode);
    await restarting.promise;
    finishCell.resolve();
    refuse.resolve();
    expect(await restart).toBe(422);
    expect(await output).toMatchObject({
      status: "ok",
      executionCount: 4,
      outputs: [{ text: "saved" }],
    });
  } finally {
    finishCell.resolve();
    refuse.resolve();
    await app.close();
  }
});

it("cancels a run before its WebSocket opens without submitting code or interrupting an idle kernel", async () => {
  const { app, connect, remote, tunnel } = setup();
  const events = new EventEmitter(),
    opened = Promise.withResolvers<void>();
  const send = vi.fn();
  try {
    const { id } = await connect(),
      base = `${endpoint}/${id}/kernels`;
    remote.mockResolvedValueOnce({ id: "owned" });
    await app.inject({
      method: "POST",
      url: base,
      payload: { name: "analysis", path: "x.ipynb" },
    });
    tunnel.channels.mockImplementation(() => {
      opened.resolve();
      return {
        send,
        addEventListener: events.on.bind(events),
        close: vi.fn(),
      } as unknown as ReturnType<typeof tunnel.channels>;
    });
    const run = app
      .inject({
        method: "POST",
        url: base + "/owned/execute",
        payload: { code: "print(1)" },
      })
      .then((r) => r.statusCode);
    await opened.promise;
    expect(
      (await app.inject({ method: "POST", url: base + "/owned/interrupt" }))
        .statusCode,
    ).toBe(200);
    events.emit("open");
    expect(await run).toBe(409);
    expect(send).not.toHaveBeenCalled();
    expect(remote.mock.calls.some(([p]) => p.endsWith("/interrupt"))).toBe(
      false,
    );
  } finally {
    await app.close();
  }
});

it("restarts the owned kernel in place, supersedes a stuck execution and serializes kernel controls", async () => {
  const { app, remote, connect } = setup();
  const running = Promise.withResolvers<void>();
  const restarting = Promise.withResolvers<void>();
  const resumed = Promise.withResolvers<void>();
  try {
    const { id } = await connect();
    const foreign = await connect();
    const base = `${endpoint}/${id}/kernels`;
    const call = (action: string, payload?: object) =>
      app.inject({ method: "POST", url: base + "/k1/" + action, payload });
    remote.mockImplementation(async (path) => {
      if (path === "api/kernels") return { id: "k1" };
      if (path === "api/kernels/k1/restart") {
        restarting.resolve();
        await resumed.promise;
        return { id: "k1" };
      }
      return null;
    });
    const execute = vi
      .spyOn(kernelProtocol, "executeRemoteCell")
      .mockImplementationOnce(
        async (_t, _id, _code, _session, signal, _ready, sent) => {
          sent!();
          running.resolve();
          await new Promise<void>((_resolve, reject) =>
            signal!.addEventListener(
              "abort",
              () => reject(new Error("superseded")),
              { once: true },
            ),
          );
          return { outputs: [], executionCount: null };
        },
      )
      .mockResolvedValue({ outputs: [], executionCount: 1 });
    await app.inject({
      method: "POST",
      url: base,
      payload: { name: "analysis", path: "a.ipynb" },
    });
    expect(
      (
        await app.inject({
          method: "POST",
          url: `${endpoint}/${foreign.id}/kernels/k1/restart`,
        })
      ).statusCode,
    ).toBe(404);
    const old = call("execute", { code: "while True: pass" }).then(r => ({
      status: r.statusCode, body: r.body,
    }));
    await running.promise;
    const restart = call("restart").then((r) => r.json());
    await restarting.promise;
    for (const [action, body] of [
      ["restart", undefined],
      ["interrupt", undefined],
      ["execute", { code: "2" }],
      ["complete", { code: "df", cursorPos: 2 }],
    ] as const) {
      expect((await call(action, body)).statusCode).toBe(409);
    }
    resumed.resolve();
    expect(await restart).toEqual({ id: "k1", name: "analysis" });
    expect(await old).toEqual({ status: 409, body: expect.stringContaining("Ядро перезапущено. Код был отправлен в ядро.") });
    expect((await call("execute", { code: "2" })).statusCode).toBe(200);
    expect(execute.mock.calls[0][3]).not.toBe(execute.mock.calls[1][3]);
    expect(
      remote.mock.calls.filter(([p]) => p.endsWith("/restart")),
    ).toHaveLength(1);
    expect(remote.mock.calls.some(([p]) => p.endsWith("/interrupt"))).toBe(
      false,
    );
  } finally {
    resumed.resolve();
    await app.close();
  }
});

it("allows retry after a refused restart and releases the owned kernel only once on overlapping shutdown", async () => {
  const { app, remote, connect } = setup();
  const closing = Promise.withResolvers<void>(),
    finish = Promise.withResolvers<void>();
  try {
    const { id } = await connect();
    const base = `${endpoint}/${id}/kernels`,
      kernel = base + "/mine";
    remote.mockResolvedValueOnce({ id: "mine" });
    await app.inject({
      method: "POST",
      url: base,
      payload: { name: "analysis", path: "a.ipynb" },
    });
    remote.mockRejectedValueOnce(
      Object.assign(new Error("offline"), { statusCode: 422 }),
    );
    expect(
      (await app.inject({ method: "POST", url: kernel + "/restart" }))
        .statusCode,
    ).toBe(422);
    remote.mockResolvedValueOnce({ id: "mine" });
    expect(
      (await app.inject({ method: "POST", url: kernel + "/restart" }))
        .statusCode,
    ).toBe(200);
    remote.mockImplementation(async () => {
      closing.resolve();
      await finish.promise;
      return null;
    });
    const shutdown = app
      .inject({ method: "DELETE", url: kernel })
      .then((r) => r.statusCode);
    await closing.promise;
    const duplicate = app
      .inject({ method: "DELETE", url: kernel })
      .then((r) => r.statusCode);
    expect(
      (await app.inject({ method: "POST", url: kernel + "/restart" }))
        .statusCode,
    ).toBe(409);
    finish.resolve();
    expect(await Promise.all([shutdown, duplicate])).toEqual([200, 200]);
    expect(
      remote.mock.calls.filter(
        ([p, m]) => p === "api/kernels/mine" && m === "DELETE",
      ),
    ).toHaveLength(1);
    expect(
      (await app.inject({ method: "POST", url: kernel + "/interrupt" }))
        .statusCode,
    ).toBe(404);
  } finally {
    finish.resolve();
    await app.close();
  }
});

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

it("suggests visible Jupyter files for wiki links without fetching any file contents", async () => {
  const { app, connect, remote } = setup();
  try {
    const { id } = await connect();
    const url = endpoint + "/" + id + "/search";
    const entry = (path: string, type = "file") => ({
      name: path.split("/").at(-1), path, type,
    });
    const nested = "queries/cafe\u0301.sql";
    const root = {
      type: "directory", path: "",
      content: [
        entry("open.ipynb", "notebook"), entry("analysis.ipynb", "notebook"),
        entry("queries", "directory"), entry("notes.md"), entry(".env"),
        entry(".miracle", "directory"), entry(".git", "directory"),
        entry(".ipynb_checkpoints", "directory"),
      ],
    };
    remote.mockClear().mockImplementation(async path => {
      if (path === "api/contents") return root;
      if (path === "api/contents/queries")
        return { type: "directory", path: "queries", content: [entry(nested)] };
      throw new Error("Unexpected request " + path);
    });
    const search = async (q: string, path = "") =>
      (await app.inject({ method: "GET", url, query: {
        filesOnly: "1", q, path, excludePath: "open.ipynb",
      } })).json();
    expect(await search("")).toEqual({
      files: ["analysis.ipynb", "notes.md", nested], incomplete: false,
    });
    expect(await search("RIES/CAFÉ")).toEqual({ files: [nested], incomplete: false });
    expect(await search("", ".miracle/hidden")).toEqual({ files: [], incomplete: false });
    expect(remote.mock.calls.map(([path]) => path)).toEqual([
      "api/contents", "api/contents/queries", "api/contents", "api/contents/queries",
    ]);

    root.content = Array.from({ length: 41 }, (_, i) => entry(i + ".py"));
    const limited = await search(".py");
    expect(limited.files).toHaveLength(40);
    expect(limited.incomplete).toBe(true);
    const names = await app.inject({ method: "GET", url, query: { namesOnly: "1", q: ".py" } });
    expect(names.json()).toEqual({ items: [], incomplete: false });
    for (const query of [{ q: "" }, { q: "", namesOnly: "1" }])
      expect((await app.inject({ method: "GET", url, query })).statusCode).toBeGreaterThanOrEqual(400);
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
      fileScope: expect.stringMatching(/^[a-f0-9]{64}$/),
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
    const hints = await app.inject({ method: "GET", url, query: { filesOnly: "1" } });
    expect(hints.json()).toEqual({ files: [], incomplete: false });
    expect(reads.every((read) => !read.aborted)).toBe(true);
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
      undefined,
      expect.any(String),
    );
    expect(JSON.parse(remote.mock.calls.at(-1)![4]!)).toEqual({ type: "notebook", format: "json", content });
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

it("lets inspection coexist with completion and cancels both when running Python", async () => {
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
    const inspect = () => app.inject({
      method: "POST", url: base + "/owned/inspect", payload: { code: "fn(", cursorPos: 2 },
    }).then(reply => reply.statusCode);
    const inspected = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const pending = [...inspected];
    vi.spyOn(kernelProtocol, "inspectRemoteCell").mockImplementation(async (_t, _id, _code, _pos, _s, signal) => {
      pending.shift()!.resolve();
      return new Promise((_res, reject) => signal.addEventListener("abort",
        () => reject(Object.assign(Error("cancelled"), { statusCode: 409 })), { once: true }));
    });
    const stale = complete();
    await completionStarted;
    const first = inspect();
    await inspected[0].promise;
    const second = inspect();
    await inspected[1].promise;
    expect(await first).toBe(409);
    expect(vi.mocked(kernelProtocol.completeRemoteCell).mock.calls[0][5].aborted).toBe(false);
    const execute = app
      .inject({
        method: "POST",
        url: base + "/owned/execute",
        payload: { code: "2+2" },
      })
      .then((r) => r.statusCode);
    await executionStarted;
    expect(await complete()).toBe(409);
    expect(await inspect()).toBe(409);
    finishExecution();
    expect(await execute).toBe(200);
    expect(await stale).toBe(409);
    expect(await second).toBe(409);
    expect(
      remote.mock.calls.some(([path]) => path.endsWith("/interrupt")),
    ).toBe(false);
  } finally {
    await app.close();
  }
});

it("queues addressed launches, joins duplicate HTTP requests and cancels only the waiting cell", async () => {
  const { app, connect, remote } = setup();
  const admitted = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  try {
    const { id } = await connect();
    const path = "work.ipynb";
    const base = `${endpoint}/${id}/kernels`;
    const model = {
      type: "notebook", name: path, path, writable: true, last_modified: "v1",
      content: { nbformat: 4, nbformat_minor: 5, metadata: {}, cells: ["one", "two"].map(id =>
        ({ id, cell_type: "code", source: "print(1)", metadata: {}, execution_count: null, outputs: [] })) },
    };
    remote.mockImplementation(async (url, method) => {
      if (url === "api/kernels" && method === "POST") return { id: "py" };
      if (url === "api/kernels/py" && method === "DELETE") return {};
      if (!url.startsWith("api/contents/work.ipynb")) throw Error("Unexpected call " + url);
      if (method === "PUT") { model.last_modified = "v2"; }
      return model;
    });
    const python = vi.spyOn(kernelProtocol, "executeRemoteCell").mockImplementation(async () => {
      admitted.resolve(); await finish.promise;
      return { outputs: [], executionCount: 1 };
    });
    await app.inject({ method: "POST", url: base, payload: { path, name: "analysis" } });
    const run = (cellId: string, mutationId: string, target = path) => app.inject({
      method: "POST", url: base + "/py/execute", payload: { path: target, cellId, mutationId },
    }).then(reply => reply);
    const status = (request: string, method: "GET" | "DELETE" = "GET") => app.inject({
      method, url: base + "/py/executions/" + request,
    });
    expect((await run("one", "bad-path", "else.ipynb")).statusCode).toBe(409);
    const interrupt = (mutationId: string) => app.inject({
      method: "POST", url: base + "/py/interrupt", payload: { mutationId },
    });
    const first = run("one", "a");
    await admitted.promise;
    const duplicate = run("one", "a"), second = run("two", "b");
    expect((await run("two", "a")).statusCode).toBe(409);
    await vi.waitFor(async () => { expect((await status("b")).json()).toEqual({ status: "queued" }); });
    expect((await interrupt("b")).json()).toEqual({ interrupted: false });
    expect((await status("a", "DELETE")).json()).toEqual({ cancelled: false });
    expect((await status("b", "DELETE")).json()).toEqual({ cancelled: true });
    expect((await second).statusCode).toBe(409);
    finish.resolve();
    const result = await first;
    expect(result.statusCode).toBe(200);
    expect(result.json()).toMatchObject({ cellId: "one", source: "print(1)", previousLastModified: "v1", lastModified: "v2", persisted: true });
    expect((await interrupt("a")).json()).toEqual({ interrupted: false });
    expect((await duplicate).json()).toEqual(result.json());
    expect((await run("one", "a")).json()).toEqual(result.json());
    expect((await status("b")).json()).toEqual({ status: "cancelled" });
    await status("early", "DELETE");
    expect((await run("one", "early")).statusCode).toBe(409);
    expect(python).toHaveBeenCalledTimes(1);
    expect(remote.mock.calls.filter(([, method]) => method === "PUT")).toHaveLength(1);
  } finally { finish.resolve(); await app.close(); }
});

it("discards the completed output when a kernel restarts before its notebook PUT", async () => {
  const { app, connect, remote } = setup();
  const reading = Promise.withResolvers<void>(), finishRead = Promise.withResolvers<void>();
  try {
    const { id } = await connect();
    const base = `${endpoint}/${id}/kernels`;
    const path = "slow.ipynb";
    const model = {
      type: "notebook", path, name: path, writable: true, last_modified: "v1",
      content: { nbformat: 4, nbformat_minor: 5, metadata: {}, cells: [
        { id: "one", cell_type: "code", source: "1", metadata: {}, outputs: [], execution_count: null },
      ] },
    };
    remote.mockImplementation(async (url, method) => {
      if (url === "api/kernels" || url === "api/kernels/py/restart") return { id: "py" };
      if (url === "api/kernels/py" && method === "DELETE") return {};
      if (url === "api/contents/slow.ipynb?content=0") {
        reading.resolve(); await finishRead.promise;
      }
      return model;
    });
    vi.spyOn(kernelProtocol, "executeRemoteCell").mockResolvedValue({ outputs: [], executionCount: 1 });
    await app.inject({ method: "POST", url: base, payload: { path, name: "analysis" } });
    const run = app.inject({
      method: "POST", url: base + "/py/execute", payload: { path, cellId: "one", mutationId: "run" },
    }).then(reply => reply.statusCode);
    await reading.promise;
    expect((await app.inject({ method: "POST", url: base + "/py/restart" })).statusCode).toBe(200);
    finishRead.resolve();
    expect(await run).toBe(409);
    expect(remote.mock.calls.some(([, method]) => method === "PUT")).toBe(false);
  } finally { finishRead.resolve(); await app.close(); }
});
