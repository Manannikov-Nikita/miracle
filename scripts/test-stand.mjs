import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { closeSync, existsSync, openSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { createServer } from "node:net";
import { delimiter, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { startJupyter } from "./test-stand/jupyter.mjs";

const run = promisify(execFile);
const repo = resolve(fileURLToPath(new URL("../", import.meta.url)));
const root = join(repo, ".local", "test-stand");
const stateFile = join(root, "running.json");
const args = process.argv.slice(2);
const byDistrict = args.includes("--by-district");
const project = join(root, byDistrict ? "project-districts" : "project");
const workspace = join(root, byDistrict ? "workspace-districts" : "workspace");
if (
  args.some(
    (arg) =>
      !["start", "stop", "--connectors", "--offline", "--by-district"].includes(
        arg,
      ),
  ) ||
  (args.includes("--connectors") && args.includes("--offline"))
)
  throw new Error(
    "Usage: npm run stand [-- [--by-district] [--offline | --connectors]], or npm run stand:stop",
  );
const composeArgs = [
  "compose",
  "--project-name",
  "miracle-stand-" +
    createHash("sha256").update(repo).digest("hex").slice(0, 10),
  "--profile",
  "test",
];
const composeEnv = {
  ...process.env,
  MIRACLE_CLICKHOUSE_PORT: "0",
  MIRACLE_TRINO_PORT: "0",
};
const compose = (argv, options) =>
  run("docker", [...composeArgs, ...argv], {
    env: composeEnv,
    cwd: repo,
    ...options,
  });
const controller = new AbortController();
const { signal } = controller;
let dockerUsed = false;

async function connectors() {
  if (args.includes("--offline")) return [];
  try {
    let endpoint = process.env.DOCKER_HOST;
    if (process.env.DOCKER_CONTEXT || !endpoint) {
      const context = process.env.DOCKER_CONTEXT
        ? [process.env.DOCKER_CONTEXT]
        : [];
      const result = await run(
        "docker",
        [
          "context",
          "inspect",
          ...context,
          "--format",
          "{{.Endpoints.docker.Host}}",
        ],
        { signal },
      );
      endpoint = result.stdout.trim();
    }
    if (!endpoint.startsWith("unix://"))
      throw new Error("A local Docker Unix socket is required.");
    // Pin the verified socket for startup and shutdown even if the user's context changes.
    delete composeEnv.DOCKER_CONTEXT;
    composeEnv.DOCKER_HOST = endpoint;
    dockerUsed = true;
    await compose(
      ["up", "-d", "--wait", "--wait-timeout", "180", "clickhouse", "trino"],
      { signal },
    );
    const url = async (service, port) => {
      const { stdout } = await compose(["port", service, port], { signal });
      if (!/^127\.0\.0\.1:\d+$/.test(stdout.trim()))
        throw new Error("Unexpected address for " + service);
      return "http://" + stdout.trim();
    };
    return [
      {
        name: "ClickHouse · demo",
        engine: "clickhouse",
        url: await url("clickhouse", "8123"),
        database: "demo",
        username: "miracle_reader",
        password: "miracle_reader_local",
      },
      {
        name: "Trino · TPC-H",
        engine: "trino",
        url: await url("trino", "8080"),
        username: "miracle_reader",
        catalog: "tpch",
        schema: "tiny",
      },
    ];
  } catch (error) {
    // A failed Compose up may already have started one engine in this stand.
    if (dockerUsed)
      await compose(["stop", "clickhouse", "trino"]).catch(() => {});
    dockerUsed = false;
    signal.throwIfAborted();
    const reason = error.stderr?.trim().split("\n").at(-1) || error.message;
    if (args.includes("--connectors"))
      throw new Error("ClickHouse/Trino: " + reason);
    console.warn(
      "ClickHouse/Trino unavailable; continuing with DuckDB, SQLite and Jupyter. " +
        reason,
    );
    return [];
  }
}

async function freePort(preferred = 0) {
  const probe = createServer();
  try {
    await new Promise((ok, fail) =>
      probe.once("error", fail).listen(preferred, "127.0.0.1", ok),
    );
  } catch (error) {
    if (preferred && error.code === "EADDRINUSE") return freePort();
    throw error;
  }
  const port = probe.address().port;
  await new Promise((ok, fail) =>
    probe.close((error) => (error ? fail(error) : ok())),
  );
  return port;
}

// SQLite releases this per-checkout lock on process exit, including an interrupted startup.
const state = { id: randomBytes(16).toString("hex"), phase: "starting" };
const stopFile = (id) => join(root, "stop-" + id);
async function readState() {
  try {
    return JSON.parse(await readFile(stateFile, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
}
async function recordState() {
  const temp = stateFile + ".tmp";
  await writeFile(temp, JSON.stringify(state), { mode: 0o600 });
  await rename(temp, stateFile);
}
function takeLock(db) {
  try {
    db.exec("BEGIN IMMEDIATE");
    return true;
  } catch (error) {
    if (error.errcode === 5) return false;
    throw error;
  }
}
const children = [];
let api, vite, preparedConnectors;
function startChild(command, argv, name, env = process.env) {
  signal.throwIfAborted();
  const fd = openSync(join(root, name + ".log"), "a", 0o600);
  const child = spawn(command, argv, {
    stdio: ["ignore", fd, fd],
    env,
    cwd: project,
  });
  closeSync(fd);
  const done = new Promise((ok) => child.once("close", ok));
  children.push({ child, done });
  const failed = () =>
    controller.abort(
      new Error(name + " exited. See " + join(root, name + ".log")),
    );
  child.once("error", failed);
  child.once("exit", failed);
}

async function start() {
  const webPort = Number(process.env.MIRACLE_STAND_PORT || 5178);
  if (!Number.isInteger(webPort) || webPort < 1 || webPort > 65535)
    throw new Error("MIRACLE_STAND_PORT must be an integer from 1 to 65535.");
  const origin = "http://127.0.0.1:" + webPort;
  process.env.GIT_CEILING_DIRECTORIES = [
    root,
    process.env.GIT_CEILING_DIRECTORIES,
  ]
    .filter(Boolean)
    .join(delimiter);
  state.byDistrict = byDistrict;
  state.origin = origin;
  await recordState();
  const apiPort = await freePort();
  const target = "http://127.0.0.1:" + apiPort;
  const { createServer: createVite } = await import("vite");
  vite = await createVite({
    root: repo,
    cacheDir: "node_modules/.vite-stand",
    optimizeDeps: { entries: ["index.html"] },
    logLevel: "error",
    server: {
      host: "127.0.0.1",
      port: webPort,
      strictPort: true,
      fs: {
        deny: [
          ".env",
          ".env.*",
          "*.{crt,pem}",
          "**/.git/**",
          "**/.local/**",
          "**/.miracle/**",
          "**/.codegraph/**",
        ],
      },
      watch: { ignored: ["**/.local/**", "**/.codegraph/**"] },
      proxy: {
        "/api": { target, changeOrigin: false },
        "/agent": { target, changeOrigin: false },
      },
    },
  });
  await vite.listen();
  const generated = await run(
    process.execPath,
    [
      "scripts/generate-test-project.mjs",
      "--project",
      project,
      ...(byDistrict ? ["--by-district"] : []),
    ],
    { cwd: repo, signal },
  );
  if (generated.stdout.trim()) console.log(generated.stdout.trim());
  // Keep the optional Docker download parallel with local Jupyter initialization.
  preparedConnectors = connectors();
  preparedConnectors.catch(() => {});
  const profile = await startJupyter({
    root,
    project,
    repo,
    freePort,
    startChild,
    signal,
  });
  const external = await preparedConnectors;
  signal.throwIfAborted();
  process.env.MIRACLE_INSTALL_ROOT = join(root, "install");
  const { buildApp } = await import("../src/server/app.ts");
  api = await buildApp({
    projectRoot: project,
    dataDir: workspace,
    appOrigin: origin,
    serveStatic: false,
  });
  await api.listen({ host: "127.0.0.1", port: apiPort });

  const headers = { host: new URL(origin).host, origin };
  const session = await api.inject({
    method: "GET",
    url: "/api/session",
    headers,
  });
  headers.cookie = String(session.headers["set-cookie"]).split(";")[0];
  headers["x-csrf-token"] = session.json().csrfToken;
  async function request(method, url, payload) {
    signal.throwIfAborted();
    const response = await api.inject({ method, url, headers, payload });
    if (response.statusCode < 200 || response.statusCode >= 300)
      throw new Error(
        method +
          " " +
          url +
          " failed (" +
          response.statusCode +
          "): " +
          response.json().error,
      );
    return response.json();
  }
  const connections = await request("GET", "/api/connections");
  for (const input of external) {
    const saved = connections.find(
      (c) => c.engine === input.engine && c.name === input.name,
    );
    const connection = saved
      ? await request("PATCH", "/api/connections/" + saved.id, input)
      : await request("POST", "/api/connections", input);
    await request("POST", "/api/connections/" + connection.id + "/test", {});
  }
  const profiles = await request("GET", "/api/jupyter/profiles");
  const old = profiles.find((p) => p.sshHost === profile.sshHost);
  const saved = old
    ? await request("PUT", "/api/jupyter/profiles/" + old.id, profile)
    : await request("POST", "/api/jupyter/profiles", profile);
  const connection = await request(
    "POST",
    "/api/jupyter/profiles/" + saved.id + "/connect",
    {},
  );
  const base = "/api/jupyter/connections/" + connection.id;
  try {
    const folder = await request("GET", base + "/contents?path=");
    if (
      !connection.kernels.some((k) => k.name === "python3") ||
      folder.type !== "directory"
    )
      throw new Error(
        "Jupyter could not open the project or find the Python kernel.",
      );
  } finally {
    await request("DELETE", base);
  }
  signal.throwIfAborted();
  state.phase = "ready";
  state.connectors = external.length > 0;
  await recordState();
  console.log(
    `Stand ready: ${origin}\nDuckDB · SQLite · Jupyter (Python)${external.length ? " · ClickHouse · Trino" : ""}\nCtrl+C or npm run stand:stop`,
  );
  if (!signal.aborted)
    await new Promise((ok) =>
      signal.addEventListener("abort", ok, { once: true }),
    );
}

async function main() {
  await mkdir(root, { recursive: true, mode: 0o700 });
  const lock = new DatabaseSync(join(root, "stand.lock.sqlite"));
  try {
    if (!takeLock(lock)) {
      let owner;
      for (let n = 0; n < 100 && !owner?.origin; n++) {
        owner = await readState();
        if (!owner?.origin) await delay(50);
      }
      if (!owner?.origin || !/^[0-9a-f]{32}$/.test(owner.id))
        throw new Error("Stand is initializing. Retry shortly.");
      if (args.includes("stop")) {
        await writeFile(stopFile(owner.id), "", { mode: 0o600 });
        for (let n = 0; n < 1200; n++) {
          if (takeLock(lock) || (await readState())?.id !== owner.id)
            return console.log("Stand stopped.");
          await delay(100);
        }
        throw new Error("Still waiting for the stand to stop.");
      }
      if (Boolean(owner.byDistrict) !== byDistrict)
        throw new Error(
          `The ${owner.byDistrict ? "district" : "standard"} project is already running at ${owner.origin}. Run npm run stand:stop before switching projects.`,
        );
      if (
        args.includes("--connectors") &&
        owner.phase === "ready" &&
        !owner.connectors
      )
        throw new Error(
          `The stand is running offline. Use npm run stand:stop, then npm run stand -- ${byDistrict ? "--by-district " : ""}--connectors.`,
        );
      return console.log(`Stand ${owner.phase}: ${owner.origin}`);
    }
    if (args.includes("stop")) return console.log("Stand is stopped.");
    const stop = () => controller.abort();
    for (const name of ["SIGINT", "SIGTERM"]) process.once(name, stop);
    const poll = setInterval(() => {
      if (existsSync(stopFile(state.id))) stop();
    }, 100);
    try {
      await start();
      if (signal.aborted && signal.reason?.name !== "AbortError")
        throw signal.reason;
    } catch (error) {
      if (!signal.aborted || signal.reason?.name !== "AbortError")
        throw signal.reason || error;
    } finally {
      clearInterval(poll);
      stop();
      await Promise.allSettled([
        api?.close(),
        vite?.close(),
        preparedConnectors,
      ]);
      for (const { child } of children) child.kill("SIGTERM");
      for (const { child, done } of children) {
        const force = setTimeout(() => child.kill("SIGKILL"), 6000);
        await done;
        clearTimeout(force);
      }
      if (dockerUsed) await compose(["stop", "clickhouse", "trino"]);
      await rm(stopFile(state.id), { force: true });
      await rm(stateFile, { force: true });
    }
  } finally {
    lock.close();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
