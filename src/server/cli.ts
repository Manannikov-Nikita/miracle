import { randomBytes, createHash } from "node:crypto";
import {
  mkdir,
  readFile,
  readdir,
  writeFile,
  rename,
  rm,
  open,
  chmod,
  realpath,
  stat,
} from "node:fs/promises";
import { join, resolve, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { createHttpTransport } from "./http-transport.js";
import { installRoot, resolveDataDir, resolvePort } from "./config.js";
import { runningInstances, verifiedStopTarget } from "./runtime-instances.js";

const controlTransport = createHttpTransport();

const packageRoot = fileURLToPath(new URL("../../../", import.meta.url));
const sourceRoot = fileURLToPath(new URL("../../", import.meta.url));
const version = JSON.parse(
  await readFile(
    join(
      import.meta.url.endsWith(".ts") ? sourceRoot : packageRoot,
      "package.json",
    ),
    "utf8",
  ),
).version as string;
interface State {
  token: string;
  port: number;
  pid: number;
  dataDir: string;
  version: string;
  projectRoot?: string;
  instanceId?: string;
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
type ControlState = "running" | "stopped" | "unknown";
async function control(
  state: Pick<State, "token" | "port">,
  action: "status" | "stop",
): Promise<ControlState> {
  try {
    const response = await controlTransport.request(
      `http://127.0.0.1:${state.port}/api/local/control`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${state.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ action }),
        signal: AbortSignal.timeout(1000),
        redirect: "error",
      },
    );
    return response.ok &&
      ((await response.json()) as { ok?: boolean }).ok === true
      ? "running"
      : "unknown";
  } catch (error) {
    return (error as { cause?: { code?: string } }).cause?.code ===
      "ECONNREFUSED"
      ? "stopped"
      : "unknown";
  }
}
async function storageStopped(dataDir: string) {
  try {
    // Status and installer checks must not create a missing/moved workspace.
    const file = await stat(join(dataDir, "miracle.sqlite")).catch((error) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (!file) return true;
    const { assertWorkspaceStopped } = await import("./maintenance.js");
    await assertWorkspaceStopped(dataDir);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT";
  }
}
async function canonicalPath(path: string): Promise<string> {
  const absolute = resolve(path);
  try {
    return await realpath(absolute);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return join(await canonicalPath(dirname(absolute)), basename(absolute));
  }
}
async function assertProjectStorage(
  root: string,
  projectRoot: string,
  dataDir: string,
  checkedRegistry = false,
) {
  const registry = join(root, "run");
  const names = await readdir(registry).catch((error) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    let candidate: State;
    try {
      candidate = JSON.parse(
        await readFile(join(registry, name), "utf8"),
      ) as State;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw new Error(
        "Invalid private runtime state; inspect the installation run directory.",
      );
    }
    // Older releases registered only storage identity and retain data-dir access.
    if (
      typeof candidate.projectRoot !== "string" ||
      (await canonicalPath(candidate.projectRoot)) !== projectRoot
    )
      continue;
    if (
      typeof candidate.dataDir !== "string" ||
      !Number.isInteger(candidate.port) ||
      candidate.port < 1 ||
      candidate.port > 65535 ||
      !/^[a-f0-9]{64}$/.test(candidate.token)
    )
      throw new Error(
        "Invalid private runtime state; inspect the installation run directory.",
      );
    const registeredData = await canonicalPath(candidate.dataDir);
    if (registeredData === dataDir) continue;
    // Machine-readable startup has already looked for authenticated live
    // instances. Never send a secret to a reused port that failed that probe.
    const health = checkedRegistry ? "stopped" : await control(candidate, "status");
    if (health === "stopped" && (await storageStopped(registeredData)))
      continue;
    if (health !== "running")
      throw new Error(
        `Cannot verify the existing project instance using data storage ${registeredData}. Retry with its --data-dir; no additional server was started.`,
      );
    throw new Error(
      `Project is already running with different data storage: ${registeredData}. Use that --data-dir for status or stop, and run miracle stop before changing storage.`,
    );
  }
}
function openBrowser(url: string) {
  if (process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP) {
    console.log("Open the URL above in your Windows browser.");
    return;
  }
  const command = process.platform === "darwin" ? "open" : "xdg-open";
  const child = spawn(command, [url], { detached: true, stdio: "ignore" });
  child.on("error", () => console.error("Open the URL above in your browser."));
  child.unref();
}
// Keep project names containing control characters on a single terminal line.
const displayPath = (path: string) =>
  path.replace(
    /\p{Cc}/gu,
    (ch) => `\\x${ch.charCodeAt(0).toString(16).padStart(2, "0")}`,
  );
function registryFile(root: string, dataDir: string) {
  return join(
    root,
    "run",
    createHash("sha256").update(dataDir).digest("hex") + ".json",
  );
}

async function stopInstance(
  state: Pick<State, "token" | "port" | "dataDir">,
  stateFile: string,
) {
  if ((await control(state, "stop")) !== "running")
    throw new Error(
      "Could not authenticate graceful stop. No process was killed.",
    );
  let uncertainAttempts = 0;
  for (let i = 0; i < 200; i++) {
    const current = await control(state, "status");
    if (current === "unknown") {
      uncertainAttempts++;
      if (uncertainAttempts >= 3)
        throw new Error(
          "Cannot verify graceful shutdown. Runtime state retained; no process was killed.",
        );
    } else uncertainAttempts = 0;
    if (current === "stopped" && (await storageStopped(state.dataDir))) {
      const registered = await readFile(stateFile, "utf8").catch(
        () => undefined,
      );
      if (registered && JSON.parse(registered).token === state.token)
        await rm(stateFile, { force: true });
      return console.log("Miracle stopped.");
    }
    await pause(100);
  }
  throw new Error(
    "Timed out waiting for graceful shutdown. No process was killed.",
  );
}

let startupLock: string | undefined;
async function acquireStartupLock(root: string, wait = false) {
  await mkdir(root, { recursive: true, mode: 0o700 });
  const lock = join(root, ".install-lock");
  const deadline = Date.now() + 15_000;
  for (;;) {
    try {
      await mkdir(lock, { mode: 0o700 });
      startupLock = lock;
      return;
    } catch (error) {
      if (wait && (error as NodeJS.ErrnoException).code === "EEXIST" && Date.now() < deadline) {
        await pause(100);
        continue;
      }
      throw new Error(
        "Installation or startup is already in progress. Retry after it finishes.",
      );
    }
  }
}

async function main() {
  const formula = process.env.MIRACLE_HOMEBREW_FORMULA;
  // Only the Homebrew wrapper owns this flag. Do not pass it on to projects.
  delete process.env.MIRACLE_HOMEBREW_FORMULA;
  const brewHelp = formula
    ? `Managed by Homebrew. Use brew outdated --formula ${formula} or brew upgrade --formula ${formula}.`
    : undefined;
  const args = process.argv.slice(2);
  const command =
    args[0]?.startsWith("-") &&
    !["--version", "-v", "--help", "-h"].includes(args[0])
      ? "open"
      : args.shift() || "open";
  if (["--version", "version", "-v"].includes(command))
    return console.log(version);
  if (["--help", "help", "-h"].includes(command))
    return console.log(
      `Miracle ${version}
Usage: miracle [command] [options]

Project
  open                Start or reopen the workspace in a browser (default)
  start [--json]      Start or reuse the workspace in the background
  serve               Run the workspace in the foreground
  status [--json]     Show its status and address
  stop [--id ID]      Stop this workspace or an instance from miracle list
  backup DIRECTORY    Back up a stopped workspace
  restore DIRECTORY   Restore a backup into fresh project storage

Installation
  list [--json]       Show running projects and URLs from any directory (alias: ls)
  ${brewHelp ?? `rollback            Return from a 0.26.0 or 0.26.1 beta to 0.25.3 without converting project files
  update              Install the latest stable release
    --check           Check availability without installing
    --beta            Include numbered beta releases
    --to VERSION      Choose X.Y.Z or X.Y.Z-beta.N (betas require --beta)`}
  --version           Print the installed version
  --help              Show this list

Project options
  --port N            Local port (default: choose a free port)
  --project-dir PATH  Project directory (default: current directory)
  --data-dir PATH     Storage directory (default: PROJECT/.miracle)`,
    );
  if (process.platform === "win32")
    throw new Error("On Windows, run Miracle inside a WSL2 Linux terminal.");
  if (["list", "ls", "ps", "instances"].includes(command)) {
    if (args.length > 1 || (args.length === 1 && args[0] !== "--json"))
      throw new Error("Usage: miracle list [--json]");
    const instances = await runningInstances(installRoot());
    if (args[0] === "--json") return console.log(JSON.stringify(instances));
    if (!instances.length)
      return console.log(
        "No running Miracle instances. Run miracle start in a project directory.",
      );
    for (const { id, url, projectRoot, dataDir } of instances) {
      const storage =
        dataDir === join(projectRoot, ".miracle")
          ? ""
          : `  (data: ${displayPath(dataDir)})`;
      console.log(
        `${id ?? "—"}  ${url}  ${displayPath(projectRoot)}${storage}`,
      );
    }
    return;
  }
  if (
    command === "stop" &&
    (args.includes("--id") || (args[0] && !args[0].startsWith("-")))
  ) {
    const id =
      args[0] === "--id" && args.length === 2
        ? args[1]
        : args.length === 1
          ? args[0]
          : "";
    if (!/^[a-f0-9]{8,32}$/.test(id))
      throw new Error("Usage: miracle stop --id ID");
    const root = installRoot();
    const matches = (await runningInstances(root)).filter((item) =>
      item.id?.startsWith(id),
    );
    if (matches.length !== 1)
      throw new Error("Unknown or ambiguous instance ID. Run miracle list.");
    const instance = matches[0];
    const file = registryFile(root, instance.dataDir);
    const target = await verifiedStopTarget(file, instance.id!);
    return stopInstance(target, file);
  }
  if (command === "update" || command === "rollback") {
    if (brewHelp) throw new Error(brewHelp);
    if (command === "rollback" && args.length)
      throw new Error("Usage: miracle rollback");
    const { updateInstallation } = await import("./update.js");
    return updateInstallation({
      installRoot: installRoot(),
      packageRoot: import.meta.url.endsWith(".ts") ? sourceRoot : packageRoot,
      currentVersion: version,
      rollback: command === "rollback",
      args,
    });
  }
  if (
    !["open", "start", "serve", "stop", "status", "backup", "restore"].includes(
      command,
    )
  )
    throw new Error(`Unknown command: ${command}. Run miracle --help.`);
  let portArgument: string | undefined,
    dataArgument: string | undefined,
    projectArgument: string | undefined,
    json = false;
  const positional: string[] = [];
  while (args.length) {
    const arg = args.shift()!;
    if (arg === "--port" || arg === "--data-dir" || arg === "--project-dir") {
      const value = args.shift();
      if (!value || value.startsWith("--"))
        throw new Error(`${arg} needs a value`);
      if (arg === "--port") portArgument = value;
      else if (arg === "--data-dir") dataArgument = value;
      else projectArgument = value;
    } else if (arg === "--json") json = true;
    else if (arg.startsWith("-")) throw new Error(`Unknown option: ${arg}`);
    else positional.push(arg);
  }
  if (positional.length !== (["backup", "restore"].includes(command) ? 1 : 0))
    throw new Error(`Invalid arguments for ${command}. Run miracle --help.`);
  const root = installRoot();
  const projectRoot = await realpath(resolve(projectArgument || process.cwd()));
  if (!(await stat(projectRoot)).isDirectory())
    throw new Error("Project path must be a directory");
  let dataDir = await canonicalPath(
    resolveDataDir(
      {
        ...process.env,
        ...(dataArgument ? { MIRACLE_DATA_DIR: dataArgument } : {}),
      },
      projectRoot,
    ),
  );
  const explicitPort = portArgument || process.env.PORT;
  const configuredPort = explicitPort ? resolvePort({ PORT: explicitPort }) : 0;
  const jsonStart = command === "start" && json;
  // Serialize discovery with startup. A second launch must observe the first
  // one's published registration, even when both were started simultaneously.
  if (jsonStart) await acquireStartupLock(root, true);
  const live = jsonStart
    ? (await runningInstances(root)).filter((item) => item.projectRoot === projectRoot)
    : [];
  if (live.length > 1)
    throw new Error("Multiple instances found for this project. Run miracle list.");
  const instance = live[0];
  if (instance) {
    if ((dataArgument || process.env.MIRACLE_DATA_DIR) && dataDir !== instance.dataDir)
      throw new Error(`Project is already running with different data storage: ${instance.dataDir}.`);
    if (explicitPort && instance.port !== configuredPort)
      throw new Error(`Miracle is already running on port ${instance.port}; stop it before changing port.`);
    dataDir = instance.dataDir;
    // A development server belongs to its watcher. It advertises the UI
    // address separately from the API port and has no CLI-owned PID.
    if (!instance.id)
      return console.log(JSON.stringify({ ...instance, status: "running", started: false, pid: null }));
  }
  await assertProjectStorage(root, projectRoot, dataDir, jsonStart);
  const stateFile = registryFile(root, dataDir);
  let state: State | undefined;
  try {
    const candidate = JSON.parse(await readFile(stateFile, "utf8")) as State;
    if (
      candidate.dataDir !== dataDir ||
      !Number.isInteger(candidate.port) ||
      candidate.port < 1 ||
      candidate.port > 65535 ||
      !/^[a-f0-9]{64}$/.test(candidate.token)
    )
      throw new Error("invalid");
    state = candidate;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      throw new Error(
        "Invalid private runtime state; inspect the installation run directory.",
      );
  }
  if (instance && (instance.id !== state?.instanceId || instance.port !== state?.port ||
      !Number.isSafeInteger(state.pid) || state.pid <= 0))
    throw new Error("The project instance changed during startup. Retry opening it.");
  let health: ControlState = jsonStart
    ? instance ? "running" : "stopped"
    : state ? await control(state, "status") : "stopped";
  if (health === "stopped" && !(await storageStopped(dataDir)))
    health = "unknown";
  const running = health === "running";
  if (
    ["open", "start", "serve"].includes(command) &&
    state?.projectRoot &&
    state.projectRoot !== projectRoot
  )
    throw new Error(
      `Storage is registered to another project: ${state.projectRoot}. Use that project or a separate data directory.`,
    );
  if (command === "status") {
    const result = {
      status: health === "unknown" ? "error" : health,
      projectRoot: state?.projectRoot || projectRoot,
      ...(running
        ? {
            id: state!.instanceId,
            port: state!.port,
            pid: state!.pid,
            dataDir,
            version: state!.version,
            url: `http://127.0.0.1:${state!.port}`,
          }
        : { dataDir }),
    };
    console.log(
      json
        ? JSON.stringify(result)
        : `${result.status}${running ? `: http://127.0.0.1:${state!.port}` : ""}`,
    );
    if (!json && health === "stopped")
      console.log(
        "Run miracle list to find running projects in other directories.",
      );
    if (health === "unknown") process.exitCode = 1;
    return;
  }
  if (health === "unknown")
    throw new Error(
      "Cannot verify whether Miracle is stopped. Runtime state retained; retry when the local service responds.",
    );
  if (command === "stop") {
    if (!running) {
      if (state) await rm(stateFile, { force: true });
      return console.log("Miracle is stopped.");
    }
    return stopInstance(state!, stateFile);
  }
  if (command === "backup" || command === "restore") {
    if (running) throw new Error("Stop Miracle before backup or restore.");
    const { backupWorkspace, restoreWorkspace } =
      await import("./maintenance.js");
    if (command === "backup")
      await backupWorkspace(dataDir, resolve(positional[0]!), projectRoot);
    else await restoreWorkspace(resolve(positional[0]!), dataDir);
    return console.log(
      `${command === "backup" ? "Backup" : "Restore"} complete.`,
    );
  }
  function reportStart(current: State, started: boolean) {
    const url = `http://127.0.0.1:${current.port}`;
    console.log(jsonStart ? JSON.stringify({
      status: "running", url, started, id: current.instanceId, pid: current.pid,
      port: current.port, version: current.version, projectRoot, dataDir,
    }) : url);
    if (command === "open") openBrowser(url);
  }
  if (running) {
    if (explicitPort && state!.port !== configuredPort)
      throw new Error(
        `Miracle is already running on port ${state!.port}; stop it before changing port.`,
      );
    reportStart(state!, false);
    if (command === "serve") throw new Error("Miracle is already running.");
    return;
  }
  if (!startupLock) {
    await acquireStartupLock(root);
    // A competing launch may have published its registry entry after our first scan.
    await assertProjectStorage(root, projectRoot, dataDir);
  }
  await mkdir(join(root, "run"), { recursive: true, mode: 0o700 });
  await chmod(join(root, "run"), 0o700);
  await mkdir(join(root, "logs"), { recursive: true, mode: 0o700 });
  const projectKey = createHash("sha256").update(projectRoot).digest("hex");
  const logPath = join(root, "logs", `${projectKey}.log`);
  const log = await open(logPath, "a", 0o600);
  await log.chmod(0o600);
  const token = randomBytes(32).toString("hex");
  const instanceId = randomBytes(16).toString("hex");
  const index = fileURLToPath(
    new URL(
      import.meta.url.endsWith(".ts") ? "./index.ts" : "./index.js",
      import.meta.url,
    ),
  );
  const child = spawn(
    process.execPath,
    [...(import.meta.url.endsWith(".ts") ? process.execArgv : []), index],
    {
      detached: command !== "serve",
      stdio:
        command === "serve"
          ? ["inherit", "inherit", "inherit", "ipc"]
          : ["ignore", log.fd, log.fd, "ipc"],
      cwd: projectRoot,
      env: {
        ...process.env,
        MIRACLE_DATA_DIR: dataDir,
        PORT: configuredPort ? String(configuredPort) : "",
        MIRACLE_RUNTIME_PORT: String(configuredPort),
        MIRACLE_PROJECT_ROOT: projectRoot,
        MIRACLE_INSTANCE_ID: instanceId,
        APP_ORIGIN: `http://127.0.0.1:${configuredPort}`,
        MIRACLE_CONTROL_TOKEN: token,
      },
    },
  );
  let announcedPort: number | undefined;
  child.on("message", (message: unknown) => {
    const ready = message as {
      type?: string;
      port?: number;
      instanceId?: string;
    };
    if (
      ready?.type === "miracle-ready" &&
      ready.instanceId === instanceId &&
      Number.isInteger(ready.port) &&
      ready.port! > 0 &&
      ready.port! <= 65535
    )
      announcedPort = ready.port;
  });
  await log.close();
  let childError: Error | undefined;
  child.on("error", (error) => {
    childError = error;
  });
  const candidate: State = {
    token,
    port: configuredPort,
    pid: child.pid!,
    dataDir,
    version,
    projectRoot,
    instanceId,
  };
  let ready = false;
  for (let i = 0; i < 150; i++) {
    if (childError || child.exitCode !== null) break;
    if (announcedPort) candidate.port = announcedPort;
    if (announcedPort && (await control(candidate, "status")) === "running") {
      ready = true;
      break;
    }
    await pause(100);
  }
  if (!ready) {
    if (child.connected) child.disconnect();
    child.unref();
    // This token identifies only the child we created. Never use a stored PID.
    const stopped =
      candidate.port && (await control(candidate, "stop")) === "running";
    // A child which never publishes readiness still belongs to this launch.
    // ChildProcess.kill is never used with a PID loaded from runtime state.
    if (!stopped && child.exitCode === null && !child.killed)
      child.kill("SIGTERM");
    const detail = (await readFile(logPath, "utf8"))
      .slice(-2000)
      .replaceAll(token, "[redacted]");
    throw new Error(
      `Miracle could not start on port ${configuredPort}. The port may be occupied or workspace already open. See ${logPath}.\n${detail}`,
    );
  }
  if (child.connected) child.disconnect();
  const temporary = `${stateFile}.${token}.tmp`;
  await writeFile(temporary, JSON.stringify(candidate) + "\n", { mode: 0o600 });
  await rename(temporary, stateFile);
  await rm(startupLock!, { recursive: true, force: true });
  startupLock = undefined;
  reportStart(candidate, true);
  if (command === "serve") {
    for (const signal of ["SIGINT", "SIGTERM"] as const)
      process.on(signal, () => {
        void control(candidate, "stop");
      });
    await new Promise<void>((resolveExit) =>
      child.once("exit", () => resolveExit()),
    );
    const current = JSON.parse(
      await readFile(stateFile, "utf8").catch(() => "{}"),
    ) as Partial<State>;
    if (current.token === token) await rm(stateFile, { force: true });
  } else {
    child.unref();
  }
}
main()
  .finally(async () => {
    try {
      await controlTransport.close();
    } finally {
      if (startupLock) await rm(startupLock, { recursive: true, force: true });
    }
  })
  .catch((error) => {
    console.error(
      error instanceof Error ? error.message : "Miracle command failed",
    );
    process.exitCode = 1;
  });
