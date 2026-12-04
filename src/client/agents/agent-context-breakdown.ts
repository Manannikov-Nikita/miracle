import type { AgentContextSnapshot } from "../../shared/agent-context";

const categories = [
  ["conversation", "Переписка"],
  ["project", "Данные проекта"],
  ["tools", "Описания инструментов Miracle"],
  ["instructions", "Инструкции Miracle"],
  ["codexInstructions", "Базовые инструкции Codex"],
  ["toolCalls", "Вызовы инструментов"],
  ["toolResults", "Результаты инструментов"],
] as const;

export interface ContextBreakdownRow {
  id: (typeof categories)[number][0] | "reasoning" | "other";
  label: string;
  tokens: number | null;
  width: number;
}

export function tokenCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}

export function contextBreakdown(usage?: AgentContextSnapshot | null) {
  const usedTokens = tokenCount(usage?.usedTokens);
  const reportedWindow = tokenCount(usage?.contextWindow);
  const contextWindow = reportedWindow || null;
  const rows: ContextBreakdownRow[] = [];
  for (const [id, label] of categories) {
    const value = usage?.estimates?.[id];
    // These categories exist only when their source was observed.
    if (
      (id === "toolCalls" ||
        id === "toolResults" ||
        id === "codexInstructions") &&
      value === undefined
    )
      continue;
    rows.push({ id, label, tokens: tokenCount(value), width: 0 });
  }
  const estimatedTokens = rows.every((row) => row.tokens !== null)
    ? rows.reduce((sum, row) => sum + row.tokens!, 0)
    : null;
  // The Codex total includes reasoning output. The visible transcript does not.
  const reasoning =
    usage?.provider === "codex"
      ? tokenCount(usage.tokenDetails?.reasoningOutputTokens)
      : null;
  if (reasoning !== null)
    rows.push({
      id: "reasoning",
      label: "Рассуждения · замер Codex",
      tokens: reasoning,
      width: 0,
    });
  const attributed =
    estimatedTokens === null ? null : estimatedTokens + (reasoning ?? 0);
  const residual =
    usedTokens !== null && attributed !== null && attributed <= usedTokens
      ? usedTokens - attributed
      : null;
  rows.push({
    id: "other",
    label: "Без разбивки",
    tokens: residual,
    width: 0,
  });
  if (residual !== null && contextWindow !== null) {
    const geometryTotal = Math.max(contextWindow, usedTokens!);
    for (const row of rows) row.width = (row.tokens! / geometryTotal) * 100;
  }
  return {
    usedTokens,
    contextWindow,
    estimatedTokens,
    residual,
    percentage:
      usedTokens !== null && contextWindow !== null
        ? (usedTokens / contextWindow) * 100
        : null,
    availableTokens:
      usedTokens !== null && contextWindow !== null
        ? Math.max(0, contextWindow - usedTokens)
        : null,
    rows,
  };
}
