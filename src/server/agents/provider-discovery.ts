import { realpath } from "node:fs/promises";
import { delimiter, isAbsolute, join, parse, resolve, sep } from "node:path";
import { quoteArg } from "../../shared/agent-command.js";
import type {
  AgentAuthStatus,
  AgentLauncher,
  AgentProvider,
  AgentProviderInfo,
} from "../../shared/agents.js";
import { agentInstallDirectories, executableFile } from "./executable.js";
import { launcherProvider } from "./launcher-candidate.js";
import { discoverLauncherHistory } from "./launcher-history.js";
import { createLauncherResolver, discoverLauncherSources } from "./launcher-sources.js";
import { AgentTransport } from "./transport.js";

const providers = ["codex", "claude"] as const;
const freshnessMs = 15_000;

type Candidate = {
  file: string;
  command: string;
  path: string;
};

// Discovery precedes project trust. Never resolve a relative PATH entry against
// the workspace or probe a script (including a symlink target) from the project.
async function locate(
  provider: AgentProvider,
  projectRoot: string,
): Promise<Candidate | undefined> {
  const root = await realpath(projectRoot);
  const external = (file: string) =>
    file !== root && !file.startsWith(root.endsWith(sep) ? root : root + sep);
  const dirs = [
    ...new Set((process.env.PATH ?? "/usr/bin:/bin").split(delimiter)),
  ];
  const cleanPath: string[] = [];
  let found: Candidate | undefined;
  let bare = true;
  for (const dir of new Set([...dirs, ...agentInstallDirectories()])) {
    const onPath = dirs.includes(dir);
    if (!onPath && found) break;
    if (!isAbsolute(dir) || /[\0\r\n]/.test(dir)) {
      bare = false;
      continue;
    }
    const canonical = await realpath(dir).catch(() => undefined);
    if (!canonical) continue;
    if (!external(canonical) || !external(resolve(dir))) {
      bare = false;
      continue;
    }
    if (onPath) cleanPath.push(dir);
    if (found) continue;
    const file = join(dir, provider);
    if (!(await executableFile(file))) continue;
    const target = await realpath(file).catch(() => undefined);
    if (!target || !external(target)) {
      bare = false;
      continue;
    }
    found = {
      file,
      command: bare && onPath ? provider : quoteArg(file),
      path: "",
    };
  }
  if (found) found.path = cleanPath.join(delimiter);
  return found;
}

// Only forward host locations needed to find the CLI's own login. No profile
// environment, shell initializers, model request, project hooks or MCP session.
async function probe(cli: Candidate, args: string[]) {
  const env: NodeJS.ProcessEnv = { PATH: cli.path, NO_COLOR: "1" };
  for (const key of [
    "HOME",
    "USER",
    "USERPROFILE",
    "TMPDIR",
    "SystemRoot",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "XDG_RUNTIME_DIR",
    "DBUS_SESSION_BUS_ADDRESS",
    "CODEX_HOME",
    "CLAUDE_CONFIG_DIR",
  ]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  const task = new AgentTransport(cli.file, args, parse(cli.file).root, env);
  task.child.stdin.end();
  const output = { stdout: "", stderr: "" };
  let stop!: () => void;
  const interrupted = new Promise<{ code: null }>((resolve) => {
    stop = () => {
      resolve({ code: null });
      void task.stop("SIGKILL").catch(() => {});
    };
  });
  const timer = setTimeout(stop, 4_000);
  for (const channel of ["stdout", "stderr"] as const) {
    task.child[channel].setEncoding("utf8");
    task.child[channel].on("data", (chunk: string) => {
      if (output[channel].length + chunk.length > 32_768) stop();
      else output[channel] += chunk;
    });
  }
  const { code } = await Promise.race([task.closed, interrupted]);
  clearTimeout(timer);
  return { code, ...output };
}

// Never forward raw output (it can include account identifiers or API key hints).
function parseVersion(provider: AgentProvider, output: string) {
  const pattern =
    provider === "codex"
      ? /^codex-cli (\d{1,4}\.\d{1,4}\.\d{1,4})\b/m
      : /^(\d{1,4}\.\d{1,4}\.\d{1,4}) \(Claude Code\)/m;
  return output.trim().match(pattern)?.[1];
}

async function auth(
  provider: AgentProvider,
  cli: Candidate,
  version: string,
): Promise<AgentAuthStatus> {
  if (provider === "codex") {
    const { code, stdout, stderr } = await probe(cli, ["login", "status"]);
    const output = stdout + "\n" + stderr;
    if (code === 0 && /^Logged in\b/im.test(output)) return "signed-in";
    if (code === 1 && /^Not logged in\b/im.test(output)) return "signed-out";
  } else {
    // Older Claude versions could interpret these words as a chat prompt.
    const [major, minor, patch] = version.split(".").map(Number);
    if (
      major < 2 ||
      (major === 2 && (minor < 1 || (minor === 1 && patch < 41)))
    )
      return "unknown";
    const { code, stdout } = await probe(cli, ["auth", "status"]);
    const state = JSON.parse(stdout);
    if (code === 0 && state?.loggedIn === true) return "signed-in";
    if (code === 1 && state?.loggedIn === false) return "signed-out";
  }
  return "unknown";
}

async function detect(
  provider: AgentProvider,
  root: string,
): Promise<AgentProviderInfo> {
  const info: AgentProviderInfo = {
    provider,
    command: provider,
    status: "unknown",
  };
  try {
    const cli = await locate(provider, root);
    if (!cli) return { ...info, status: "missing" };
    info.command = cli.command;
    const result = await probe(cli, ["--version"]);
    const version = result.code === 0 && parseVersion(provider, result.stdout);
    if (version) {
      info.version = version;
      info.status = await auth(provider, cli, version);
    }
  } catch {
    // A failed probe isn't proof of a missing login. Preserve manual setup.
  }
  return info;
}

export class AgentProviderDiscovery {
  private cached?: { at: number; list: AgentProviderInfo[] };
  private pending?: Promise<AgentProviderInfo[]>;

  constructor(private readonly root: string) {}

  // Custom launchers are suggestions only. Never pass them to detect() or probe().
  async launchers(): Promise<AgentLauncher[]> {
    const sources = await discoverLauncherSources(this.root);
    return sources.map((item) => ({
      ...item,
      provider: launcherProvider(item.command) ??
        (item.alias ? launcherProvider(item.alias) : undefined),
    }));
  }

  async history(): Promise<AgentLauncher[]> {
    const commands = await discoverLauncherHistory(this.root);
    const resolve = await createLauncherResolver(this.root);
    const found = new Set((await Promise.all(commands.map(resolve))).filter(
      (command): command is string => !!command,
    ));
    return Array.from(found, (command) => ({
      source: "history",
      command,
      provider: launcherProvider(command),
    }));
  }

  async list(refresh = false) {
    if (this.pending) return this.pending;
    if (!refresh && this.cached && Date.now() - this.cached.at < freshnessMs)
      return this.cached.list;
    this.pending = Promise.all(
      providers.map((provider) => detect(provider, this.root)),
    );
    try {
      const list = await this.pending;
      this.cached = { list, at: Date.now() };
      return list;
    } finally {
      this.pending = undefined;
    }
  }

  // Never run an auth subcommand on arbitrary trusted profile wrappers. Keep
  // their existing capability check and allow an indeterminate auth state.
  async profileAuth(provider: AgentProvider, command: string, version: string) {
    const parsed = parseVersion(provider, version);
    if (!parsed) return;
    try {
      const cli = await locate(provider, this.root);
      if (!cli || cli.command !== command) return;
      this.cached = undefined;
      return await auth(provider, cli, parsed);
    } catch {
      return "unknown" as const;
    }
  }
}
