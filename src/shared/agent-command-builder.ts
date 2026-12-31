import { quoteArg } from "./agent-command.js";
import type { AgentModelSettings, AgentProvider } from "./agents.js";

export interface ParsedAgentCommand {
  executable: string;
  args: string[];
  env: Record<string, string>;
}

// The editor keeps ~ in display paths. Only the server expands it on launch.
type ExpandPath = (path: string) => string;
const keepPath: ExpandPath = (path) => path;
const basename = (path: string) =>
  path.replace(/\/+$/, "").split("/").at(-1) ?? "";

/** Locate the provider argv without interpreting the command through a shell. */
export function agentLaunchPrefix(
  parsed: ParsedAgentCommand,
  expandHomePath: ExpandPath = keepPath,
) {
  let i = 0;
  const prefix: string[] = [];
  const launcherEnv = new Map<string, string | undefined>();
  const unsupported = (program: string): never => {
    throw new Error(
      `Unsupported or incomplete ${program} launcher; use an executable wrapper script that forwards CLI arguments`,
    );
  };
  const takeValue = (program: string) => {
    const value = parsed.args[i++];
    if (!value || value.startsWith("-")) unsupported(program);
    prefix.push(value!);
    return value!;
  };
  let program = basename(parsed.executable).replace(/\.(?:exe|cmd)$/i, "");
  // env can wrap a runtime or package runner; each iteration consumes its program.
  while (program === "env") {
    let options = true;
    while (i < parsed.args.length) {
      const arg = parsed.args[i]!;
      if (options && arg === "--") {
        prefix.push(arg);
        i++;
        options = false;
        continue;
      }
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(arg)) {
        const equal = arg.indexOf("=");
        const name = arg.slice(0, equal);
        if (name.startsWith("MIRACLE_")) unsupported(program);
        launcherEnv.set(name, arg.slice(equal + 1));
        prefix.push(arg);
        i++;
        options = false;
      } else if (
        options &&
        (arg === "-u" || arg === "--unset" || arg.startsWith("--unset="))
      ) {
        prefix.push(arg);
        i++;
        const name = arg.includes("=")
          ? arg.slice(arg.indexOf("=") + 1)
          : takeValue(program);
        if (!name || name.startsWith("MIRACLE_")) unsupported(program);
        launcherEnv.set(name, undefined);
      } else if (arg.startsWith("-")) unsupported(program);
      else break;
    }
    const executable = expandHomePath(takeValue(program));
    prefix[prefix.length - 1] = executable;
    program = basename(executable).replace(/\.(?:exe|cmd)$/i, "");
  }
  if (program === "node" || program === "nodejs" || program === "npx") {
    const flags =
      program === "npx"
        ? ["-y", "--yes", "-n", "--no", "--no-install"]
        : [
            "--no-warnings",
            "--no-deprecation",
            "--enable-source-maps",
            "--trace-warnings",
          ];
    const valued =
      program === "npx"
        ? ["-p", "--package"]
        : [
            "-r",
            "--require",
            "--import",
            "--loader",
            "--experimental-loader",
            "-C",
            "--conditions",
          ];
    while (i < parsed.args.length && parsed.args[i]!.startsWith("-")) {
      const arg = parsed.args[i++]!;
      prefix.push(arg);
      if (arg === "--") break;
      const equal = arg.indexOf("=");
      const flag = equal >= 0 ? arg.slice(0, equal) : arg;
      if (valued.includes(flag)) {
        if (equal < 0) takeValue(program);
        else if (!arg.slice(equal + 1)) unsupported(program);
      } else if (!flags.includes(arg)) unsupported(program);
    }
    const entrypoint = expandHomePath(takeValue(program));
    prefix[prefix.length - 1] = entrypoint;
  }
  // Preserve the existing executable-wrapper convention: positional prefix,
  // then provider flags. Wrapper-specific flags belong inside the wrapper script.
  while (i < parsed.args.length && !parsed.args[i]!.startsWith("-")) {
    const value = parsed.args[i++]!;
    if (
      [
        "exec",
        "e",
        "resume",
        "app-server",
        "login",
        "logout",
        "mcp",
        "review",
      ].includes(value)
    )
      throw new Error(
        "Miracle manages the provider subcommand; configure the base CLI command",
      );
    prefix.push(value);
  }
  return { prefixArgs: prefix, launcherEnv };
}

export function assembleAgentCommand(
  provider: AgentProvider,
  parsed: ParsedAgentCommand,
  modelSettings?: AgentModelSettings,
  expandHomePath: ExpandPath = keepPath,
) {
  if (provider === "claude") {
    for (const value of [
      modelSettings?.model,
      modelSettings?.reasoningEffort,
    ]) {
      if (
        value !== undefined &&
        (!value.trim() ||
          value.length > 512 ||
          /^[\s-]/.test(value) ||
          /[\x00-\x1f\x7f]/.test(value))
      )
        throw new Error("Invalid Claude model or effort override");
    }
  }
  const { prefixArgs, launcherEnv } = agentLaunchPrefix(parsed, expandHomePath);
  const args: string[] = [...prefixArgs];
  let i = prefixArgs.length;
  if (provider === "codex") args.push("app-server");
  const managed =
    provider === "codex"
      ? [
          "-C",
          "--cd",
          "--listen",
          "--stdio",
          "--remote",
          "--remote-auth-token-env",
          "-i",
          "--image",
        ]
      : [
          "-p",
          "--print",
          "--output-format",
          "--input-format",
          "--include-partial-messages",
          "--resume",
          "-r",
          "--continue",
          "-c",
          "--session-id",
          "--permission-prompt-tool",
          "--permission-prompts",
          "--tools",
          "--allowedTools",
          "--allowed-tools",
          "--",
          "--mcp-config",
          "--strict-mcp-config",
          "--bare",
          "--bg",
          "--cloud",
        ];
  const mappings: Record<string, string> = {
    "-m": "model",
    "--model": "model",
    "-a": "approval_policy",
    "--ask-for-approval": "approval_policy",
    "-s": "sandbox_mode",
    "--sandbox": "sandbox_mode",
    "--local-provider": "model_provider",
  };
  while (i < parsed.args.length) {
    const arg = parsed.args[i++]!;
    const equal = arg.indexOf("=");
    const flag = equal >= 0 ? arg.slice(0, equal) : arg;
    if (
      provider === "claude" &&
      (flag.startsWith("-w") ||
        ["--setting-sources", "--worktree", "--add-dir", "--cwd"].includes(flag))
    )
      throw new Error(
        `Уберите ${flag.startsWith("-w") ? "-w" : flag} из команды Claude Code. Miracle задаёт папку проекта и источники настроек после проверки доверия.`,
      );
    // Old profiles may contain a CLI mode. Replace it with the chat's mode
    // at launch, without rewriting the trusted command or its preview.
    if (provider === "claude" && [
      "--dangerously-skip-permissions",
      "--allow-dangerously-skip-permissions",
      "--enable-auto-mode",
    ].includes(flag)) continue;
    if (
      provider === "claude" &&
      (flag === "--permission-mode" ||
        (flag === "--model" && modelSettings?.model !== undefined) ||
        (flag === "--effort" && modelSettings?.reasoningEffort !== undefined))
    ) {
      const previous = equal >= 0 ? arg.slice(equal + 1) : parsed.args[i++];
      if (!previous || previous.startsWith("-"))
        throw new Error(`${flag} needs a value`);
      continue;
    }
    if (managed.includes(flag) || (provider === "codex" && /^-C./.test(arg)))
      throw new Error(
        `${flag} is managed by Miracle; remove it from the profile command`,
      );
    if (provider === "codex" && mappings[flag]) {
      const value = equal >= 0 ? arg.slice(equal + 1) : parsed.args[i++];
      if (!value || value.startsWith("-"))
        throw new Error(`${flag} needs a value`);
      args.push("-c", mappings[flag] + "=" + JSON.stringify(value));
    } else if (
      provider === "codex" &&
      arg === "--dangerously-bypass-approvals-and-sandbox"
    )
      args.push(
        "-c",
        'approval_policy="never"',
        "-c",
        'sandbox_mode="danger-full-access"',
      );
    else if (provider === "codex" && arg === "--search")
      args.push("-c", 'web_search="live"');
    else if (provider === "codex" && arg === "--oss")
      throw new Error(
        "Use --local-provider with an explicit provider instead of --oss in Miracle",
      );
    else if (
      provider === "codex" &&
      [
        "-p",
        "--profile",
        "--add-dir",
        "--no-alt-screen",
        "--dangerously-bypass-hook-trust",
      ].includes(flag)
    )
      throw new Error(
        `${flag} is not supported by the app-server transport; use equivalent -c configuration or a wrapper`,
      );
    else {
      if (provider === "codex" && (flag === "-c" || flag === "--config")) {
        const config = equal >= 0 ? arg.slice(equal + 1) : parsed.args[i++];
        if (!config || !config.includes("="))
          throw new Error(`${flag} needs key=value`);
        if (
          /^(?:cwd(?:\.|$)|mcp_servers(?:$|\.miracle(?:\.|$)))/.test(
            config.slice(0, config.indexOf("=")).trim(),
          )
        )
          throw new Error("Miracle manages cwd and mcp_servers.miracle");
        args.push("-c", config);
      } else args.push(arg);
    }
  }
  if (provider === "claude" && modelSettings?.model !== undefined)
    args.push("--model", modelSettings.model);
  if (provider === "claude" && modelSettings?.reasoningEffort !== undefined)
    args.push("--effort", modelSettings.reasoningEffort);
  if (provider === "claude")
    args.push(
      "-p",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--verbose",
      "--include-partial-messages",
      "--permission-prompt-tool",
      "mcp__miracle__permission_prompt",
    );
  const sensitive =
    /TOKEN|SECRET|PASS(?:WORD|WD)?|(?:^|[-_.])KEY$|API.?KEY|ACCESS.?KEY|CREDENTIAL|AUTH|HEADER|SETTINGS|COOKIE|^--?ENV$/i;
  const render = (args: string[]) =>
    [
      ...Object.keys(parsed.env).map((key) => key + "=<redacted>"),
      quoteArg(parsed.executable),
      ...args.map((arg, index) => {
        const previous = args[index - 1];
        if (
          previous?.startsWith("-") &&
          !previous.includes("=") &&
          sensitive.test(previous)
        )
          return "<redacted>";
        // The raw profile can use --config=key=value or -c=key=value;
        // the converted Codex argv uses a separate -c and key=value.
        const config = arg.replace(/^(?:--config|-c)=/, "");
        const configKey = config.slice(0, config.indexOf("=")).trim();
        if (
          config.includes("=") &&
          (/^["']?mcp_servers(?:["']?\.|["']?$)/i.test(configKey) ||
            sensitive.test(configKey) ||
            (config.includes("{") &&
              (previous === "-c" || previous === "--config" || config !== arg)))
        )
          return quoteArg(
            arg.slice(0, arg.length - config.length) +
              configKey +
              "=<redacted>",
          );
        const assignment = arg.indexOf("=");
        if (
          assignment >= 0 &&
          index < prefixArgs.length &&
          launcherEnv.has(arg.slice(0, assignment))
        )
          return quoteArg(arg.slice(0, assignment) + "=<redacted>");
        if (arg.includes("://") && /[@?]/.test(arg)) return "<redacted>";
        return quoteArg(arg);
      }),
    ].join(" ");
  return {
    ...parsed,
    prefixArgs,
    launcherEnv,
    args,
    preview: render(args),
    profilePreview: render(parsed.args),
  };
}
