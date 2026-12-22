import { afterEach, expect, it, vi } from "vitest";
import { spawn } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  symlinkSync,
  readFileSync,
  readdirSync,
  rmSync,
  existsSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
const loader = pathToFileURL(resolve("node_modules/tsx/dist/loader.mjs")).href;
const source = resolve("src/server/cli.ts");
const roots: string[] = [];
const shutdowns: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const stop of shutdowns.splice(0)) await stop();
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const root = realpathSync(
    mkdtempSync(join(tmpdir(), "miracle projects Проверка ")),
  );
  roots.push(root);
  const projectA = join(root, "project a"),
    projectB = join(root, "project b"),
    install = join(root, "installation");
  mkdirSync(projectA);
  mkdirSync(projectB);
  async function run(
    cwd: string,
    args: string[],
    overrides: NodeJS.ProcessEnv = {},
  ) {
    return new Promise<{ code: number | null; out: string }>((done, reject) => {
      const child = spawn(
        process.execPath,
        ["--import", loader, source, ...args],
        {
          cwd,
          env: {
            ...process.env,
            PORT: "",
            MIRACLE_DATA_DIR: "",
            APP_ORIGIN: "",
            MIRACLE_INSTALL_ROOT: install,
            ...overrides,
          },
        },
      );
      let out = "";
      child.stdout.on("data", (c) => (out += c));
      child.stderr.on("data", (c) => (out += c));
      child.on("error", reject);
      child.on("close", (code) => done({ code, out }));
    });
  }
  shutdowns.push(
    () => run(projectA, ["stop"]),
    () => run(projectB, ["stop"]),
  );
  return { root, projectA, projectB, install, run };
}
it("lists from an unrelated directory without selecting storage or initializing anything", async () => {
  const f = fixture();
  const env = { PORT: "invalid", MIRACLE_DATA_DIR: join(f.root, "absent") };
  expect(await f.run(f.root, ["list", "--json"], env)).toEqual({
    code: 0,
    out: "[]\n",
  });
  expect((await f.run(f.root, ["list"], env)).out).toContain("miracle start");
  expect((await f.run(f.root, ["list", "--port", "1234"])).code).not.toBe(0);
  expect(existsSync(f.install)).toBe(false);
  expect(existsSync(env.MIRACLE_DATA_DIR)).toBe(false);
  expect(existsSync(join(f.root, ".miracle"))).toBe(false);
  expect((await f.run(f.root, ["status"])).out).toContain("miracle list");
});
it("ignores stale, forged and malformed registrations without disclosing secrets to a reused port", async () => {
  const { createServer } = await import("node:http");
  const f = fixture();
  const received: string[] = [];
  const server = createServer((req, res) => {
    received.push(JSON.stringify([req.method, req.url, req.headers]));
    res.setHeader("x-miracle-proof", "f".repeat(64));
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const dir = join(f.install, "run");
  const token = "b".repeat(64);
  const stale = JSON.stringify({
    port: (server.address() as { port: number }).port,
    projectRoot: f.projectA,
    dataDir: join(f.projectA, ".miracle"),
    token,
    pid: process.pid,
  });
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "stale.json"), stale);
    writeFileSync(join(dir, "malformed.json"), "{");
    const listing = await f.run(f.root, ["list", "--json"]);
    expect(listing).toEqual({ code: 0, out: "[]\n" });
    expect(received).toHaveLength(1);
    expect(received[0]).toContain("x-miracle-probe");
    expect(received[0]).not.toContain("authorization");
    expect(received[0]).not.toContain(token);
    expect(received[0]).not.toContain(f.root);
    expect(readFileSync(join(dir, "stale.json"), "utf8")).toBe(stale);
    expect(readFileSync(join(dir, "malformed.json"), "utf8")).toBe("{");
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
  }
  expect(JSON.parse((await f.run(f.root, ["list", "--json"])).out)).toEqual([]);
});
it("serializes concurrent desktop starts and reuses a CLI workspace without opening a browser", async () => {
  const f = fixture();
  const alias = join(f.root, "alias");
  symlinkSync(f.projectA, alias, "dir");
  const start = async (path: string) => {
    const result = await f.run(f.root, ["start", "--json", "--project-dir", path], {
      WSL_DISTRO_NAME: "Ubuntu",
    });
    expect(result.code, result.out).toBe(0);
    expect(result.out.trim().split("\n")).toHaveLength(1);
    return JSON.parse(result.out);
  };
  const [a, b] = await Promise.all([start(alias), start(f.projectA)]);
  const status = JSON.parse((await f.run(f.projectA, ["status", "--json"])).out);
  expect(a).toEqual({ ...status, started: expect.any(Boolean) });
  expect(b).toEqual({ ...status, started: !a.started });
  expect(status.pid).toBeGreaterThan(0);
  expect(status.url).toBe(`http://127.0.0.1:${status.port}`);
  expect((await f.run(f.projectA, ["start"])).out).toBe(status.url + "\n");

  const cli = await f.run(f.projectB, ["start"]);
  const reused = await start(f.projectB);
  expect(cli.out).toBe(reused.url + "\n");
  expect(reused.started).toBe(false);
  expect(reused.pid).not.toBe(a.pid);
}, 30000);

it("runs two canonical cwd projects independently and reuses symlink aliases with isolated ports", async () => {
  const f = fixture();
  const alias = join(f.root, "alias");
  symlinkSync(f.projectA, alias, "dir");
  const first = await f.run(f.projectA, ["start"]);
  expect(first.code, first.out).toBe(0);
  const a = JSON.parse((await f.run(alias, ["status", "--json"])).out);
  expect(a.projectRoot).toBe(realpathSync(f.projectA));
  expect(a.dataDir).toBe(join(realpathSync(f.projectA), ".miracle"));
  expect(a.port).toBeGreaterThan(0);
  expect(existsSync(join(f.projectA, ".miracle/miracle.sqlite"))).toBe(true);
  expect(existsSync(join(f.install, "data"))).toBe(false);
  expect((await f.run(alias, ["start"])).code).toBe(0);
  expect(
    JSON.parse((await f.run(f.projectA, ["status", "--json"])).out).pid,
  ).toBe(a.pid);
  const second = await f.run(f.root, ["start", "--project-dir", f.projectB]);
  expect(second.code, second.out).toBe(0);
  const b = JSON.parse((await f.run(f.projectB, ["status", "--json"])).out);
  expect(b.port).not.toBe(a.port);
  const projects = [a, b].map(({ id, projectRoot, dataDir, url, port }) => ({
    id,
    projectRoot,
    dataDir,
    url,
    port,
  }));
  const listing = await f.run(f.root, ["list", "--json"]);
  expect(listing.code, listing.out).toBe(0);
  expect(JSON.parse(listing.out)).toEqual(projects);
  expect((await f.run(f.root, ["ls"])).out).toBe(
    `${a.id}  ${a.url}  ${f.projectA}\n${b.id}  ${b.url}  ${f.projectB}\n`,
  );
  expect(
    JSON.parse(
      (
        await f.run(f.root, ["list", "--json"], {
          MIRACLE_INSTALL_ROOT: join(f.root, "another installation"),
        })
      ).out,
    ),
  ).toEqual([]);
  expect((await fetch(a.url + "/api/session")).status).toBe(200);
  expect((await fetch(b.url + "/api/session")).status).toBe(200);
  const states = readdirSync(join(f.install, "run"));
  expect(states).toHaveLength(2);
  for (const state of states)
    expect(statSync(join(f.install, "run", state)).mode & 0o777).toBe(0o600);
  expect(readdirSync(join(f.install, "logs"))).toHaveLength(2);
  expect(a.id).toMatch(/^[a-f0-9]{32}$/);
  expect(
    (await f.run(f.root, ["stop", "--id", a.id, "--project-dir", f.projectB]))
      .code,
  ).not.toBe(0);
  expect(
    (
      await f.run(f.root, ["stop", "--id", a.id.slice(0, 10)], {
        PORT: "invalid",
      })
    ).code,
  ).toBe(0);
  expect((await f.run(f.root, ["stop", a.id])).code).not.toBe(0);
  expect(JSON.parse((await f.run(f.root, ["list", "--json"])).out)).toEqual([
    projects[1],
  ]);
  expect(
    JSON.parse((await f.run(f.projectB, ["status", "--json"])).out).pid,
  ).toBe(b.pid);
}, 30000);
it("treats data-dir only as storage and rejects another project claiming the same active storage", async () => {
  const f = fixture();
  const data = join(f.root, "external storage");
  shutdowns.push(() => f.run(f.projectA, ["stop", "--data-dir", data]));
  const started = await f.run(f.projectA, ["start", "--data-dir", data]);
  expect(started.code, started.out).toBe(0);
  const status = JSON.parse(
    (await f.run(f.projectA, ["status", "--json"], { MIRACLE_DATA_DIR: data }))
      .out,
  );
  expect(status.projectRoot).toBe(realpathSync(f.projectA));
  expect(status.dataDir).toBe(data);
  expect((await f.run(f.root, ["list"])).out).toContain(
    `${status.url}  ${f.projectA}  (data: ${data})`,
  );
  const foreignStatus = JSON.parse(
    (await f.run(f.projectB, ["status", "--json", "--data-dir", data])).out,
  );
  expect(foreignStatus.projectRoot).toBe(realpathSync(f.projectA));
  const conflict = await f.run(f.projectB, ["start", "--data-dir", data]);
  expect(conflict.code).not.toBe(0);
  expect(conflict.out).toMatch(/another project|different project/i);
  const alias = join(f.root, "storage alias");
  symlinkSync(data, alias, "dir");
  expect((await f.run(f.projectA, ["start", "--data-dir", alias])).code).toBe(
    0,
  );
  const moved = join(f.root, "moved");
  const { renameSync } = await import("node:fs");
  renameSync(f.projectA, moved);
  try {
    expect((await f.run(f.root, ["stop", status.id])).code).toBe(0);
    expect(existsSync(f.projectA)).toBe(false);
  } finally {
    renameSync(moved, f.projectA);
  }
}, 30000);
it("backs up and restores only the selected stopped project", async () => {
  const f = fixture();
  const backup = join(f.root, "backup");
  expect((await f.run(f.projectA, ["start"])).code).toBe(0);
  const a = JSON.parse((await f.run(f.projectA, ["status", "--json"])).out);
  const original = (await (await fetch(a.url + "/api/session")).json()) as {
    workspaceId: string;
  };
  await f.run(f.projectA, ["stop"]);
  const copied = await f.run(f.root, [
    "backup",
    backup,
    "--project-dir",
    f.projectA,
  ]);
  expect(copied.code, copied.out).toBe(0);
  const restored = await f.run(f.projectB, ["restore", backup]);
  expect(restored.code, restored.out).toBe(0);
  expect((await f.run(f.projectB, ["start"])).code).toBe(0);
  const b = JSON.parse((await f.run(f.projectB, ["status", "--json"])).out);
  expect(
    (
      (await (await fetch(b.url + "/api/session")).json()) as {
        workspaceId: string;
      }
    ).workspaceId,
  ).toBe(original.workspaceId);
}, 30000);
it("rejects explicit environment port changes while reusing the running project", async () => {
  const f = fixture();
  expect((await f.run(f.projectA, ["start"])).code).toBe(0);
  const a = JSON.parse((await f.run(f.projectA, ["status", "--json"])).out);
  const different = a.port === 65535 ? 65534 : a.port + 1;
  const changed = await f.run(f.projectA, ["start"], {
    PORT: String(different),
  });
  expect(changed.code).not.toBe(0);
  expect(changed.out).toMatch(/already running on port/);
  const invalid = await f.run(f.projectA, ["start", "--port", "0"]);
  expect(invalid.code).not.toBe(0);
  expect(invalid.out).toMatch(/Invalid PORT/);
  expect(
    JSON.parse((await f.run(f.projectA, ["status", "--json"])).out).pid,
  ).toBe(a.pid);
}, 30000);
it("preserves APP_ORIGIN for the direct development server behind Vite", async () => {
  const { createServer } = await import("node:net");
  const f = fixture();
  const probe = createServer();
  await new Promise<void>((r) => probe.listen(0, "127.0.0.1", r));
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>((r) => probe.close(() => r()));
  const child = spawn(
    process.execPath,
    ["--import", loader, resolve("src/server/index.ts")],
    {
      cwd: f.projectA,
      env: {
        ...process.env,
        PORT: String(port),
        APP_ORIGIN: "http://127.0.0.1:5178",
        MIRACLE_RUNTIME_PORT: "",
        MIRACLE_DATA_DIR: join(f.projectA, ".miracle"),
        MIRACLE_INSTALL_ROOT: f.install,
      },
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    },
  );
  const exited = new Promise<void>((r) => child.once("exit", () => r()));
  try {
    await new Promise<void>((done, reject) => {
      const timer = setTimeout(
        () => reject(Error("Direct server did not start")),
        5000,
      );
      child.once("message", () => {
        clearTimeout(timer);
        done();
      });
      child.once("error", reject);
    });
    const { request } = await import("node:http");
    const status = await new Promise<number | undefined>((done, reject) => {
      const req = request(
        `http://127.0.0.1:${port}/api/session`,
        {
          headers: { host: "127.0.0.1:5178", origin: "http://127.0.0.1:5178" },
        },
        (response) => {
          response.resume();
          response.once("end", () => done(response.statusCode));
        },
      );
      req.on("error", reject);
      req.end();
    });
    expect(status).toBe(200);
    expect((await fetch(`http://127.0.0.1:${port}/api/session`)).status).toBe(
      403,
    );
    expect(JSON.parse((await f.run(f.root, ["list", "--json"])).out)).toEqual([
      {
        projectRoot: f.projectA,
        dataDir: join(f.projectA, ".miracle"),
        url: "http://127.0.0.1:5178",
        port: 5178,
      },
    ]);
  } finally {
    child.kill("SIGTERM");
    child.disconnect();
    await exited;
  }
  expect(readdirSync(join(f.install, "run", "dev"))).toEqual([]);
  expect(JSON.parse((await f.run(f.root, ["list", "--json"])).out)).toEqual([]);
}, 10000);
it("lists a ready test stand in its original installation while isolating its app data", async () => {
  const f = fixture();
  const { buildApp } = await import("../src/server/app.js");
  const { devInstanceRegistration } =
    await import("../src/server/runtime-instances.js");
  const projectRoot = f.projectA;
  const dataDir = join(f.root, "stand data");
  const isolated = join(f.root, "stand install");
  const url = "http://127.0.0.1:5182";
  vi.stubEnv("MIRACLE_INSTALL_ROOT", f.install);
  try {
    const registration = devInstanceRegistration();
    vi.stubEnv("MIRACLE_INSTALL_ROOT", isolated);
    const api = await buildApp({
      projectRoot,
      dataDir,
      appOrigin: url,
      serveStatic: false,
      instanceProbeKey: registration.key,
    });
    api.addHook("onClose", registration.close);
    try {
      const address = await api.listen({ host: "127.0.0.1", port: 0 });
      await registration.publish({
        projectRoot,
        dataDir,
        url,
        port: Number(new URL(address).port),
      });
      const listing = await f.run(f.root, ["list", "--json"]);
      expect(JSON.parse(listing.out)).toEqual([
        { projectRoot, dataDir, url, port: 5182 },
      ]);
      const desktop = await f.run(f.root, ["start", "--json", "--project-dir", projectRoot]);
      expect(desktop.code, desktop.out).toBe(0);
      expect(JSON.parse(desktop.out)).toEqual({
        projectRoot, dataDir, url, port: 5182, status: "running", started: false, pid: null,
      });
      expect(existsSync(join(projectRoot, ".miracle"))).toBe(false);
      expect(existsSync(join(isolated, "run"))).toBe(false);
    } finally {
      await api.close();
    }
    expect(readdirSync(join(f.install, "run", "dev"))).toEqual([]);
  } finally {
    vi.unstubAllEnvs();
  }
});
it("allows one server per canonical project even when storage overrides differ", async () => {
  const f = fixture();
  const custom = join(f.root, "custom state"),
    other = join(f.root, "other state");
  shutdowns.push(
    () => f.run(f.projectA, ["stop", "--data-dir", custom]),
    () => f.run(f.projectA, ["stop", "--data-dir", other]),
  );
  const started = await f.run(f.projectA, ["start", "--data-dir", custom]);
  expect(started.code, started.out).toBe(0);
  const initial = JSON.parse(
    (await f.run(f.projectA, ["status", "--json", "--data-dir", custom])).out,
  );
  const alias = join(f.root, "same project alias");
  symlinkSync(f.projectA, alias, "dir");
  for (const args of [
    ["start"],
    ["start", "--data-dir", other],
    ["status", "--json"],
    ["stop"],
  ]) {
    const result = await f.run(alias, args);
    expect(result.code, result.out).not.toBe(0);
    expect(result.out).toMatch(
      /already running.*different.*data|already running.*storage/i,
    );
    expect(result.out).toContain(custom);
  }
  expect(existsSync(join(f.projectA, ".miracle"))).toBe(false);
  expect(existsSync(other)).toBe(false);
  expect((await f.run(f.projectA, ["start", "--data-dir", custom])).code).toBe(
    0,
  );
  expect(
    JSON.parse(
      (await f.run(f.projectA, ["status", "--json", "--data-dir", custom])).out,
    ).pid,
  ).toBe(initial.pid);
  await f.run(f.projectA, ["stop", "--data-dir", custom]);
  const switched = await f.run(f.projectA, ["start"]);
  expect(switched.code, switched.out).toBe(0);
}, 30000);
it("serializes concurrent default/custom storage launches to one project server", async () => {
  const f = fixture();
  const custom = join(f.root, "concurrent state");
  shutdowns.push(() => f.run(f.projectA, ["stop", "--data-dir", custom]));
  const candidates = [["start"], ["start", "--data-dir", custom]];
  const launched = await Promise.all(
    candidates.map((args) => f.run(f.projectA, args)),
  );
  expect(launched.filter((r) => r.code === 0)).toHaveLength(1);
  const loser = launched.findIndex((r) => r.code !== 0);
  const retried = await f.run(f.projectA, candidates[loser]!);
  expect(retried.code, retried.out).not.toBe(0);
  expect(retried.out).toMatch(
    /already running.*different.*data|already running.*storage/i,
  );
  expect(
    readdirSync(join(f.install, "run")).filter((name) =>
      name.endsWith(".json"),
    ),
  ).toHaveLength(1);
}, 30000);
