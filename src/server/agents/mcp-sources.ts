import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import type {
  AgentMcpSource,
  AgentProvider,
  ClaudeProjectTrust,
} from "../../shared/agents.js";
import {
  buildAgentCommand,
  childAgentEnvironment,
  effectiveAgentEnvironment,
} from "./command.js";
import { agentError, AgentTransport } from "./transport.js";
import { AgentLaunchError } from "./executable.js";

const maxBytes = 2 * 1024 * 1024;
const maxSources = 1024;
type Command = ReturnType<typeof buildAgentCommand>;
type Fields = Record<string, unknown>;
const fields = (value: unknown): Fields =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Fields)
    : {};
const validName = (name: unknown): name is string =>
  typeof name === "string" &&
  /^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,63}$/.test(name) &&
  !/^(?:miracle|__proto__|constructor|prototype)$/i.test(name);

function transport(value: unknown): AgentMcpSource["type"] {
  switch (value) {
    case "http":
    case "streamable-http":
    case "streamable_http":
      return "http";
    case "stdio":
    case "sse":
      return value;
    default:
      return "other";
  }
}

async function codexSources(
  built: Command,
  cwd: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
) {
  // Retain the launcher's arguments and normalized config overrides. Never
  // pass unrelated app-server flags or start a model to read the inventory.
  const args = [...built.prefixArgs, "mcp", "list", "--json"];
  for (let i = built.prefixArgs.length + 1; i < built.args.length; i++) {
    if (built.args[i] === "-c") args.push("-c", built.args[++i]!);
  }
  const cli = new AgentTransport(built.executable, args, cwd, env);
  let stop!: () => void;
  const interrupted = new Promise<never>((_, reject) => {
    stop = () => reject(new Error());
  });
  signal.addEventListener("abort", stop, { once: true });
  let bytes = 0;
  const chunks: Buffer[] = [];
  cli.child.stdin.end();
  cli.child.stderr.resume();
  cli.child.stdout.on("data", (chunk: Buffer) => {
    bytes += chunk.length;
    if (bytes > maxBytes) stop();
    else chunks.push(chunk);
  });
  try {
    const result = await Promise.race([cli.closed, interrupted]);
    if (result.error instanceof AgentLaunchError) throw result.error;
    if (result.code !== 0 || result.error) throw new Error();
    const rows: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!Array.isArray(rows)) throw new Error();
    const sources = new Map<string, AgentMcpSource>();
    for (const row of rows) {
      const { name, enabled, transport: config } = fields(row);
      if (!validName(name)) continue;
      sources.set(name, {
        name,
        enabled: enabled === true,
        type: transport(fields(config).type),
      });
      if (sources.size > maxSources) throw new Error();
    }
    return sources;
  } finally {
    signal.removeEventListener("abort", stop);
    await cli.stop().catch(() => {});
  }
}

// Resolve the known path on disk, never open a destination supplied by a caller.
async function reviewedLink(path: string, target: string) {
  if (!(await lstat(path)).isSymbolicLink()) throw new Error();
  const resolved = await realpath(path);
  if (resolved !== target) throw new Error();
  return resolved;
}

// Only project settings can use approved links. The account files, user
// configuration and .mcp.json always require regular files and directories.
async function settings(
  base: string,
  file: string,
  signal: AbortSignal,
  links?: ClaudeProjectTrust["links"],
): Promise<Fields> {
  signal.throwIfAborted();
  if (!isAbsolute(base)) throw new Error();
  const directoryLink = links?.find((link) => link.path === ".claude");
  const fileLink = links?.find((link) => link.path === ".claude/" + file);
  if (directoryLink) base = await reviewedLink(base, directoryLink.target);
  try {
    if (!(await lstat(base)).isDirectory()) throw new Error();
    const directory = await realpath(base);
    if (links && directory !== base) throw new Error();
    const candidate = join(directory, file);
    const path = fileLink
      ? await reviewedLink(candidate, fileLink.target)
      : candidate;
    const before = await lstat(path);
    if (!before.isFile() || before.nlink !== 1 || before.size > maxBytes)
      throw new Error();
    const handle = await open(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const stat = await handle.stat();
      if (
        stat.dev !== before.dev ||
        stat.ino !== before.ino ||
        !stat.isFile() ||
        stat.nlink !== 1 ||
        stat.size !== before.size
      )
        throw new Error();
      const bytes = Buffer.alloc(stat.size + 1);
      let offset = 0;
      while (offset < bytes.length) {
        signal.throwIfAborted();
        const { bytesRead } = await handle.read(
          bytes,
          offset,
          bytes.length - offset,
        );
        if (!bytesRead) break;
        offset += bytesRead;
      }
      if (offset !== stat.size) throw new Error();
      return fields(JSON.parse(bytes.toString("utf8", 0, offset)));
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (!fileLink && (error as NodeJS.ErrnoException).code === "ENOENT")
      return {};
    throw error;
  }
}

const array = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : [];

async function claudeSources(
  built: Command,
  cwd: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  links: ClaudeProjectTrust["links"] = [],
) {
  // "claude mcp list" health-checks external endpoints, including local
  // executables. This view describes local declarations, not connectivity.
  const { HOME, CLAUDE_CONFIG_DIR } = effectiveAgentEnvironment(built, env);
  const home = HOME || homedir();
  const config = CLAUDE_CONFIG_DIR || join(home, ".claude");
  const account = CLAUDE_CONFIG_DIR || home;
  const rootLink = links.find((link) => link.path === ".");
  const root = rootLink
    ? await reviewedLink(cwd, rootLink.target)
    : await realpath(cwd);
  if (!rootLink && (await lstat(cwd)).isSymbolicLink()) throw new Error();
  const [global, user, project, shared, local] = await Promise.all([
    settings(account, ".claude.json", signal),
    settings(config, "settings.json", signal),
    settings(root, ".mcp.json", signal),
    settings(join(root, ".claude"), "settings.json", signal, links),
    settings(join(root, ".claude"), "settings.local.json", signal, links),
  ]);
  const projects = fields(global.projects);
  const current = fields(projects[root] ?? projects[resolve(cwd)]);
  const sources = new Map<string, AgentMcpSource>();
  const policies = [user, current, shared, local];
  const blocked = new Set(
    policies.flatMap((p) => [
      ...array(p.disabledMcpServers),
      ...array(p.deniedMcpServers).map((d) => fields(d).serverName),
    ]),
  );
  const declined = new Set(
    policies.flatMap((p) => array(p.disabledMcpjsonServers)),
  );
  const approved = new Set(
    [user, current].flatMap((p) => array(p.enabledMcpjsonServers)),
  );
  const allowProject = [user, current].some(
    (p) => p.enableAllProjectMcpServers === true,
  );
  // Local overrides project, which overrides user. Never count a project
  // declaration as its own approval, or change Claude's approval settings.
  for (const scope of [global, project, current]) {
    for (const [name, value] of Object.entries(fields(scope.mcpServers))) {
      if (!validName(name)) continue;
      const server = fields(value);
      const type = transport(
        server.type ??
          (typeof server.command === "string" ? "stdio" : undefined),
      );
      sources.set(name, {
        name,
        type,
        enabled:
          !blocked.has(name) &&
          (scope !== project ||
            (!declined.has(name) && (allowProject || approved.has(name)))) &&
          server.enabled !== false &&
          server.disabled !== true &&
          type !== "other",
      });
      if (sources.size > maxSources) throw new Error();
    }
  }
  return sources;
}

/** Only call after verifying trust for the saved profile and its command. */
export async function discoverMcpSources(
  provider: AgentProvider,
  command: string,
  cwd: string,
  signal?: AbortSignal,
  links?: ClaudeProjectTrust["links"],
): Promise<AgentMcpSource[]> {
  const timeout = AbortSignal.timeout(8000);
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    deadline.throwIfAborted();
    const built = buildAgentCommand(provider, command);
    const env = childAgentEnvironment(process.env, built.env);
    const sources =
      provider === "codex"
        ? await codexSources(built, cwd, env, deadline)
        : await claudeSources(built, cwd, env, deadline, links);
    deadline.throwIfAborted();
    return [...sources.values()].sort((a, b) => a.name.localeCompare(b.name));
  } catch (error) {
    // CLI diagnostics, JSON errors and even executable paths can contain secrets.
    if (signal?.aborted) throw agentError("Запрос отменён", "AGENT_CANCELLED");
    throw Object.assign(
      agentError(
        error instanceof AgentLaunchError
          ? error.message
          : timeout.aborted
            ? "Не удалось получить список MCP за 8 секунд."
            : "Не удалось получить список MCP. Проверьте команду и настройки профиля.",
        "AGENT_MCP_SOURCES_UNAVAILABLE",
      ),
      { statusCode: 400 },
    );
  }
}
