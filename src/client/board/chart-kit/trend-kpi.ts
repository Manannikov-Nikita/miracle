import { formatAxisNumber, resolvedChartFormat } from "../chart-number";
import type { ChartSeriesItem } from "../model";
import type { ChartPlotProps } from "./plot-types";

type Summary = {
  value: string;
  period: string;
  change?: string;
  note?: string;
  tone?: "positive" | "negative" | "neutral";
};

const percentage = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 });
const tiny = new Intl.NumberFormat("ru-RU", {
  maximumSignificantDigits: 2,
  notation: "scientific",
});
const formatChange = (amount: number) =>
  (amount > 0 && amount < 0.01 ? tiny : percentage).format(amount);
const deltaSign = (value: number) => (value > 0 ? "+" : value < 0 ? "−" : "");

// Use the shared category axis, even when this particular group has no
// observation in the current or comparison period. Never scan past a gap.
export function trendKpi(
  item: ChartSeriesItem,
  spec: ChartPlotProps["spec"],
  columns: ChartPlotProps["columns"],
): Summary {
  const {
    comparison = "previous",
    delta = "relative",
    direction = "up",
  } = spec.kpi ?? {};
  const indexByKey = new Map<string, number>();
  item.data.forEach(([key], i) => {
    const id = String(key);
    indexByKey.set(id, indexByKey.has(id) ? -1 : i);
  });
  const categories = item.xCategories ?? Array.from(indexByKey.keys());
  const at = (index: number) => {
    const key =
      categories[spec.sort === "desc" ? categories.length - 1 - index : index];
    const i = indexByKey.get(key);
    const display = i === undefined ? undefined : item.displayData?.[i];
    return {
      period: display?.x ?? item.categoryLabels?.[key] ?? key,
      duplicate: i === -1,
      value: i === undefined ? null : (item.data[i]?.[1] ?? null),
      formatted: display?.value,
    };
  };
  const current = at(categories.length - 1);
  const base =
    categories.length > 1 && comparison !== "none"
      ? at(comparison === "first" ? 0 : categories.length - 2)
      : undefined;
  const period = base
    ? base.period + " → " + current.period
    : (current.period ?? "");
  const metric = item.metricId ? { ...spec, y: [item.metricId] } : spec;
  const number = (value: number) =>
    formatAxisNumber(value, metric, "left", columns);
  const value =
    current.value === null ? "—" : (current.formatted ?? number(current.value));
  const summary = { value, period };
  if (current.duplicate || base?.duplicate)
    return { ...summary, note: "Несколько значений за период" };
  if (current.value === null) return { ...summary, note: "Нет значения" };
  if (comparison === "none") return summary;
  if (!base) return { ...summary, note: "Нет периода для сравнения" };
  if (base.value === null)
    return { ...summary, note: "Нет базы для сравнения" };

  const difference = current.value - base.value;
  const sign = deltaSign(difference);
  const tone =
    direction === "neutral" || !difference
      ? "neutral"
      : (direction === "up") === difference > 0
        ? "positive"
        : "negative";
  const parts: string[] = [];
  let note: string | undefined;
  if (delta !== "absolute") {
    if (base.value === 0) note = "База равна нулю";
    else {
      const ratio = Number.isFinite(difference)
        ? difference / Math.abs(base.value)
        : current.value / Math.abs(base.value) - Math.sign(base.value);
      const percent = Math.abs(ratio) * 100;
      if (Number.isFinite(percent))
        parts.push(sign + formatChange(percent) + "%");
      else note = "Изменение вне диапазона";
    }
  }
  if (delta !== "relative") {
    const format = resolvedChartFormat(metric, "left", columns);
    const points = format === "percent" || format === "percent100";
    const amount = Math.abs(difference) * (format === "percent" ? 100 : 1);
    if (!Number.isFinite(amount)) note = "Изменение вне диапазона";
    else
      parts.push(
        sign + (points ? formatChange(amount) + " п.п." : number(amount)),
      );
  }
  return { ...summary, change: parts.join(" · ") || undefined, tone, note };
}
