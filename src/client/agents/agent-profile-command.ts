import { parseCommandWords, quoteArg } from "../../shared/agent-command";
import {
  agentLaunchPrefix,
  assembleAgentCommand,
} from "../../shared/agent-command-builder";
import { claudeChatArgs, codexChatArgs } from "../../shared/agent-launch";
import type { AgentMcpSettings, AgentProvider } from "../../shared/agents";

export interface CommandDraft {
  launcher: string;
  args: string;
  variables: { name: string; value: string }[];
  original?: string;
}

export function splitProfileCommand(command: string): CommandDraft {
  try {
    const { executable, args, argWords, env } = parseCommandWords(command);
    const { prefixArgs } = agentLaunchPrefix({
      executable: executable.value,
      args,
      env,
    });
    const flags = argWords[prefixArgs.length]?.start ?? command.length;
    return {
      launcher: command.slice(
        executable.start,
        argWords[prefixArgs.length - 1]?.end ?? executable.end,
      ),
      args: command.slice(flags),
      variables: Object.entries(env).map(([name, value]) => ({ name, value })),
      // An untouched profile must round-trip exactly, including its trust record.
      original: command,
    };
  } catch {
    // Keep an incomplete command editable, and never run it for a preview.
    return { launcher: command, args: "", variables: [] };
  }
}

export function joinProfileCommand(draft: CommandDraft) {
  return (
    draft.original ??
    [
      ...draft.variables.map(({ name, value }) => name + "=" + quoteArg(value)),
      draft.launcher,
      draft.args,
    ]
      .filter(Boolean)
      .join(" ")
  );
}

export function commandDraftError(draft: CommandDraft) {
  const names = new Set<string>();
  for (const { name } of draft.variables) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
      return "В имени переменной допустимы латинские буквы, цифры и _. Начните с буквы или _.";
    if (names.has(name)) return "Имена переменных должны быть уникальными.";
    names.add(name);
  }
  const command = joinProfileCommand(draft);
  if (command.length > 16384)
    return "Сократите команду вместе с аргументами и переменными до 16 384 символов.";
  if (!draft.launcher.trim()) return;
  try {
    parseCommandWords(command.trim());
  } catch {
    return "Проверьте кавычки и введите одну команду без переносов строк и операторов оболочки.";
  }
}

/** A pasted invocation supplies its own flags. Replacing just the launcher
 * must keep arguments and variables already entered in the other fields. */
export function replaceLauncher(
  draft: CommandDraft,
  launcher: string,
): CommandDraft {
  const pasted = splitProfileCommand(launcher);
  if (!pasted.original || (!pasted.args && !pasted.variables.length))
    return { ...draft, launcher, original: undefined };
  return {
    launcher: pasted.launcher,
    args: pasted.args || draft.args,
    variables: pasted.variables.length ? pasted.variables : draft.variables,
  };
}

export function profileLaunchPreview(
  provider: AgentProvider,
  command: string,
  allowClaudeHooks?: boolean,
  mcp?: AgentMcpSettings,
) {
  try {
    const { executable, args, env } = parseCommandWords(command);
    const built = assembleAgentCommand(provider, {
      executable: executable.value,
      args,
      env,
    });
    const extra =
      provider === "claude"
        ? [
            ...claudeChatArgs(
              allowClaudeHooks,
              false,
              false,
              mcp?.exclusive ? [] : mcp?.disabled,
            ),
            ...(mcp?.exclusive ? ["--strict-mcp-config"] : []),
            "--mcp-config",
            "<MCP>",
          ]
        : [
            ...(mcp?.servers.some((s) => s.enabled) || mcp?.disabled.length
              ? ["<MCP>"]
              : []),
            ...codexChatArgs("<URL>"),
          ];
    return {
      profile: built.profilePreview,
      invocation: [built.preview, ...extra.map(quoteArg)].join(" "),
    };
  } catch {
    // Raw arguments and parser errors can contain credentials.
    return undefined;
  }
}
