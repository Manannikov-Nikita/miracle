import { chartFormula, hasChartAggregation, metricAggregate } from "../../shared/chart-aggregates";
import { isNumericColumn } from "../../shared/column-types";
import type { ChartAggregate, ChartFormula, ChartSpec, Column } from "../../shared/types";

export const chartAggregateOptions = [
  { value: "sum", label: "Сумма" },
  { value: "avg", label: "Среднее" },
  { value: "min", label: "Минимум" },
  { value: "max", label: "Максимум" },
  { value: "median", label: "Медиана" },
  { value: "count", label: "Количество" },
];

/** Projected count fields and calculated metrics belong to the value axis only.
 * The editor must keep binding filters and expressions to the input schema. */
export function chartInputColumns(spec: ChartSpec, columns: Column[]) {
  if (!hasChartAggregation(spec)) return columns;
  return columns.filter(c => !chartFormula(spec, c.id)).map(c =>
    "chartSourceType" in c && typeof c.chartSourceType === "string"
      ? { ...c, type: c.chartSourceType }
      : c,
  );
}

export function quickAggregate(column: Column): ChartAggregate {
  return isNumericColumn(column) ? "sum" : "count";
}

/** Apply defaults on insertion only. Opening a saved raw chart must never
 * regroup it. Once grouped, all metrics have the same X / series grain. */
export function withMetricSelection(before: ChartSpec, next: ChartSpec, columns: Column[]): ChartSpec {
  if (next.y === before.y || next.kind === "histogram" || next.kind === "gantt") return next;
  const methods: Record<string, ChartAggregate> = {};
  const formulas: Record<string, ChartFormula> = {};
  for (const id of next.y) {
    const formula = chartFormula(next, id);
    if (formula) {
      formulas[id] = formula;
      continue;
    }
    const column = columns.find(c => c.id === id);
    const method = !before.y.includes(id) && column
      ? quickAggregate(column)
      : metricAggregate(before, id);
    if (method) methods[id] = method;
  }
  const grouped = !!(Object.keys(methods).length || Object.keys(formulas).length);
  if (!grouped && !next.analysis) return next;
  return {
    ...next,
    ...(next.labelColumn && chartFormula(before, next.labelColumn) && !next.y.includes(next.labelColumn)
      ? { labelColumn: undefined } : {}),
    analysis: {
      ...next.analysis,
      aggregate: undefined,
      metricAggregates: Object.keys(methods).length ? methods : undefined,
      formulas: Object.keys(formulas).length ? formulas : undefined,
    },
  };
}

export function withChartFormula(
  spec: ChartSpec, formula: ChartFormula, id: string, single: boolean,
): Partial<ChartSpec> {
  return {
    countRows: undefined,
    y: single ? [id] : spec.y.includes(id) ? spec.y : [...spec.y, id],
    analysis: {
      ...spec.analysis,
      formulas: { ...spec.analysis?.formulas, [id]: formula },
    },
  };
}
