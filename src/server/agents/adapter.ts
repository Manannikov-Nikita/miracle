import { buildAgentCommand } from "./command.js";
import { resolveProfileMcp } from "./mcp-launch.js";
import { startCodexTurn } from "./codex.js";
import { startClaudeTurn } from "./claude.js";
import { agentError, checkAgentCommand } from "./transport.js";
import { supportsLiveSession, type LiveAgentSessions, type SessionLease } from "./live-sessions.js";
import {
  discoverCodexModels,
  resolveCodexModelSettings,
} from "./codex-models.js";
import type { AgentMcpSettings, AgentModelCatalog, AgentModelSettings, AgentPermissionMode, ClaudeProjectTrust } from "../../shared/agents.js";
import type { AgentContextUsage } from "../../shared/agent-context.js";
import type { AgentProviderImage } from "./images.js";
import type {
  AgentQuestion,
  AgentSubagent,
} from "../../shared/agent-interactions.js";

export type AdapterEvent =
  | { type: "background-resumed"; prompt?: string }
  | {
      type: "context-usage";
      usage: AgentContextUsage;
      refresh?: true;
      codexBaseInstructionTokens?: number;
    }
  | { type: "context-compacted" }
  | { type: "context-invalidated" }
  | { type: "question"; id: string; questions: AgentQuestion[] }
  | { type: "subagent"; subagent: AgentSubagent }
  | { type: "message"; text: string; messageStart?: true }
  | { type: "action"; text: string; details?: Record<string, unknown> }
  | { type: "session"; sessionId: string }
  | {
      type: "approval";
      id: string;
      message: string;
      details?: Record<string, unknown>;
    }
  | { type: "notice"; text: string };
export interface AgentAdapterOptions {
  sessions?: { pool: LiveAgentSessions; chatId: string };
  lease?: SessionLease;
  checkConfiguration?: boolean;
  onNativeReads?: (enabled: boolean) => void;
  nativeReads?: boolean;
  meter?: import("./usage-meter.js").AgentRunMeter;
  provider: "codex" | "claude";
  command: string;
  cwd: string;
  prompt: string;
  compact?: boolean;
  onReady?: () => void;
  images?: AgentProviderImage[];
  resumeSessionId?: string;
  resumedClaudeContext?: { model: string; contextWindow?: number };
  // Both worker modes isolate native tools. Editing goes through scoped Miracle MCP.
  workerMode?: "read" | "edit";
  managedFiles?: boolean;
  permissionMode?: AgentPermissionMode;
  canContinue?: () => boolean;
  modelSettings?: AgentModelSettings;
  // Reuse a catalog already requested by the parent for this turn.
  modelCatalog?: Promise<AgentModelCatalog>;
  model?: string;
  reasoningEffort?: string;
  allowClaudeHooks?: boolean;
  assertClaudeProjectTrusted?: () => ClaudeProjectTrust | void;
  mcp: { url: string; token: string };
  mcpSettings?: AgentMcpSettings;
  onEvent: (event: AdapterEvent) => void;
}
export interface AgentProcess {
  completion: Promise<{ sessionId?: string }>;
  cancel: () => Promise<void>;
  cancelSubagent?: (workerId: string, stopId: string) => Promise<void> | undefined;
  respond: (id: string, decision: "allow" | "deny") => void;
  answerQuestion?: (
    id: string,
    answers: Record<string, string[]> | null,
  ) => void;
  steer?: (input: {
    prompt: string;
    images?: AgentProviderImage[];
    clientRequestId: string;
  }) => Promise<void>;
}

export function previewAgentCommand(
  provider: "codex" | "claude",
  command: string,
): string {
  return buildAgentCommand(provider, command).preview;
}
export async function validateAgentCommand(
  provider: "codex" | "claude",
  command: string,
  cwd: string,
  mcpSettings?: AgentMcpSettings,
  assertClaudeProjectTrusted?: AgentAdapterOptions["assertClaudeProjectTrusted"],
): Promise<{ version: string; commandPreview: string; executable: string }> {
  const result = await checkAgentCommand(
    provider,
    command,
    cwd,
    undefined,
    assertClaudeProjectTrusted,
  );
  if (provider === "claude")
    await resolveProfileMcp(provider, command, cwd, mcpSettings, undefined, assertClaudeProjectTrusted);
  else await resolveProfileMcp(provider, command, cwd, mcpSettings);
  return result;
}
async function resolveTurnModel(options: AgentAdapterOptions, signal: AbortSignal) {
  let resolved: AgentModelSettings = {};
  if (options.modelSettings !== undefined &&
      (!options.modelSettings.economical || options.modelSettings.model || options.modelSettings.reasoningEffort)) {
    if (options.provider === "codex")
      resolved = resolveCodexModelSettings(
        await (options.modelCatalog ?? discoverCodexModels(options.command, options.cwd, signal)),
        options.modelSettings,
      );
    else if (
      options.modelSettings.model !== undefined ||
      options.modelSettings.reasoningEffort !== undefined
    ) {
      const { discoverClaudeModels, resolveClaudeModelSettings } =
        await import("./claude-models.js");
      resolved = resolveClaudeModelSettings(
        await (options.modelCatalog ?? discoverClaudeModels(
          options.command,
          options.cwd,
          signal,
          options.allowClaudeHooks,
          options.assertClaudeProjectTrusted,
        )),
        options.modelSettings,
      );
    }
  }
  return resolved;
}

// CLI capabilities matter here: unrestricted child processes must not inherit
// write access to the parent chat. Unknown launchers retain scoped MCP helpers.
export function supportsNativeReads(options: AgentAdapterOptions, version: string) {
  if (!options.onNativeReads || options.workerMode || options.compact ||
      options.modelSettings?.economical || !supportsLiveSession(options)) return false;
  if (options.provider === "codex") {
    // app-server supplies _meta.threadId on MCP calls for each child.
    const match = /^codex-cli 0\.(\d+)\.\d+$/u.exec(version);
    return !!match && Number(match[1]) >= 167;
  }
  // Claude needs a named main agent to restrict Agent to a single reader.
  // Never replace a custom agent or strip tools from an external MCP profile.
  const match = /^2\.1\.(\d+) \(Claude Code\)$/u.exec(version);
  return !!match && Number(match[1]) >= 281 &&
    !options.mcpSettings?.servers.some(server => server.enabled) &&
    !buildAgentCommand("claude", options.command).args.some(
      arg => /^--(?:agents?|tools|allowedTools|disallowedTools|allowed-tools|disallowed-tools|mcp-config)(?:=|$)/u.test(arg));
}

export function startAgentTurn(options: AgentAdapterOptions): AgentProcess {
  const controller = new AbortController();
  let active: AgentProcess | undefined;
  const providerReady = (async () => {
    // Wrappers and helpers retain a separate, credential-free configuration probe.
    const checkConfiguration = options.provider === "codex" && supportsLiveSession(options);
    const checked = await checkAgentCommand(
      options.provider,
      options.command,
      options.cwd,
      controller.signal,
      options.assertClaudeProjectTrusted,
      { reuseCompatibility: true, skipCodexConfig: checkConfiguration },
    );
    if (controller.signal.aborted)
      throw agentError("Agent turn stopped", "AGENT_CANCELLED");
    const mcpSettings = await resolveProfileMcp(
      options.provider, options.command, options.cwd, options.mcpSettings, controller.signal,
      ...(options.provider === "claude" ? [options.assertClaudeProjectTrusted] : []),
    );
    if (controller.signal.aborted)
      throw agentError("Agent turn stopped", "AGENT_CANCELLED");
    const nativeReads = supportsNativeReads(options, checked.version);
    const lease = await options.sessions?.pool.take(
      options.sessions.chatId, { ...options, mcpSettings, nativeReads }, checked.compatibilityKey,
    );
    try {
      const resolved = lease?.previous?.resolved ?? await resolveTurnModel(options, controller.signal);
      if (lease) lease.resolved = resolved;
      // Only a private relay can distinguish native reader connections.
      const configured = { ...options, ...resolved, mcpSettings, checkConfiguration, lease, nativeReads: nativeReads && !!lease };
      options.onNativeReads?.(configured.nativeReads);
      if (controller.signal.aborted)
        throw agentError("Agent turn stopped", "AGENT_CANCELLED");
      active =
        options.provider === "codex"
          ? startCodexTurn(configured, checked.version)
          : startClaudeTurn(configured, checked.version);
    } catch (error) {
      lease?.discard();
      throw error;
    }
    return active;
  })();
  const completion = providerReady.then(process => process.completion).finally(() => options.meter?.finish());
  return {
    completion,
    cancelSubagent(workerId, stopId) {
      return active?.cancelSubagent?.(workerId, stopId);
    },
    async cancel() {
      controller.abort();
      if (active) await active.cancel();
      await completion.catch(() => {});
    },
    respond(id, decision) {
      active?.respond(id, decision);
    },
    answerQuestion(id, answers) {
      if (!active?.answerQuestion)
        throw agentError("Agent questions are unavailable", "AGENT_NOT_READY");
      active.answerQuestion(id, answers);
    },
    async steer(input) {
      const process = await providerReady;
      if (!process.steer)
        throw agentError(
          "Этот CLI не поддерживает Steer",
          "AGENT_STEER_UNSUPPORTED",
        );
      await process.steer(input);
    },
  };
}
