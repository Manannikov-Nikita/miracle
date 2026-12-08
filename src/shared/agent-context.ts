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

/** Read newest first. An explicit null marks a reset of the native context. */
export function latestContextSnapshot(
  history: Iterable<AgentContextSnapshot | null | undefined>,
): AgentContextSnapshot | undefined {
  let estimate: AgentContextSnapshot | undefined;
  let measured: AgentContextSnapshot | undefined;
  let model: string | undefined;
  let window: number | undefined;
  for (const snapshot of history) {
    if (snapshot === undefined) continue;
    if (snapshot === null) break;
    if (snapshot.provider !== "claude") return measured ?? estimate ?? snapshot;
    if (model && snapshot.model !== model) {
      if (snapshot.model || snapshot.usedTokens !== undefined) break;
      continue;
    }
    model ??= snapshot.model;
    if (snapshot.model && snapshot.contextWindow)
      window ??= snapshot.contextWindow;
    if (snapshot.usedTokens !== undefined && snapshot.usedTokens > 0) {
      measured ??= snapshot;
    } else if (!estimate) {
      // Older versions saved zero-input Claude placeholders on real requests.
      // Keep the observed content as a fallback while looking for a real sample.
      estimate =
        snapshot.usedTokens === 0
          ? {
              ...snapshot,
              usedTokens: undefined,
              categories: undefined,
              tokenDetails: undefined,
            }
          : snapshot;
    }
    if (measured && (measured.contextWindow || !measured.model))
      return measured;
    if (measured && window) return { ...measured, contextWindow: window };
  }
  return measured ?? estimate;
}
