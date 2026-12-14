import { hasChartLabels } from "./point-appearance";
import { isPercentStack } from "./cartesian-stacks";
import { axisMagnitude, numericAxis } from "./numeric-axis";
import { xLabelLayout } from "./x-axis-labels";
import type { ChartSpec } from "../../../shared/types";
import type { HistogramBin } from "../histogram-bins";
import {
  formatAxisNumber,
  formatChartNumber,
  resolvedChartFormat,
} from "../chart-number";
import type { ChartPlotProps } from "./plot-types";

/** Keep the reference's 4px corners and flat crown as bins narrow on the board. */
export function binPath(
  x: number,
  y: number,
  width: number,
  height: number,
  outer = true,
) {
  const r = outer ? Math.min(4, width / 5, height) : 0;
  const right = x + width,
    bottom = y + height;
  if (!r) return `M${x},${bottom}V${y}H${right}V${bottom}Z`;
  return `M${x},${bottom}V${y + r}A${r},${r} 0 0 1 ${x + r},${y}H${right - r}A${r},${r} 0 0 1 ${right},${y + r}V${bottom}Z`;
}

function boundaryLabels(
  values: number[],
  format: ChartSpec["numberFormat"],
  spec?: ChartSpec,
  columns?: ChartPlotProps["columns"],
) {
  const text = values.map((v) => {
    if (
      !spec?.axisSettings?.x &&
      format === "auto" &&
      v !== 0 &&
      (Math.abs(v) < 1e-6 || Math.abs(v) >= 1e12)
    )
      return v
        .toExponential(2)
        .replace(/\.?0+e/, "e")
        .replace("e+", "e");
    return spec
      ? formatAxisNumber(v, spec, "x", columns)
      : formatChartNumber(v, format);
  });
  // A rounded label must not turn a nonzero measurement into zero, or
  // collapse two distinct edges into a single number in a range.
  if (
    new Set(text).size === values.length &&
    values.every(
      (v, i) =>
        !v ||
        (!/^[−-]?0(?:[,.]0+)?\s*%?$/.test(text[i]) && !text[i].includes("∞")),
    )
  )
    return text;
  return values.map(
    (v) =>
      new Intl.NumberFormat("ru-RU", {
        style: format === "percent" ? "percent" : "decimal",
        maximumSignificantDigits: 17,
        notation:
          Math.abs(v) >= 1e12 || (v !== 0 && Math.abs(v) < 1e-6)
            ? "scientific"
            : "standard",
      }).format(v) + (format === "percent100" ? "%" : ""),
  );
}
export function histogramRange(
  bin: HistogramBin,
  last: boolean,
  format: ChartSpec["numberFormat"],
  spec?: ChartSpec,
  columns?: ChartPlotProps["columns"],
) {
  if (bin.lower === bin.upper)
    return `= ${boundaryLabels([bin.lower], format, spec, columns)[0]}`;
  const [low, high] = boundaryLabels(
    [bin.lower, bin.upper],
    format,
    spec,
    columns,
  );
  return `[${low}; ${high}${last ? "]" : ")"}`;
}

export function histogramGeometry(
  {
    spec,
    series,
    columns: source,
  }: Pick<ChartPlotProps, "spec" | "series"> &
    Partial<Pick<ChartPlotProps, "columns">>,
  width: number,
  height: number,
) {
  const bins = series[0]?.histogramBins ?? [];
  const showX = spec.showXAxis !== false,
    showY = spec.showYAxis !== false;
  const xLabels = xLabelLayout(spec, width, height);
  const left = Math.max(
    showY ? Math.min(62, width * 0.24) : 8,
    xLabels.leftInset,
  );
  const right = Math.max(left + 1, width - 12);
  const settings = spec.axisSettings?.x,
    frequency = spec.axisSettings?.frequency;
  const manual = [settings, frequency].some(
    (cfg) =>
      cfg?.min !== undefined ||
      cfg?.max !== undefined ||
      cfg?.step !== undefined,
  );
  const top =
      (manual ? 14 : 0) + (hasChartLabels(series, spec.showLabels) ? 19 : 9),
    bottom = Math.max(top + 1, height - (showX ? 33 : 9) - xLabels.extraHeight);
  const min = bins[0]?.lower ?? 0,
    max = bins.at(-1)?.upper ?? 1;
  const constant = bins.length > 0 && max === min;
  const unit = axisMagnitude(min, max, settings);
  const x = numericAxis(
    min / unit,
    max / unit,
    [left, right],
    Math.max(2, Math.min(8, Math.floor((right - left) / 78))),
    settings,
    unit,
    false,
  );
  const autoCenter =
    constant && settings?.min === undefined && settings?.max === undefined;
  const mid = autoCenter ? (left + right) / 2 : x.scale(min);
  const singleWidth = Math.min(90, (right - left) * 0.64);
  const atX = (v: number) => (autoCenter ? mid : x.scale(v));
  const stacked = !!(spec.stacked && spec.series);
  const percent = isPercentStack(spec);
  const columns = bins
    .map((bin, i) => {
      const x0 = Math.max(
          left,
          constant ? mid - singleWidth / 2 : atX(bin.lower),
        ),
        x1 = Math.min(right, constant ? mid + singleWidth / 2 : atX(bin.upper));
      const counts = series.map((s) => s.data[i]?.[1] ?? 0);
      // Shares of any nonempty bin total one, even when rounding accumulates.
      const total = percent
          ? Number(counts.some((v) => v > 0))
          : counts.reduce((sum, v) => sum + v, 0),
        peak = stacked ? total : Math.max(0, ...counts);
      return {
        bin,
        index: i,
        last: i === bins.length - 1,
        x0,
        x1,
        center: (x0 + x1) / 2,
        counts,
        total,
        peak,
      };
    })
    .filter((c) => c.x1 > c.x0 && (!constant || !x.outside(min / unit)));
  const maxY = Math.max(1, ...columns.map((c) => c.peak));
  const tickCount = Math.max(2, Math.min(7, Math.floor((bottom - top) / 35)));
  const yScale = numericAxis(0, maxY, [bottom, top], tickCount, frequency);
  const y = yScale.bounded;
  const yTicks =
    frequency?.numberFormat === "percent"
      ? yScale.ticks
      : yScale.ticks.filter(Number.isInteger);
  const xValues = autoCenter ? [min] : x.ticks;
  const labels = boundaryLabels(
    xValues,
    resolvedChartFormat(spec, "x", source),
    spec,
    source,
  );
  const xTicks = xValues.map((value, i) => ({
    value,
    label: labels[i],
    x: atX(value),
  }));
  function hit(x: number, py: number) {
    if (
      !columns.length ||
      py < top ||
      py > bottom ||
      x < columns[0].x0 ||
      x > columns[columns.length - 1].x1
    )
      return null;
    let lo = 0,
      hi = columns.length - 1;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (x < columns[mid].x1) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  }
  return {
    clipped:
      bins.length > 0 &&
      (x.outside(min / unit) ||
        x.outside(max / unit) ||
        columns.some((c) => yScale.outside(c.peak))),
    automaticStep: x.automaticStep || yScale.automaticStep,
    left,
    right,
    top,
    bottom,
    showX,
    showY,
    xLabels,
    columns,
    stacked,
    xTicks,
    yTicks,
    y,
    hit,
  };
}
