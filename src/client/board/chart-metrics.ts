import {
  chartAggregateLabels, chartFormula, hasChartAggregation, metricAggregate, metricSource,
} from "../../shared/chart-aggregates";
import { CHART_SERIES_COLOR_KEY_LIMIT, isCalendarHeatmap } from "../../shared/chart-appearance";
import { isNumericColumn } from "../../shared/column-types";
import type { ChartAggregate, ChartFormula, ChartSpec, Column } from "../../shared/types";

export const chartAggregateOptions = Object.entries(chartAggregateLabels).map(([value, label]) => ({ value, label }));

/** Projected count fields and calculated metrics belong to the value axis only.
 * The editor must keep binding filters and expressions to the input schema. */
export function chartInputColumns(spec: ChartSpec, columns: Column[]) {
  if (!hasChartAggregation(spec)) return columns;
  return columns.filter(c => !chartFormula(spec, c.id) && metricSource(spec, c.id) === c.id).map(c =>
    "chartSourceType" in c && typeof c.chartSourceType === "string"
      ? { ...c, type: c.chartSourceType }
      : c,
  );
}

export function quickAggregate(column: Column): ChartAggregate {
  return isNumericColumn(column) ? "sum" : "count";
}

// Keep the row's appearance when replacing its input. Series keys are
// [metric, breakdown, value] tuples, including for a single-colour series.
function moveMetricStyle(spec: ChartSpec, from: string, to?: string): Partial<ChartSpec> {
  const virtual = !to || !!chartFormula(spec, from) || metricSource(spec, from) !== from;
  const prefix = "[" + JSON.stringify(from) + ",";
  const target = to && "[" + JSON.stringify(to) + ",";
  function seriesKey(key: string) {
    // Drop settings left by an earlier series in the destination slot.
    if (target && key.startsWith(target)) return;
    if (!key.startsWith(prefix)) return key;
    if (!target) return;
    const changed = target + key.slice(prefix.length);
    if (changed.length <= CHART_SERIES_COLOR_KEY_LIMIT) return changed;
  }
  function rename<T>(record: Record<string, T>, key: (id: string) => string | undefined) {
    const entries = Object.entries(record).flatMap(([id, value]) => {
      const next = key(id);
      return next ? [[next, value] as const] : [];
    });
    return Object.fromEntries(entries);
  }
  const metricKey = (id: string) => id === from ? to : id === to ? undefined : id;
  return {
    ...(spec.metricNames && { metricNames: rename(spec.metricNames, metricKey) }),
    ...(spec.metricStyles && { metricStyles: rename(spec.metricStyles, metricKey) }),
    ...(spec.metricAxes && { metricAxes: rename(spec.metricAxes, metricKey) }),
    ...(spec.seriesColors && { seriesColors: rename(spec.seriesColors, seriesKey) }),
    ...(spec.seriesStyles && { seriesStyles: rename(spec.seriesStyles, seriesKey) }),
    ...(spec.markRules && { markRules: spec.markRules.flatMap(rule => {
      const key = rule.seriesKey && seriesKey(rule.seriesKey);
      if (rule.seriesKey && !key) return [];
      const { when } = rule;
      if (virtual && when.field === "column" && when.columnId === from)
        return to ? [{ ...rule, seriesKey: key, when: { ...when, columnId: to } }] : [];
      return [{ ...rule, seriesKey: key }];
    }) }),
    ...(virtual && spec.labelColumn === from && { labelColumn: to }),
  };
}

/** Add or replace in one update so a new metric is never drawn ungrouped. */
export function selectMetricColumn(spec: ChartSpec, column: string, replacing?: string): Partial<ChartSpec> {
  if (replacing && metricSource(spec, replacing) === column) return {};
  const id = spec.y.includes(column) ? "metric:" + crypto.randomUUID() : column;
  return {
    countRows: undefined,
    y: replacing ? spec.y.map(old => old === replacing ? id : old) : [...spec.y, id],
    ...(replacing && moveMetricStyle(spec, replacing, id)),
    ...(id !== column && { analysis: {
      ...spec.analysis, metricSources: { ...spec.analysis?.metricSources, [id]: column },
    } }),
  };
}

/** Apply defaults on insertion only. Opening a saved raw chart must never
 * regroup it. Once grouped, all metrics have the same X / series grain. */
export function withMetricSelection(before: ChartSpec, next: ChartSpec, columns: Column[]): ChartSpec {
  if (next.y === before.y || next.kind === "histogram" || next.kind === "gantt") return next;
  const methods: Record<string, ChartAggregate> = {};
  const formulas: Record<string, ChartFormula> = {};
  const sources: Record<string, string> = {};
  const direct = new Set(next.y);
  for (const id of before.y) {
    if (!direct.has(id) && (chartFormula(before, id) || metricSource(before, id) !== id))
      next = { ...next, ...moveMetricStyle(next, id) };
  }
  for (const id of next.y) {
    const formula = chartFormula(next, id);
    if (formula) {
      formulas[id] = formula;
      continue;
    }
    const source = metricSource(next, id);
    const column = columns.find(c => c.id === source);
    const method = !before.y.includes(id) && column
      ? quickAggregate(column)
      : metricAggregate(before, id);
    // If the original series was removed, promote one remaining series so
    // the column can go back to displaying unaggregated values.
    if (source !== id && !direct.has(source)) {
      direct.add(source);
      next = { ...next, ...moveMetricStyle(next, id, source), y: next.y.map(key => key === id ? source : key) };
      if (method) methods[source] = method;
    } else {
      if (source !== id) sources[id] = source;
      if (method) methods[id] = method;
    }
  }
  if (next.metricNames) {
    const names = Object.entries(next.metricNames).filter(([id]) => next.y.includes(id));
    next = { ...next, metricNames: names.length ? Object.fromEntries(names) : undefined };
  }
  const grouped = !!(Object.keys(methods).length || Object.keys(formulas).length);
  if (!grouped && !next.analysis) return next;
  return {
    ...next,
    analysis: {
      ...next.analysis,
      aggregate: undefined,
      metricAggregates: Object.keys(methods).length ? methods : undefined,
      metricSources: Object.keys(sources).length ? sources : undefined,
      formulas: Object.keys(formulas).length ? formulas : undefined,
    },
  };
}

export function withChartFormula(spec: ChartSpec, formula: ChartFormula, replacing?: string): Partial<ChartSpec> {
  const editing = replacing && chartFormula(spec, replacing);
  const id = replacing && editing ? replacing : "calc:" + crypto.randomUUID();
  const y = replacing ? spec.y.map(old => old === replacing ? id : old) : [...spec.y, id];
  return {
    countRows: undefined,
    ...(replacing && !editing && moveMetricStyle(spec, replacing, id)),
    y: editing ? spec.y : isCalendarHeatmap(spec) ? [id] : y,
    analysis: {
      ...spec.analysis,
      formulas: { ...spec.analysis?.formulas, [id]: formula },
    },
  };
}
