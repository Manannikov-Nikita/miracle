import type {
  AgentMcpSettings,
  AgentProvider,
  ClaudeProjectTrust,
} from "../../shared/agents.js";
import {
  buildAgentCommand,
  childAgentEnvironment,
  effectiveAgentEnvironment,
  parseAgentCommand,
} from "./command.js";
import { discoverMcpSources } from "./mcp-sources.js";
import { normalizeMcpSettings } from "./mcp-settings.js";

const invalid = (message: string) =>
  Object.assign(new Error(message), {
    statusCode: 400,
    code: "AGENT_MCP_CONFIGURATION",
  });

// Never write CLI configuration or embed credentials in a command line.
// Re-resolve the inventory on launch: a bare Codex override for a missing
// server creates an invalid, transport-less entry. Reusing an existing name
// for another host could also inherit that server's authorization headers.
export async function resolveProfileMcp(
  provider: AgentProvider,
  command: string,
  cwd: string,
  value?: AgentMcpSettings,
  signal?: AbortSignal,
  assertClaudeProjectTrusted?: () => ClaudeProjectTrust | void,
) {
  const settings = normalizeMcpSettings(provider, value);
  if (!settings) return;
  const built = buildAgentCommand(provider, command);
  const env = effectiveAgentEnvironment(
    built,
    childAgentEnvironment(process.env, built.env),
  );
  const launched = settings.servers.filter((s) => s.enabled);
  for (const s of launched) {
    const vars =
      s.type === "stdio" ? (s.env ?? []) : s.tokenEnv ? [s.tokenEnv] : [];
    for (const key of vars) {
      if (!Object.hasOwn(env, key) || !env[key])
        throw invalid(
          "Для MCP «" +
            s.name +
            "» не задана переменная " +
            key +
            ". Задайте её в окружении CLI или отключите подключение.",
        );
    }
  }
  if (provider === "claude" && settings.exclusive) return settings;
  if (
    provider === "claude" &&
    settings.disabled.length &&
    built.args.some((a) => a === "--settings" || a.startsWith("--settings="))
  )
    throw invalid(
      "Чтобы отключить отдельные MCP-серверы Claude, уберите --settings из команды или выберите только серверы профиля.",
    );
  if (!launched.length && !(provider === "codex" && settings.disabled.length))
    return settings;
  const review =
    provider === "claude" ? assertClaudeProjectTrusted?.() : undefined;
  const sources =
    review?.trusted && review.links?.length
      ? await discoverMcpSources(provider, command, cwd, signal, review.links)
      : await discoverMcpSources(provider, command, cwd, signal);
  const names = new Set(sources.map((s) => s.name));
  for (const server of launched) {
    if (names.has(server.name))
      throw invalid(
        "Сервер «" +
          server.name +
          "» уже есть в CLI. Выберите другое имя подключения в профиле.",
      );
  }
  return provider === "codex"
    ? {
        ...settings,
        disabled: settings.disabled.filter((name) => names.has(name)),
      }
    : settings;
}

export function profileMcpSecrets(
  settings: AgentMcpSettings | undefined,
  env: NodeJS.ProcessEnv,
) {
  const secrets: string[] = [];
  for (const server of settings?.servers ?? []) {
    if (!server.enabled) continue;
    if (server.type === "http" && server.tokenEnv && env[server.tokenEnv])
      secrets.push(env[server.tokenEnv]!);
    if (server.type === "stdio")
      for (const key of server.env ?? []) {
        const value = env[key];
        if (
          value &&
          (/TOKEN|KEY|PASS|SECRET|AUTH|CREDENTIAL/i.test(key) ||
            value.length >= 12)
        )
          secrets.push(value);
      }
  }
  return [...new Set(secrets)].sort((a, b) => b.length - a.length);
}

export function codexMcpOverrides(
  settings?: AgentMcpSettings,
  scopedWorker = false,
) {
  const args: string[] = [];
  function set(name: string, key: string, value: unknown) {
    args.push(
      "-c",
      "mcp_servers." + name + "." + key + "=" + JSON.stringify(value),
    );
  }
  for (const name of settings?.disabled ?? []) set(name, "enabled", false);
  if (!scopedWorker)
    for (const server of settings?.servers ?? []) {
      if (!server.enabled) continue;
      const { name } = server;
      if (server.type === "http") {
        set(name, "url", server.url);
        if (server.tokenEnv) set(name, "bearer_token_env_var", server.tokenEnv);
      } else {
        const parsed = parseAgentCommand(server.command);
        set(name, "command", parsed.executable);
        set(name, "args", parsed.args);
        if (server.env?.length) set(name, "env_vars", server.env);
      }
      set(name, "enabled", true);
    }
  return args;
}

export function claudeMcpOverrides(
  url: string,
  settings?: AgentMcpSettings,
  scopedWorker = false,
  bridge?: { command: string; args: string[] },
) {
  const exclusive = scopedWorker || settings?.exclusive;
  const mcpServers: Record<string, unknown> = {
    miracle: bridge ? { type: "stdio", command: bridge.command, args: bridge.args } : {
      type: "http",
      url,
      headers: { Authorization: "Bearer ${MIRACLE_AGENT_MCP_TOKEN}" },
    },
  };
  if (!scopedWorker)
    for (const server of settings?.servers ?? []) {
      if (!server.enabled) continue;
      if (server.type === "http") {
        mcpServers[server.name] = {
          type: "http",
          url: server.url,
          ...(server.tokenEnv && {
            headers: { Authorization: "Bearer ${" + server.tokenEnv + "}" },
          }),
        };
      } else {
        const parsed = parseAgentCommand(server.command);
        mcpServers[server.name] = {
          type: "stdio",
          command: parsed.executable,
          args: parsed.args,
          env: {
            ...Object.fromEntries(
              (server.env ?? []).map((name) => [name, "${" + name + "}"]),
            ),
            MIRACLE_AGENT_MCP_TOKEN: "",
          },
        };
      }
    }
  return [
    ...(exclusive ? ["--strict-mcp-config"] : []),
    "--mcp-config",
    JSON.stringify({ mcpServers }),
  ];
}
