export interface AgentContextCategory {
  id?: string;
  name: string;
  tokens: number;
  kind: "used" | "buffer" | "free" | "deferred";
}

/** Subtotals overlap: cache reads/writes belong to input, reasoning belongs to output. */
export interface AgentTokenDetails {
  inputTokens?: number;
  cachedInputTokens?: number;
  cacheCreationInputTokens?: number;
  outputTokens?: number;
  reasoningOutputTokens?: number;
}

/** A single root-model context measurement, never cumulative session spend. */
export interface AgentContextUsage {
  provider: "codex" | "claude";
  usedTokens: number;
  contextWindow?: number;
  model?: string;
  tokenDetails?: AgentTokenDetails;
  /** Present only for the CLI's native context report. */
  categories?: AgentContextCategory[];
}

export interface AgentContextEstimates {
  conversation: number;
  project: number;
  tools: number;
  toolCalls?: number;
  toolResults?: number;
  instructions: number;
  /** Locally tokenized base instructions from this Codex thread, when observable. */
  codexInstructions?: number;
}

export interface AgentContextSnapshot extends Omit<
  AgentContextUsage,
  "usedTokens"
> {
  /** Absent when only locally observed content could be counted. */
  usedTokens?: number;
  measuredAt: string;
  /** Older snapshots used a character-based approximation. */
  estimateMethod?: "o200k_base";
  estimates: AgentContextEstimates;
}

export interface AgentContextUpdate {
  chatId: string;
  messageId: string;
  contextUsage: AgentContextSnapshot | null;
}
