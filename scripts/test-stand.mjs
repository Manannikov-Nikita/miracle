import { execFile, fork, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, lstatSync, openSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { createServer } from "node:net";
import { delimiter, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { standDocker } from "./test-stand/docker.mjs";
import {
  prepareJupyter,
  startLocalJupyter,
  dockerJupyterProfile,
} from "./test-stand/jupyter.mjs";

const run = promisify(execFile);
const repo = resolve(fileURLToPath(new URL("../", import.meta.url)));
// Only descendants of this checkout are served. Its ancestors may themselves
// contain .local/worktrees, and checkout names can contain glob metacharacters.
const checkoutGlob = repo.replace(/[\\*?{}[\]()!+@]/g, "\\$&");
const localFiles = checkoutGlob + "/**/.local/**";
const root = join(repo, ".local", "test-stand");
const stateFile = join(root, "running.json");
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    folder: { type: "string" },
    offline: { type: "boolean" },
    connectors: { type: "boolean" },
    "by-district": { type: "boolean" },
    json: { type: "boolean" },
    "if-id": { type: "string" },
  },
});
const command = positionals[0] ?? "start";
if (
  positionals.length > 1 ||
  !["start", "stop", "status"].includes(command) ||
  (values.offline && values.connectors) ||
  (values.folder !== undefined &&
    (command !== "start" ||
      values["by-district"] ||
      values.connectors ||
      values.offline ||
      !/^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,127}$/u.test(values.folder))) ||
  (values.json && command !== "status") ||
  (values["if-id"] !== undefined &&
    (command !== "stop" || !/^[0-9a-f]{32}$/.test(values["if-id"])))
)
  throw new Error(
    "Usage: stand [start [--folder NAME | --by-district] [--offline | --connectors] | status [--json] | stop [--if-id ID]]",
  );
const byDistrict = Boolean(values["by-district"]);
const folder = values.folder;
const offline = Boolean(values.offline || folder);
const project = join(
  root,
  folder ?? (byDistrict ? "project-districts" : "project"),
);
const workspace = folder
  ? join(project, ".miracle")
  : join(root, byDistrict ? "workspace-districts" : "workspace");
if (
  folder &&
  (!lstatSync(project, { throwIfNoEntry: false })?.isDirectory() ||
    !lstatSync(workspace, { throwIfNoEntry: false })?.isDirectory())
)
  throw new Error(
    "--folder requires an existing test project with a local .miracle directory.",
  );
const controller = new AbortController();
const { signal } = controller;
const docker = standDocker(repo, root, project);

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
function notifyCaller(message) {
  if (process.connected) process.send?.(message, () => {});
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
let api, vite;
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
  state.offline = offline;
  if (folder) state.folder = folder;
  else state.jupyter = offline ? "local" : "docker";
  state.connectors = false;
  state.origin = origin;
  await recordState();
  notifyCaller({ type: "miracle-stand", role: "owner", id: state.id });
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
        allow: [repo],
        deny: [
          ".env",
          ".env.*",
          "*.{crt,pem}",
          "**/.git",
          "**/.git/**",
          localFiles,
          "**/.miracle/**",
          "**/.codegraph/**",
        ],
      },
      watch: { ignored: [localFiles, "**/.codegraph/**"] },
      proxy: {
        "/api": { target, changeOrigin: false, ws: true },
        "/agent": { target, changeOrigin: false },
      },
    },
  });
  await vite.listen();
  let profile,
    external = [];
  if (!folder) {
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
    const credentials = await prepareJupyter(root, signal);
    if (offline) {
      profile = await startLocalJupyter(
        { root, project, repo, freePort, startChild, signal },
        credentials,
      );
    } else {
      const services = await docker.start(state.id, signal);
      external = services.connections;
      profile = await dockerJupyterProfile(repo, credentials, services.sshPort);
    }
  }
  signal.throwIfAborted();
  // Advertise the ready stand to the invoking installation while keeping
  // workspace data and agent trust isolated in the stand's own install root.
  const { devInstanceRegistration } =
    await import("../src/server/runtime-instances.ts");
  const registration = devInstanceRegistration();
  process.env.MIRACLE_INSTALL_ROOT = join(root, "install");
  const { buildApp } = await import("../src/server/app.ts");
  api = await buildApp({
    projectRoot: project,
    dataDir: workspace,
    appOrigin: origin,
    instanceProbeKey: registration.key,
    serveStatic: false,
  });
  api.addHook("onClose", registration.close);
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
    // Query the seeded table through Miracle's own engine without adding a run to the user's history.
    const { engineMetadata } = await import("../src/server/connectors.ts");
    const table =
      input.engine === "clickhouse" ? "demo.sales" : "tpch.tiny.orders";
    const result = await engineMetadata(
      input,
      "SELECT count(*) FROM " + table,
      { maxRows: 1, signal },
    );
    if (!(Number(result.rows[0]?.[0]) > 0))
      throw new Error(input.name + " returned no fixture data from " + table);
  }
  if (profile) {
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
  }
  signal.throwIfAborted();
  await registration.publish({
    projectRoot: project,
    dataDir: workspace,
    port: apiPort,
    url: origin,
  });
  state.phase = "ready";
  state.connectors = external.length === 2;
  await recordState();
  console.log(
    folder
      ? `Stand ready: ${origin} · ${folder} · DuckDB\nCtrl+C or npm run stand:stop`
      : `Stand ready: ${origin}\nDuckDB · SQLite · Jupyter (${state.jupyter})${external.length ? " · ClickHouse · Trino" : ""}\nCtrl+C or npm run stand:stop`,
  );
  if (!signal.aborted)
    await new Promise((ok) =>
      signal.addEventListener("abort", ok, { once: true }),
    );
}

function printStatus(current) {
  console.log(
    values.json
      ? JSON.stringify(current)
      : `Stand ${current.phase}${current.origin ? ": " + current.origin : "."}`,
  );
}

async function currentOwner(lock) {
  for (let n = 0; n < 100; n++) {
    const owner = await readState();
    if (owner?.origin && /^[0-9a-f]{32}$/.test(owner.id)) return owner;
    if (takeLock(lock)) return;
    await delay(50);
  }
  throw new Error("Stand is initializing. Retry shortly.");
}

async function main() {
  if (command === "status" && !existsSync(join(root, "stand.lock.sqlite")))
    return printStatus({ phase: "stopped" });
  signal.throwIfAborted();
  await mkdir(root, { recursive: true, mode: 0o700 });
  const lock = new DatabaseSync(join(root, "stand.lock.sqlite"));
  try {
    let owner = takeLock(lock) ? undefined : await currentOwner(lock);
    if (command === "status") {
      if (owner) return printStatus(owner);
      const pending = await docker.pending();
      return printStatus({
        phase: pending ? "cleanup_required" : "stopped",
        id: pending?.id,
      });
    }
    if (owner) {
      if (command === "stop") {
        if (values["if-id"] && values["if-id"] !== owner.id)
          return console.log("The requested stand has stopped.");
        await writeFile(stopFile(owner.id), "", { mode: 0o600 });
        for (let n = 0; n < 1200; n++) {
          if (takeLock(lock)) {
            await docker.down(owner.id);
            return console.log("Stand stopped.");
          }
          if ((await readState())?.id !== owner.id)
            return console.log("The requested stand has stopped.");
          await delay(100);
        }
        throw new Error("Still waiting for the stand to stop.");
      }
      if (owner.folder !== folder || Boolean(owner.byDistrict) !== byDistrict)
        throw new Error(
          `The ${owner.folder ?? (owner.byDistrict ? "district" : "standard")} project is already running at ${owner.origin}. Run npm run stand:stop before switching projects.`,
        );
      // A legacy ready instance has only the connectors flag. During startup,
      // use the requested mode and wait until the owner actually reports readiness.
      const ownerId = owner.id;
      notifyCaller({ type: "miracle-stand", role: "borrower", id: ownerId });
      while (owner.phase === "starting") {
        signal.throwIfAborted();
        if (!offline && owner.offline === true) break;
        await delay(200);
        const update = await readState();
        if (takeLock(lock) || update?.id !== ownerId)
          throw new Error("The stand stopped before it became ready.");
        owner = update;
      }
      if (
        !offline &&
        (owner.offline === true ||
          (owner.phase === "ready" && !owner.connectors))
      )
        throw new Error(
          `The stand is running offline. Run npm run stand:stop, then npm run stand${byDistrict ? " -- --by-district" : ""}.`,
        );
      if (owner.phase !== "ready") throw new Error("Stand is " + owner.phase);
      if (!offline && owner.jupyter !== "docker")
        throw new Error(
          "The running stand uses host Jupyter. Run npm run stand:stop before starting the Docker stand.",
        );
      if (offline && owner.connectors)
        throw new Error(
          "The full stand is running. Stop it before switching to --offline.",
        );
      return printStatus(owner);
    }
    // A previous interrupted Compose command may leave managed containers behind.
    // Retry removal using the original daemon before reporting a completed stop.
    const expectedId = command === "stop" ? values["if-id"] : undefined;
    await docker.down(expectedId);
    // A previous shutdown can have removed its services on retry, leaving only
    // the local status and stop request from before Docker became available.
    const previous = await readState();
    if (previous && (!expectedId || expectedId === previous.id)) {
      if (/^[0-9a-f]{32}$/.test(previous.id))
        await rm(stopFile(previous.id), { force: true });
      await rm(stateFile, { force: true });
    }
    if (command === "stop")
      return console.log(
        expectedId ? "The requested stand has stopped." : "Stand is stopped.",
      );
    signal.throwIfAborted();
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
      if (state.origin) {
        state.phase = "stopping";
        await recordState();
      }
      await Promise.allSettled([api?.close(), vite?.close()]);
      for (const { child } of children) child.kill("SIGTERM");
      for (const { child, done } of children) {
        const force = setTimeout(() => child.kill("SIGKILL"), 6000);
        await done;
        clearTimeout(force);
      }
      await docker.down(state.id);
      await rm(stopFile(state.id), { force: true });
      await rm(stateFile, { force: true });
    }
  } finally {
    lock.close();
  }
}

// Keep the lock and the actual services in a separate process group. If the
// invoking terminal or release check disappears, IPC closes and the owner
// performs the same cleanup as an explicit stop before another start can win.
async function supervise() {
  const child = fork(fileURLToPath(import.meta.url), process.argv.slice(2), {
    detached: true,
    stdio: ["inherit", "inherit", "inherit", "ipc"],
    env: { ...process.env, MIRACLE_STAND_OWNER: "1" },
  });
  const stop = () => {
    if (child.connected) child.disconnect();
  };
  for (const name of ["SIGINT", "SIGTERM"]) process.once(name, stop);
  child.on("message", notifyCaller);
  if (process.send) {
    process.once("disconnect", stop);
    if (!process.connected) stop();
  }
  const code = await new Promise((ok, fail) => {
    child.once("error", fail);
    child.once("exit", (code) => ok(code ?? 1));
  });
  process.exitCode = code;
}
const isOwner = process.env.MIRACLE_STAND_OWNER === "1" && process.send;
if (isOwner) {
  process.once("disconnect", () => controller.abort());
  if (!process.connected) controller.abort();
}
const task = command === "start" && !isOwner ? supervise() : main();
task
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  })
  .finally(() => {
    if (process.connected) process.disconnect();
  });
