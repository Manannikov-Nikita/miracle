import { supportsChartStacking } from "../../../shared/chart-appearance";
import type { ChartSpec } from "../../../shared/types";
import { formatAxisNumber } from "../chart-number";
import type { ChartPointDisplay, ChartSeriesItem } from "../model";

export function isPercentStack(spec: ChartSpec) {
  return Boolean(
    spec.stacked &&
    spec.stackMode === "percent" &&
    spec.series &&
    (spec.kind === "histogram" || supportsChartStacking(spec.kind)),
  );
}

function stackMetric(item: ChartSeriesItem, spec: ChartSpec) {
  if (spec.kind === "histogram") return spec.x;
  return item.metricId ?? (spec.y.length === 1 ? spec.y[0] : item.name);
}

interface Magnitude {
  scale: number;
  sum: number;
}

/** Sum in units of the largest term so finite, extreme values stay comparable. */
function addMagnitude(total: Magnitude, amount: number) {
  if (amount > total.scale) {
    total.sum *= total.scale / amount;
    total.scale = amount;
  }
  total.sum += amount / total.scale;
}

/** Called after legend filtering. Keep source values and rule matches intact. */
export function visibleStackData(series: ChartSeriesItem[], spec: ChartSpec) {
  if (!isPercentStack(spec)) return { series, spec };
  type Bucket = { positive?: Magnitude; negative?: Magnitude };
  const metrics = new Map<string, Map<string, Bucket>>();
  let positive = false;
  let negative = false;
  const columns = series.map((item) => {
    const key = stackMetric(item, spec);
    let metric = metrics.get(key);
    if (!metric) {
      metric = new Map<string, Bucket>();
      metrics.set(key, metric);
    }
    for (const [category, value] of item.data) {
      if (value === null || value === 0) continue;
      const x = String(category);
      let bucket = metric.get(x);
      if (!bucket) {
        bucket = {};
        metric.set(x, bucket);
      }
      const sign = value > 0 ? "positive" : "negative";
      if (value > 0) positive = true;
      else negative = true;
      const total = (bucket[sign] ??= { scale: 0, sum: 0 });
      addMagnitude(total, Math.abs(value));
    }
    return metric;
  });
  const histogram = spec.kind === "histogram";
  const side = histogram ? "frequency" : "left";
  const percent: ChartSpec = {
    ...spec,
    ...(!histogram && { numberFormat: "percent", showTotals: false }),
    axisSettings: {
      ...spec.axisSettings,
      [side]: {
        min: negative ? -1 : 0,
        max: positive || !negative ? 1 : 0,
        decimals: spec.axisSettings?.[side]?.decimals,
        numberFormat: "percent",
      },
    },
  };
  const normalized = series.map((item, index) => {
    const displayData: ChartPointDisplay[] = [];
    const data: ChartSeriesItem["data"] = item.data.map(
      ([category, value], i) => {
        const key = String(category);
        const bucket = columns[index].get(key);
        const original = item.displayData?.[i];
        // Zero in a non-empty stack is 0%. All-zero stacks have no defined share.
        let share: number | null = null;
        if (value !== null && bucket) {
          const total = value < 0 ? bucket.negative : bucket.positive;
          share = total ? value / total.scale / total.sum : 0;
        }
        const label =
          share === null ? "—" : formatAxisNumber(share, percent, side);
        displayData.push({
          ...original,
          x: original?.x ?? item.categoryLabels?.[key] ?? key,
          value: label,
          tooltip:
            value === null
              ? "—"
              : `${label} · ${original?.value ?? formatAxisNumber(value, spec, side)}`,
        });
        return [category, share];
      },
    );
    return { ...item, data, displayData };
  });
  return { series: normalized, spec: percent };
}

interface Segment {
  base: number;
  end: number;
  outer: boolean;
  oppositeBase: number;
}

/** Sparse accumulators, one per visible metric/category and independent per sign. */
export function cartesianStacks(
  series: ChartSeriesItem[],
  spec: ChartSpec,
  unit: number,
) {
  const percent = isPercentStack(spec);
  const metricIds = series.map((item) => stackMetric(item, spec));
  const visible = new Set(metricIds);
  const ordered = new Set([
    ...spec.y.filter((id) => visible.has(id)),
    ...metricIds,
  ]);
  const laneByMetric = new Map([...ordered].map((id, lane) => [id, lane]));
  const columnsByMetric = new Map<
    string,
    Map<string, { net: number; positive?: Segment; negative?: Segment }>
  >();
  const segments = series.map((item, index) => {
    const id = metricIds[index];
    let columns = columnsByMetric.get(id);
    if (!columns) {
      columns = new Map();
      columnsByMetric.set(id, columns);
    }
    return item.data.map(([category, value]) => {
      const key = String(category);
      const segment: Segment = {
        base: 0,
        end: 0,
        outer: false,
        oppositeBase: 0,
      };
      if (value === null) return segment;
      let column = columns.get(key);
      if (!column) {
        column = { net: 0 };
        columns.set(key, column);
      }
      const sign = value < 0 ? "negative" : "positive";
      const previous = column[sign];
      const amount = value / unit;
      column.net += amount;
      segment.base = previous?.end ?? 0;
      segment.end = segment.base + amount;
      // Round-off from many shares must not clip the outer segment.
      if (percent) segment.end = Math.max(-1, Math.min(1, segment.end));
      segment.oppositeBase =
        column[value < 0 ? "positive" : "negative"]?.end ?? 0;
      if (value !== 0) {
        if (previous) previous.outer = false;
        segment.outer = true;
        column[sign] = segment;
      }
      return segment;
    });
  });

  const totals = [];
  if (spec.kind === "bar" && spec.showTotals !== false) {
    for (const [metricId, columns] of columnsByMetric) {
      for (const [category, column] of columns) {
        const value = column.net * unit;
        // The label must fit Float64; its signed extent can stay in normalized units.
        if (Number.isFinite(value))
          totals.push({
            metricId,
            category,
            value,
            extent: column[column.net < 0 ? "negative" : "positive"]?.end ?? 0,
          });
      }
    }
  }
  return { segments, laneByMetric, metricIds, totals };
}
