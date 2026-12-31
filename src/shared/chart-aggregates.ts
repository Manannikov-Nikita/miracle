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

/** Dormant settings for fields removed from Y must not group a raw chart. */
export function hasChartAggregation(spec: Spec): boolean {
  const analysis = spec.analysis;
  return usesMetrics(spec) && !!analysis && (!!analysis.aggregate || spec.y.some(id =>
    setting(analysis.metricAggregates, id) || setting(analysis.formulas, id),
  ));
}

export function metricAggregate(spec: Spec, id: string): ChartAggregate | undefined {
  if (!spec.y.includes(id) || chartFormula(spec, id) || !hasChartAggregation(spec)) return;
  return setting(spec.analysis?.metricAggregates, id) ?? spec.analysis?.aggregate ?? "sum";
}

/** Preserve source indexes. Each formula adds one numeric output column.
 * A row count must not inherit currency, dates or other source formatting. */
export function chartMetricColumns(spec: Spec, columns: TableViewColumn[]): TableViewColumn[] {
  if (!hasChartAggregation(spec)) return columns;
  const output = columns.map(column => metricAggregate(spec, column.id) === "count"
    ? { ...column, chartSourceType: column.chartSourceType ?? column.type, type: "UInt64", options: {} }
    : column);
  for (const id of new Set(spec.y)) {
    const formula = chartFormula(spec, id);
    if (formula && !columns.some(column => column.id === id))
      output.push({ id, sourceId: id, name: formula.name, type: "Decimal", options: {} });
  }
  return output;
}
