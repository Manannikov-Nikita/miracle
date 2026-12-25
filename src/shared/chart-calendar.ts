import { CHART_POINT_LIMIT } from "./chart-appearance.js";
import { dateValue } from "./date-values.js";
import type { Cell } from "./types.js";

/** Normalize one calendar's dates to UTC and limit the span, including gaps. */
export function calendarDayReader() {
  const dayNs = 86_400_000_000_000n;
  let first = Infinity;
  let last = -Infinity;
  return (value: Cell | undefined) => {
    const instant = dateValue(value);
    if (instant === undefined)
      throw new Error(
        "Для календаря в каждой строке по оси X нужна корректная дата. Проверьте пропуски и формат дат.",
      );
    // BigInt division truncates toward zero, even one nanosecond before midnight.
    const day = Number(instant / dayNs) - Number(instant % dayNs < 0n);
    first = Math.min(first, day);
    last = Math.max(last, day);
    if (last - first + 1 > CHART_POINT_LIMIT)
      throw new Error(
        "Календарь ограничен 5 000 днями с учётом пропусков. Сократите период.",
      );
    const iso = new Date(day * 86_400_000).toISOString();
    if (iso.startsWith("-") || iso.startsWith("+"))
      throw new Error("Для календаря нужен год от 0000 до 9999 по UTC.");
    return iso.slice(0, 10);
  };
}
