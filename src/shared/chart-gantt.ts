import { dateValue } from "./date-values.js";
import { decimal } from "./tableModel.js";
import type { Cell } from "./types.js";

const day = 86_400_000_000_000n;
const millisecond = 1_000_000n;
const millis = (value: bigint) =>
  Number(value / millisecond) + Number(value % millisecond) / 1e6;
const missing = (value: Cell | undefined) =>
  value == null || (typeof value === "string" && !value.trim());

export interface GanttInterval {
  start: number;
  end: number;
  progress?: number;
}

/** Calendar end dates include the entire final day. A timestamp is the
 * exact endpoint, so two equal timestamps describe a milestone. */
export function ganttInterval(
  first: Cell | undefined,
  last: Cell | undefined,
  progress?: Cell,
): GanttInterval | undefined {
  if (missing(first) || missing(last)) return;
  const start = dateValue(first);
  const finish = dateValue(last);
  if (start === undefined || finish === undefined)
    throw new Error(`Проверьте дату ${start === undefined ? "начала" : "окончания"} задачи. Например, 2026-03-21 или 2026-03-21 12:00.`);
  // Every time accepted by dateValue includes a colon, even without seconds.
  const calendarEnd = typeof last === "string" && !last.includes(":");
  const end = calendarEnd ? finish + day : finish;
  if (end < start || (calendarEnd && end === start))
    throw new Error("Дата окончания задачи раньше даты начала.");
  const interval = { start: millis(start), end: millis(end) };
  if (missing(progress)) return interval;
  const value = decimal(progress);
  if (!value || value.lt(0) || value.gt(100))
    throw new Error("Укажите прогресс задачи числом от 0 до 100 %.");
  return { ...interval, progress: value.toNumber() };
}
