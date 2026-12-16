import { buildAgentCommand } from "./command.js";
import { startCodexTurn } from "./codex.js";
import { startClaudeTurn } from "./claude.js";
import { agentError, checkAgentCommand } from "./transport.js";
import {
  discoverCodexModels,
  resolveCodexModelSettings,
} from "./codex-models.js";
import type { AgentModelSettings } from "../../shared/agents.js";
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
  provider: "codex" | "claude";
  command: string;
  cwd: string;
  prompt: string;
  compact?: boolean;
  onReady?: () => void;
  images?: AgentProviderImage[];
  resumeSessionId?: string;
  resumedClaudeContext?: { model: string; contextWindow?: number };
  boardOnly?: boolean;
  canContinue?: () => boolean;
  modelSettings?: AgentModelSettings;
  model?: string;
  reasoningEffort?: string;
  mcp: { url: string; token: string };
  onEvent: (event: AdapterEvent) => void;
}
export interface AgentProcess {
  completion: Promise<{ sessionId?: string }>;
  cancel: () => Promise<void>;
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
): Promise<{ version: string; commandPreview: string; executable: string }> {
  return checkAgentCommand(provider, command, cwd);
}
export function startAgentTurn(options: AgentAdapterOptions): AgentProcess {
  const controller = new AbortController();
  let active: AgentProcess | undefined;
  const providerReady = (async () => {
    await checkAgentCommand(
      options.provider,
      options.command,
      options.cwd,
      controller.signal,
    );
    if (controller.signal.aborted)
      throw agentError("Agent turn stopped", "AGENT_CANCELLED");
    let resolved: AgentModelSettings = {};
    if (options.modelSettings !== undefined) {
      if (options.provider === "codex")
        resolved = resolveCodexModelSettings(
          await discoverCodexModels(
            options.command,
            options.cwd,
            controller.signal,
          ),
          options.modelSettings,
        );
      else if (
        options.modelSettings.model !== undefined ||
        options.modelSettings.reasoningEffort !== undefined
      ) {
        const { discoverClaudeModels, resolveClaudeModelSettings } =
          await import("./claude-models.js");
        resolved = resolveClaudeModelSettings(
          await discoverClaudeModels(
            options.command,
            options.cwd,
            controller.signal,
          ),
          options.modelSettings,
        );
      }
    }
    if (controller.signal.aborted)
      throw agentError("Agent turn stopped", "AGENT_CANCELLED");
    const configured = { ...options, ...resolved };
    active =
      options.provider === "codex"
        ? startCodexTurn(configured)
        : startClaudeTurn(configured);
    return active;
  })();
  const completion = providerReady.then(process => process.completion);
  return {
    completion,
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
