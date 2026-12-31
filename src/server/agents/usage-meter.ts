import type {
  AgentSpend,
  AgentSpendRow,
  AgentProvider,
} from "../../shared/agents.js";
import type { AgentTokenDetails } from "../../shared/agent-context.js";

const count = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
const fields = [
  "inputTokens",
  "cachedInputTokens",
  "cacheCreationInputTokens",
  "outputTokens",
  "reasoningOutputTokens",
] as const;

function normalized(value: unknown): AgentTokenDetails | undefined {
  if (!value || typeof value !== "object") return;
  const raw = value as Record<string, unknown>;
  const inputTokens = count(raw.inputTokens);
  const outputTokens = count(raw.outputTokens);
  const cachedInputTokens = count(raw.cachedInputTokens);
  const cacheCreationInputTokens = count(
    raw.cacheCreationInputTokens ?? raw.cacheWriteInputTokens,
  );
  const reasoningOutputTokens = count(raw.reasoningOutputTokens);
  if (inputTokens === undefined && outputTokens === undefined) return;
  return {
    inputTokens,
    outputTokens,
    cachedInputTokens:
      (cachedInputTokens ?? 0) <= (inputTokens ?? 0)
        ? cachedInputTokens
        : undefined,
    cacheCreationInputTokens:
      (cacheCreationInputTokens ?? 0) <= (inputTokens ?? 0)
        ? cacheCreationInputTokens
        : undefined,
    reasoningOutputTokens:
      (reasoningOutputTokens ?? 0) <= (outputTokens ?? 0)
        ? reasoningOutputTokens
        : undefined,
  };
}

function add(row: AgentSpendRow, usage: AgentTokenDetails) {
  for (const key of fields) {
    const value = usage[key];
    if (value !== undefined) row[key] = (row[key] ?? 0) + value;
  }
  if (usage.inputTokens === undefined || usage.outputTokens === undefined)
    row.partial = true;
}

/** One meter per CLI launch, never the displayed size of the context window.
 * Only normalized numeric counters and model names are persisted. */
export class AgentRunMeter {
  private started = Date.now();
  private elapsed?: number;
  private byModel = new Map<string, AgentSpendRow>();
  private previous = new Map<string, AgentTokenDetails>();
  private requests = new Map<
    string,
    { model?: string; usage: AgentTokenDetails }
  >();
  private lastOnly = new Set<string>();
  private claudeTotals = false;
  private children = new Set<string>();
  private unknown = false;

  constructor(
    private readonly name: string,
    private readonly resumed = false,
    private readonly subagentId?: string,
  ) {}
  finish() {
    this.elapsed ??= Math.max(0, Date.now() - this.started);
  }

  private row(model?: string, child = "") {
    const key = JSON.stringify([child, model]);
    let row = this.byModel.get(key);
    if (!row) {
      const owner = child || this.subagentId;
      row = {
        ...(owner && { subagentId: owner }),
        name: child
          ? "Вложенная задача " + (Array.from(this.children).indexOf(child) + 1)
          : this.name,
        model,
        partial: false,
      };
      this.byModel.set(key, row);
    }
    return row;
  }

  // A warm app-server can resume the same thread several times within a
  // single Miracle turn. Use its last confirmed totals, not a replayed "last".
  resumeCodex(totals: AgentTokenDetails | undefined) {
    if (totals && this.resumed && !this.previous.has(""))
      this.previous.set("", totals);
  }

  codexTotals() {
    return this.previous.get("");
  }

  child(id: string) {
    this.children.add(id);
  }

  codex(
    usage: { total?: unknown; last?: unknown } | undefined,
    model?: string,
    child = "",
  ) {
    const total = normalized(usage?.total);
    const last = normalized(usage?.last);
    if (child) this.child(child);
    if (!total && !last) return;
    const row = this.row(model, child);
    if (!total) {
      // No request ID is available on these events. A repeated last sample
      // cannot reliably be distinguished from an equally sized second request.
      if (!this.lastOnly.has(child) && !this.previous.has(child))
        add(row, last!);
      row.partial = true;
      this.lastOnly.add(child);
      return;
    }
    const before = this.previous.get(child);
    this.previous.set(child, total);
    if (!before) {
      if (this.lastOnly.has(child)) {
        row.partial = true;
        return;
      }
      if (this.resumed && !child) {
        // A resumed thread's totals include earlier Miracle turns.
        if (last) add(row, last);
        row.partial = true;
      } else add(row, total);
      return;
    }
    const delta: AgentTokenDetails = {};
    for (const field of fields) {
      const current = total[field],
        prior = before[field];
      if (current === undefined || prior === undefined) continue;
      if (current < prior) {
        row.partial = true;
        continue;
      }
      delta[field] = current - prior;
    }
    add(row, delta);
  }

  claudeRequest(
    id: string | undefined,
    model: string | undefined,
    usage?: AgentTokenDetails,
  ) {
    if (!id || !usage || this.claudeTotals) return;
    this.requests.set(id, { model, usage });
  }

  claudeResult(
    totals: unknown,
    clean: (text: string) => string,
    fallback?: AgentTokenDetails,
    previousTotals?: unknown,
  ) {
    const entries =
      totals && typeof totals === "object" && !Array.isArray(totals)
        ? Object.entries(totals)
        : [];
    // A result replaces the previous cumulative report, including any stream
    // counters it overlaps. Claude reports aggregate model usage for child work.
    const valid: [string | undefined, AgentTokenDetails][] = [];
    for (const [model, raw] of entries) {
      if (!raw || typeof raw !== "object") {
        this.unknown = true;
        continue;
      }
      const counters = raw as Record<string, unknown>;
      // Claude reports cumulative counters over the life of a CLI process.
      const previous = (previousTotals as Record<string, Record<string, unknown>> | undefined)?.[model];
      const delta = (key: string) => {
        const value = count(counters[key]);
        const before = count(previous?.[key]);
        return before !== undefined && value !== undefined && value >= before
          ? value - before : value;
      };
      const cached = delta("cacheReadInputTokens");
      const written = delta("cacheCreationInputTokens");
      const input = delta("inputTokens");
      const inputTokens =
        input === undefined
          ? undefined
          : input + (cached ?? 0) + (written ?? 0);
      const usage = normalized({
        inputTokens,
        cachedInputTokens: cached,
        cacheCreationInputTokens: written,
        outputTokens: delta("outputTokens"),
      });
      if (!usage) {
        this.unknown = true;
        continue;
      }
      valid.push([clean(model).slice(0, 128), usage]);
    }
    if (!valid.length && fallback) {
      valid.push([undefined, fallback]);
      this.unknown = true;
    }
    if (!valid.length) return;
    this.byModel.clear();
    this.requests.clear();
    this.claudeTotals = true;
    for (const [model, usage] of valid) add(this.row(model), usage);
  }

  rows(): AgentSpendRow[] {
    const rows = [...this.byModel.values()].map((row) => ({ ...row }));
    if (!rows.length && this.requests.size) {
      const partial = new Map<string | undefined, AgentSpendRow>();
      for (const { model, usage } of this.requests.values()) {
        const row = partial.get(model) ?? {
          name: this.name,
          model,
          partial: true,
        };
        add(row, usage);
        partial.set(model, row);
      }
      rows.push(...partial.values());
    }
    if (!rows.length) rows.push({ name: this.name, partial: true });
    const missing =
      this.unknown ||
      [...this.children].some((child) => !this.previous.has(child));
    return rows.map((row) => ({
      ...(this.subagentId && { subagentId: this.subagentId }),
      ...row,
      partial: missing || row.partial,
      elapsedMs: this.elapsed,
    }));
  }
}

export class AgentTurnMeter {
  private readonly launches: AgentRunMeter[] = [];
  private roots = 0;
  constructor(private readonly provider: AgentProvider) {}
  start(name?: string, resumed = false, subagentId?: string) {
    if (!name) this.roots++;
    const run = new AgentRunMeter(name || "Основной агент", resumed, subagentId);
    this.launches.push(run);
    return run;
  }
  report(): AgentSpend {
    const rows = this.launches.flatMap((run) => run.rows());
    return {
      provider: this.provider,
      rows,
      launches: this.launches.length,
      restarts: Math.max(0, this.roots - 1),
      partial: !rows.length || rows.some((row) => row.partial),
    };
  }
}
