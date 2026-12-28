import { homedir } from "node:os";
import { join } from "node:path";
import { parseCommandWords } from "../../shared/agent-command.js";
import {
  assembleAgentCommand,
  type ParsedAgentCommand,
} from "../../shared/agent-command-builder.js";
export type { ParsedAgentCommand } from "../../shared/agent-command-builder.js";
import type { AgentModelSettings } from "../../shared/agents.js";

export type AgentProvider = "codex" | "claude";
export function parseAgentCommand(command: string): ParsedAgentCommand {
  const { executable, args, env } = parseCommandWords(command);
  return { executable: expandHomePath(executable.value), args, env };
}

const expandHomePath = (value: string) =>
  value.startsWith("~/") ? join(homedir(), value.slice(2)) : value;

export function childAgentEnvironment(
  base: NodeJS.ProcessEnv,
  overrides: NodeJS.ProcessEnv = {},
): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries({ ...base, ...overrides }).filter(
      ([key, value]) =>
        value !== undefined &&
        !/^(MIRACLE_|CLAUDE_CODE_RESUME_INTERRUPTED_TURN$)/.test(key),
    ),
  );
}

/** Reflect env(1) assignments and unsets after spawn, without changing its input. */
export function effectiveAgentEnvironment(
  built: ReturnType<typeof buildAgentCommand>,
  env: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const effective = new Map(Object.entries(env));
  for (const [name, value] of built.launcherEnv) {
    if (value === undefined) effective.delete(name);
    else effective.set(name, value);
  }
  return Object.fromEntries(effective);
}

export function buildAgentCommand(
  provider: AgentProvider,
  command: string,
  modelSettings?: AgentModelSettings,
) {
  return assembleAgentCommand(
    provider,
    parseAgentCommand(command),
    modelSettings,
    expandHomePath,
  );
}
