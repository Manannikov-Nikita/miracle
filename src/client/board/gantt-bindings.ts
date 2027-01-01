import { isDateColumn, isNumericColumn } from "../../shared/column-types";
import type { ChartSpec, Column } from "../../shared/types";

/** Prefer named fields, including when a pasted table still has text columns. */
export function ganttBindings(columns: Column[]): Pick<ChartSpec, "x" | "y" | "ganttProgress"> {
  const match = (pattern: RegExp) => columns.find(c => pattern.test(c.name.trim()));
  const start = match(/^(?:(?:date|дата)[ _-]*)?(?:start|begin|from|начало|начала|старт|старта|с)(?:[ _-]*(?:date|time|at))?$/i);
  const end = match(/^(?:(?:date|дата)[ _-]*)?(?:end|finish|until|to|окончание|окончания|конец|конца|завершение|завершения|финиш|по)(?:[ _-]*(?:date|time|at))?$/i);
  const progress = match(/^(?:progress|complete|completion|прогресс|готовность|выполнено)(?:[ _,-]*(?:percent|pct|%))?$/i);
  const other = columns.filter(c => c !== start && c !== end && c !== progress);
  const task = match(/^(?:task|activity|job|name|title|задача|работа|этап|название|наименование)(?:[ _-]*name)?$/i)
    ?? other.find(c => !isDateColumn(c) && !isNumericColumn(c))
    ?? other.find(c => !isDateColumn(c))
    ?? other[0] ?? columns[0];
  const remaining = columns.filter(c => c !== task && c !== progress && c !== start && c !== end);
  const takeDate = () => {
    const date = remaining.find(c => isDateColumn(c)) ?? remaining[0];
    if (date) remaining.splice(remaining.indexOf(date), 1);
    return date;
  };
  const from = start ?? takeDate() ?? end;
  const to = end ?? takeDate() ?? from;
  return {
    x: task?.id ?? "",
    y: from && to ? [from.id, to.id] : [],
    ganttProgress: progress !== task && progress && isNumericColumn(progress) ? progress.id : undefined,
  };
}
