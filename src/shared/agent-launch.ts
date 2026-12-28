/** The server verifies project trust before starting Claude with these sources. */
export function claudeSettingsArgs(
  allowClaudeHooks?: boolean,
  disabledServers: string[] = [],
): string[] {
  const settings = {
    ...(allowClaudeHooks === false && { disableAllHooks: true }),
    ...(disabledServers.length && {
      deniedMcpServers: disabledServers.map((serverName) => ({ serverName })),
    }),
  };
  return [
    "--setting-sources",
    "user,project,local",
    ...(Object.keys(settings).length
      ? ["--settings", JSON.stringify(settings)]
      : []),
  ];
}

/** Arguments shared by the launch preview and the actual Claude chat process. */
export function claudeChatArgs(
  allowClaudeHooks?: boolean,
  workerMode = false,
  economical = false,
  disabledServers?: string[],
): string[] {
  return [
    ...(economical ? ["--disallowedTools", "Agent,Task"] : []),
    "--tools",
    workerMode
      ? "AskUserQuestion"
      : "Read,Glob,Grep,AskUserQuestion,WebSearch,WebFetch,TodoWrite",
    ...claudeSettingsArgs(allowClaudeHooks, disabledServers),
  ];
}

export function codexChatArgs(
  mcpUrl: string,
  workerMode?: "read" | "edit",
  economical = false,
) {
  return [
    ...(economical
      ? [
          "-c",
          "features.multi_agent=false",
          "-c",
          "features.multi_agent_v2=false",
        ]
      : []),
    "-c",
    'sandbox_mode="read-only"',
    // Writers use the parent's profile policy. A forced "never" also rejects
    // legitimate MCP confirmations before they can reach the chat.
    ...(workerMode === "read" ? ["-c", 'approval_policy="never"'] : []),
    ...(workerMode
      ? [
          "-c",
          "features.shell_tool=false",
          "-c",
          "features.unified_exec=false",
          "-c",
          "features.multi_agent=false",
          "-c",
          "features.multi_agent_v2=false",
          "-c",
          'web_search="disabled"',
        ]
      : []),
    "-c",
    `mcp_servers.miracle.url=${JSON.stringify(mcpUrl)}`,
    "-c",
    'mcp_servers.miracle.bearer_token_env_var="MIRACLE_AGENT_MCP_TOKEN"',
    "-c",
    "mcp_servers.miracle.enabled=true",
    "-c",
    "mcp_servers.miracle.required=true",
  ];
}
