import type {
  AgentContextCategory,
  AgentContextUsage,
  AgentTokenDetails,
} from "../../shared/agent-context.js";

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const tokenCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function contextWindow(value: unknown): number | undefined {
  return tokenCount(value) && value > 0 ? value : undefined;
}

export function contextModel(value: unknown): string | undefined {
  return typeof value === "string" &&
    value.length > 0 &&
    value.length <= 512 &&
    value.trim() === value &&
    !/[\x00-\x1f\x7f]/.test(value)
    ? value
    : undefined;
}

export function codexContextUsage(
  value: unknown,
  model?: string,
): AgentContextUsage | undefined {
  const usage = record(value);
  const last = record(usage?.last);
  const usedTokens = last?.totalTokens;
  if (!last || !tokenCount(usedTokens)) return;
  const details: AgentTokenDetails = {};
  const within = (value: unknown, limit: number | undefined): value is number =>
    tokenCount(value) && limit !== undefined && value <= limit;
  if (within(last.inputTokens, usedTokens))
    details.inputTokens = last.inputTokens;
  if (within(last.cachedInputTokens, details.inputTokens))
    details.cachedInputTokens = last.cachedInputTokens;
  if (within(last.cacheWriteInputTokens, details.inputTokens))
    details.cacheCreationInputTokens = last.cacheWriteInputTokens;
  if (within(last.outputTokens, usedTokens))
    details.outputTokens = last.outputTokens;
  if (within(last.reasoningOutputTokens, details.outputTokens))
    details.reasoningOutputTokens = last.reasoningOutputTokens;
  const window = contextWindow(usage?.modelContextWindow);
  return {
    provider: "codex",
    usedTokens,
    ...(model ? { model } : {}),
    ...(Object.keys(details).length ? { tokenDetails: details } : {}),
    ...(window !== undefined ? { contextWindow: window } : {}),
  };
}

export function claudeContextUsage(
  value: unknown,
  model?: string,
): AgentContextUsage | undefined {
  const usage = record(value);
  if (!usage || !tokenCount(usage.input_tokens)) return;
  const cacheCreation = usage.cache_creation_input_tokens ?? 0;
  const cacheRead = usage.cache_read_input_tokens ?? 0;
  if (!tokenCount(cacheCreation) || !tokenCount(cacheRead)) return;
  const usedTokens = usage.input_tokens + cacheCreation + cacheRead;
  // Every root request includes a user prompt. Claude can replay unfinished
  // accounting with all three input counters at zero, even during tool use.
  if (!tokenCount(usedTokens) || usedTokens === 0) return;
  return {
    provider: "claude",
    usedTokens,
    ...(model ? { model } : {}),
    tokenDetails: {
      inputTokens: usedTokens,
      ...(usage.cache_read_input_tokens != null
        ? { cachedInputTokens: cacheRead }
        : {}),
      ...(usage.cache_creation_input_tokens != null
        ? { cacheCreationInputTokens: cacheCreation }
        : {}),
      ...(tokenCount(usage.output_tokens)
        ? { outputTokens: usage.output_tokens }
        : {}),
    },
  };
}

/** Read the display-safe portion of Claude Code's get_context_usage control response. */
export function claudeContextReport(
  value: unknown,
  lastRequest?: AgentContextUsage,
): AgentContextUsage | undefined {
  const report = record(value);
  if (!report || !tokenCount(report.totalTokens)) return;
  const window = contextWindow(report.maxTokens);
  if (!window) return;
  const model = contextModel(report.model);
  const tokenDetails =
    claudeContextUsage(report.apiUsage, model)?.tokenDetails ??
    (model && model === lastRequest?.model
      ? lastRequest.tokenDetails
      : undefined);
  const categories: AgentContextCategory[] = [];
  for (const raw of Array.isArray(report.categories)
    ? report.categories.slice(0, 64)
    : []) {
    const category = record(raw);
    if (!category || !tokenCount(category.tokens)) continue;
    const name = contextModel(category.name);
    if (!name || name.length > 128) continue;
    // Older CLIs lack kind. Recognize their special capacity and deferred rows.
    const kind =
      category.kind ??
      (category.isDeferred
        ? "deferred"
        : name === "Free space"
          ? "free"
          : /^(auto)?compact buffer$/i.test(name)
            ? "buffer"
            : "used");
    if (
      kind !== "used" &&
      kind !== "free" &&
      kind !== "buffer" &&
      kind !== "deferred"
    )
      continue;
    const id =
      typeof category.id === "string" && /^[a-z0-9_]{1,64}$/.test(category.id)
        ? category.id
        : undefined;
    categories.push({
      ...(id ? { id } : {}),
      name,
      tokens: category.tokens,
      kind,
    });
  }
  return {
    provider: "claude",
    usedTokens: report.totalTokens,
    contextWindow: window,
    ...(model ? { model } : {}),
    ...(tokenDetails ? { tokenDetails } : {}),
    categories,
  };
}

export function claudeContextWindow(
  value: unknown,
  model: string | undefined,
): number | undefined {
  const models = record(value);
  if (!model || !models || !Object.hasOwn(models, model)) return;
  return contextWindow(record(models[model])?.contextWindow);
}
