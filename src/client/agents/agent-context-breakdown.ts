import type {
  AgentContextSnapshot,
  AgentContextCategory,
} from "../../shared/agent-context";

const categories = [
  ["conversation", "Переписка"],
  ["project", "Данные проекта"],
  ["tools", "Описания инструментов Miracle"],
  ["instructions", "Инструкции Miracle"],
  ["codexInstructions", "Базовые инструкции Codex"],
  ["toolCalls", "Вызовы инструментов"],
  ["toolResults", "Результаты инструментов"],
] as const;

type ContextTone =
  | (typeof categories)[number][0]
  | "reasoning"
  | "other"
  | "used"
  | "free"
  | "buffer"
  | "deferred";
export interface ContextSegment {
  tone: ContextTone;
  width: number;
}
export interface ContextBreakdownRow extends ContextSegment {
  id: string;
  label: string;
  tokens: number | null;
  kind?: AgentContextCategory["kind"];
}

// Use the same palette for equivalent Claude and Miracle categories.
const nativeCategories: Readonly<
  Record<string, readonly [string, ContextTone]>
> = {
  system_prompt: ["Системные инструкции", "instructions"],
  system_tools: ["Системные инструменты", "tools"],
  mcp_tools: ["Инструменты MCP", "toolCalls"],
  mcp_instructions: ["Инструкции MCP", "codexInstructions"],
  mcp_tools_deferred: ["Инструменты MCP", "deferred"],
  system_tools_deferred: ["Системные инструменты", "deferred"],
  custom_agents: ["Пользовательские агенты", "reasoning"],
  memory_files: ["Файлы памяти", "project"],
  skills: ["Навыки", "toolResults"],
  messages: ["Сообщения", "conversation"],
  autocompact_buffer: ["Буфер автосжатия", "buffer"],
  compact_buffer: ["Буфер сжатия", "buffer"],
  free_space: ["Свободное место", "free"],
};

function claudeBreakdown(
  categories: AgentContextCategory[],
  usedTokens: number | null,
) {
  const rows: ContextBreakdownRow[] = categories.map(
    ({ id, name, tokens, kind }) => {
      const key = id ?? name.toLowerCase().replace(/ +/g, "_");
      const entry = Object.hasOwn(nativeCategories, key)
        ? nativeCategories[key]
        : undefined;
      return {
        id: key,
        label: id && entry ? entry[0] : name,
        tone: kind === "used" ? (entry?.[1] ?? "used") : kind,
        tokens,
        kind,
        width: 0,
      };
    },
  );
  const occupied = rows.reduce(
    (sum, row) => sum + (row.kind === "used" ? row.tokens! : 0),
    0,
  );
  const consistent = usedTokens !== null && occupied <= usedTokens;
  if (rows.length && consistent && occupied < usedTokens) {
    rows.push({
      id: "other",
      tone: "other",
      label: "Без разбивки",
      tokens: usedTokens - occupied,
      kind: "used",
      width: 0,
    });
  }
  return { rows, consistent };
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
    rows.push({ id, tone: id, label, tokens: tokenCount(value), width: 0 });
  }
  const estimatedTokens = rows.every((row) => row.tokens !== null)
    ? rows.reduce((sum, row) => sum + row.tokens!, 0)
    : null;
  const estimateSegments: ContextSegment[] = estimatedTokens
    ? rows.map((row) => ({
        tone: row.tone,
        width: (row.tokens! / estimatedTokens) * 100,
      }))
    : [];
  // The Codex total includes reasoning output. The visible transcript does not.
  const reasoning =
    usage?.provider === "codex"
      ? tokenCount(usage.tokenDetails?.reasoningOutputTokens)
      : null;
  if (reasoning !== null)
    rows.push({
      id: "reasoning",
      tone: "reasoning",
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
    tone: "other",
    label: "Без разбивки",
    tokens: residual,
    width: 0,
  });
  const native = claudeBreakdown(usage?.categories ?? [], usedTokens);
  const hasNativeRows = native.rows.length > 0;
  const occupiedRows = hasNativeRows ? native.rows : rows;
  const sharesKnown = hasNativeRows ? native.consistent : residual !== null;
  let windowSegments: ContextSegment[] = [];
  if (usedTokens !== null && contextWindow !== null) {
    const denominator = Math.max(contextWindow, usedTokens);
    if (sharesKnown) {
      for (const row of occupiedRows) {
        if (!row.kind || row.kind === "used")
          row.width = (row.tokens! / denominator) * 100;
      }
      windowSegments = occupiedRows;
    } else {
      // Only a measured subtotal can split an otherwise unclassified occupied region.
      const exactReasoning =
        reasoning !== null && reasoning <= usedTokens ? reasoning : 0;
      windowSegments = [
        { tone: "reasoning", width: (exactReasoning / denominator) * 100 },
        {
          tone: "used",
          width: ((usedTokens - exactReasoning) / denominator) * 100,
        },
      ];
    }
  }
  return {
    usedTokens,
    contextWindow,
    estimatedTokens,
    estimateSegments,
    native,
    windowSegments,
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
