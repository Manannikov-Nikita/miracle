import type { TableViewColumn } from "./tableTypes.js";
import type { ChartAggregate, ChartFormula, ChartSpec } from "./types.js";

type Spec = Pick<ChartSpec, "kind" | "y" | "countRows" | "analysis">;

function usesMetrics(spec: Spec) {
  return spec.kind !== "histogram" && spec.kind !== "gantt" &&
    (!spec.countRows || spec.kind === "scatter");
}

function setting<T>(record: Record<string, T> | undefined, id: string) {
  return record && Object.hasOwn(record, id) ? record[id] : undefined;
}

export function chartFormula(spec: Spec, id: string): ChartFormula | undefined {
  if (usesMetrics(spec) && spec.y.includes(id)) return setting(spec.analysis?.formulas, id);
}

/** A second series for the same column owns its own aggregate and style. */
export function metricSource(spec: Spec, id: string): string {
  const sources = spec.analysis?.metricSources;
  return sources && usesMetrics(spec) && spec.y.includes(id) ? setting(sources, id) ?? id : id;
}

export const chartAggregateLabels: Record<ChartAggregate, string> = {
  sum: "Сумма", avg: "Среднее", min: "Минимум", max: "Максимум", median: "Медиана", count: "Количество",
};

/** Dormant settings for fields removed from Y must not group a raw chart. */
export function hasChartAggregation(spec: Spec): boolean {
  const analysis = spec.analysis;
  return usesMetrics(spec) && !!analysis && (!!analysis.aggregate || spec.y.some(id =>
    setting(analysis.metricAggregates, id) || setting(analysis.formulas, id) || setting(analysis.metricSources, id),
  ));
}

export function metricAggregate(spec: Spec, id: string): ChartAggregate | undefined {
  if (!spec.y.includes(id) || chartFormula(spec, id) || !hasChartAggregation(spec)) return;
  return setting(spec.analysis?.metricAggregates, id) ?? spec.analysis?.aggregate ?? "sum";
}

/** Preserve source indexes. Formulas and repeated metrics add output columns.
 * A row count must not inherit currency, dates or other source formatting. */
export function chartMetricColumns(spec: Spec, columns: TableViewColumn[]): TableViewColumn[] {
  if (!hasChartAggregation(spec)) return columns;
  const output = columns.map(column => {
    if (metricAggregate(spec, column.id) !== "count" || metricSource(spec, column.id) !== column.id)
      return column;
    return { ...column, chartSourceType: column.chartSourceType ?? column.type, type: "UInt64", options: {} };
  });
  for (const id of new Set(spec.y)) {
    if (columns.some(column => column.id === id)) continue;
    const formula = chartFormula(spec, id);
    if (formula) {
      output.push({ id, sourceId: id, name: formula.name, type: "Decimal", options: {} });
      continue;
    }
    const sourceId = metricSource(spec, id);
    const source = columns.find(column => column.id === sourceId);
    const method = metricAggregate(spec, id);
    if (source && method) output.push({
      ...source, id, name: chartAggregateLabels[method] + " · " + source.name,
      ...(method === "count" && { type: "UInt64", options: {} }),
    });
  }
  return output;
}
