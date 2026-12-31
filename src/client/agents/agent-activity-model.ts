import type { AgentActivityItem, ActivityResource } from "../../shared/agent-activity-model";
import { agentObjectLinkSchema } from "../../shared/agent-object-link";

export * from "../../shared/agent-activity-model";

type Data = Record<string, unknown>;
const record = (value: unknown) =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Data : undefined;

function receipt(item: AgentActivityItem) {
  return item.events.find(event => event.details?.source === "miracle" &&
    event.details.phase !== "started")?.details;
}

function groupKey(item: AgentActivityItem) {
  if (item.state !== "completed" || item.kind === "plan" || item.kind === "subagent") return;
  const first = item.events[0]?.details;
  // Old one-off audit messages lack a stable call ID and provenance.
  if (!first || (first.id == null && first.toolUseId == null && first.tool_use_id == null)) return;
  const info = receipt(item);
  const tool = info?.tool ?? item.label;
  const owner = record(first.worker)?.id ?? first.nativeReaderId ?? first.activityScope;
  const variant = tool === "run_query" ? info?.queryStatus ?? info?.summary
    : tool === "read_schema" ? !!info?.schemaTable
    : tool === "board_patch" ? [!!info?.addedNodes, item.resources[0]?.id]
    : undefined;
  return JSON.stringify([first.source, owner, item.kind, tool, variant]);
}

/** Presentation only. Keep the original calls, order and error count intact. */
export function activityGroups(items: AgentActivityItem[]) {
  const groups: AgentActivityItem[][] = [];
  let previous: string | undefined;
  for (const item of items) {
    const key = groupKey(item);
    if (key && key === previous) groups[groups.length - 1].push(item);
    else groups.push([item]);
    previous = key;
  }
  return groups;
}

const plural = new Intl.PluralRules("ru");
function quantity(count: number, one: string, few: string, many: string) {
  const form = plural.select(count);
  return count + " " + (form === "one" ? one : form === "few" ? few : many);
}

export function activityHeading(items: AgentActivityItem[]) {
  const item = items[0];
  if (item.state !== "completed") return item.label;
  const info = receipt(item);
  if (info?.tool === "run_query") {
    const done = info.queryStatus === "completed" || (!info.queryStatus && info.summary === "Запрос выполнен");
    const verb = done ? "Выполнил" : "Запустил";
    return verb + " " + quantity(items.length, "SQL-запрос", "SQL-запроса", "SQL-запросов");
  }
  if (info?.tool === "read_schema" && info.schemaTable) {
    const tables = new Set(items.map(call => receipt(call)?.schemaTable));
    return "Изучил " + quantity(tables.size, "таблицу", "таблицы", "таблиц");
  }
  if (info?.tool === "board_patch" && info.addedNodes) {
    const count = items.reduce((sum, call) => sum + Number(receipt(call)?.addedNodes), 0);
    if (Number.isSafeInteger(count) && count > 0)
      return "Создал " + quantity(count, "элемент", "элемента", "элементов") + " на доске";
  }
  if (items.length === 1) return item.label;
  if ((item.kind === "read" || item.kind === "edit") && items.every(call => call.resources.length)) {
    const files = new Set(items.flatMap(call => call.resources.map(source => source.id)));
    return (item.kind === "read" ? "Прочитал " : "Изменил ") + quantity(files.size, "файл", "файла", "файлов");
  }
  return item.label + " · " + quantity(items.length, "действие", "действия", "действий");
}

export function activityDescription(item: AgentActivityItem) {
  const info = receipt(item);
  const table = typeof info?.schemaTable === "string" ? info.schemaTable : undefined;
  const rows = typeof info?.rowCount === "number" && Number.isSafeInteger(info.rowCount) && info.rowCount >= 0
    ? quantity(info.rowCount, "строка", "строки", "строк") : undefined;
  return [table, item.description, rows].filter(Boolean).join(" · ");
}

export function activityTarget(item: AgentActivityItem, source: ActivityResource) {
  const tool = receipt(item)?.tool;
  const target = typeof tool === "string" && ["list_queries", "read_query", "save_query"].includes(tool)
    ? { kind: "query", id: source.id }
    : typeof tool === "string" && ["list_boards", "read_board", "read_board_scene", "read_board_items",
      "create_board", "board_patch", "board_spatial"].includes(tool)
      ? { kind: "board", id: source.id }
      : undefined;
  return target && agentObjectLinkSchema.safeParse(target).data;
}

/** This is only called on explicit expansion. Never inspect result text for links. */
export function activityInput(item: AgentActivityItem) {
  for (const { details } of item.events) {
    const input = record(details?.arguments ?? details?.input);
    if (input) return record(input.arguments) ?? input;
  }
}

/** Reuse a bounded, already returned SQL preview. Opening history must not run a query. */
export function activityResultPreview(item: AgentActivityItem) {
  const tool = receipt(item)?.tool;
  if (tool !== "run_query" && tool !== "query_status" && tool !== "read_result") return;
  const result = record(item.events.at(-1)?.details?.result);
  const text = Array.isArray(result?.content) && record(result.content[0])?.text;
  if (typeof text !== "string" || text.length > 131072) return;
  let payload: Data | undefined;
  try {
    payload = record(JSON.parse(text));
  } catch {
    return;
  }
  const page = tool === "read_result" ? payload : record(payload?.preview);
  const columns = record(page?.result)?.columns;
  if (!Array.isArray(page?.rows) || !Array.isArray(columns) || !columns.length) return;
  const rows = page.rows.slice(0, 5);
  if (!rows.length || !rows.every(Array.isArray)) return;
  const headings = columns.slice(0, 6).map((column, i) => {
    const name = record(column)?.name;
    return typeof name === "string" ? name.slice(0, 120) : String(i + 1);
  });
  return {
    headings,
    rows: rows.map(row => headings.map((_, i) => {
      const cell = row[i];
      if (cell === null) return "NULL";
      if (cell === undefined || typeof cell === "object") return "…";
      const value = String(cell);
      return value.length > 160 ? value.slice(0, 160) + "…" : value;
    })),
  };
}
