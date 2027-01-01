import { axisMagnitude, numericAxis } from "./numeric-axis";
import {
  categoryTick,
  dateTickWidth,
  labelWidth,
  xLabelLayout,
} from "./x-axis-labels";
import { formatChartDate } from "../../../shared/chart-date";
import { curveBumpX, curveMonotoneX } from "d3-shape";
import { linePathD, areaClosedD } from "./bklit/line-path";
import { computeSeriesBarWidth } from "./bklit/series-bar-layout";
import { splitSignedArea, type BandPoint } from "./stacked-area";
import { cartesianStacks } from "./cartesian-stacks";
import { formatAxisNumber, resolvedChartFormat } from "../chart-number";
import {
  metricAxis,
  composedMetricStyle,
  supportsChartStacking,
} from "../../../shared/chart-appearance";
import type { ChartPlotProps } from "./plot-types";
import type { ChartAxisSide, ChartMarkStyle } from "../../../shared/types";
import { hasPointPaint, overridesPaint } from "./point-appearance";
import { styledPathRuns } from "./styled-path";

/** Adapted from Bklit UI's series-bar-layout.ts. Allow subpixel bins on dense boards. */
export function seriesBarLayout(slot: number, count: number) {
  const gap = Math.min(4, (slot * 0.1) / count);
  const upstreamWidth = computeSeriesBarWidth({
    innerWidth: slot,
    columnWidth: slot,
    dataLength: 1,
    seriesCount: count,
    composedMaxBarSize: 38,
    composedBarGap: gap,
  });
  const width = Math.min(
    upstreamWidth,
    (slot * 0.92 - (count - 1) * gap) / count,
  );
  return { gap, width, groupWidth: count * width + (count - 1) * gap };
}

interface Point extends BandPoint {
  display?: string;
  label?: string;
  tooltip?: string;
  color: string;
  style?: ChartMarkStyle;
  keepMarker: boolean;
  outer: boolean;
}

export function cartesianGeometry(
  {
    series,
    spec,
    colors,
    columns,
  }: Pick<ChartPlotProps, "series" | "spec" | "colors"> &
    Partial<Pick<ChartPlotProps, "columns">>,
  width: number,
  height: number,
) {
  const horizontal = spec.kind === "bar" && spec.orientation === "horizontal";
  const showX = spec.showXAxis !== false;
  const sideOf = (metricId?: string) => metricAxis(spec, metricId ?? spec.y[0]);
  const assigned = new Set(series.map((s) => sideOf(s.metricId)));
  const composed = spec.kind === "composed";
  const showY = composed
    ? assigned.has("left") &&
      (spec.composedAxes?.left?.visible ?? spec.showYAxis ?? true)
    : spec.showYAxis !== false;
  const showRightY =
    composed &&
    assigned.has("right") &&
    (spec.composedAxes?.right?.visible ?? spec.showYAxis ?? true);
  const labels = new Map<string, string>();
  const categories = new Map<string, number>();
  const categoryLists = new Set(series.map((item) => item.xCategories));
  for (const list of categoryLists)
    for (const x of list ?? [])
      if (!categories.has(x)) categories.set(x, categories.size);
  // Normalize before summing: even two finite same-sign Float64 values can overflow.
  const bounds = {
    left: { unit: 1, magnitude: 0, min: 0, max: 0 },
    right: { unit: 1, magnitude: 0, min: 0, max: 0 },
  };
  for (const item of series) {
    const bound = bounds[sideOf(item.metricId)];
    for (const [, value] of item.data)
      if (value !== null)
        bound.magnitude = Math.max(bound.magnitude, Math.abs(value));
  }
  for (const side of ["left", "right"] as const) {
    const bound = bounds[side];
    bound.unit = axisMagnitude(0, bound.magnitude, spec.axisSettings?.[side]);
  }
  const stacked =
    supportsChartStacking(spec.kind) && Boolean(spec.stacked && spec.series);
  const stacks = stacked
    ? cartesianStacks(series, spec, bounds.left.unit)
    : undefined;
  const formats = {
    left: resolvedChartFormat(spec, "left", columns),
    right: resolvedChartFormat(spec, "right", columns),
  };
  const marks = series.map((s, i) => {
    const style =
      spec.kind === "composed"
        ? composedMetricStyle(spec, s.metricId ?? spec.y[0])
        : spec.kind;
    const side = sideOf(s.metricId);
    const bound = bounds[side];
    const seriesColor = s.seriesStyle?.color ?? colors[i];
    const points: Point[] = s.data.map(([raw, value], index) => {
      const key = String(raw);
      if (!categories.has(key)) categories.set(key, categories.size);
      const display = s.displayData?.[index];
      const pointStyle = s.pointStyles?.[index];
      const style = pointStyle ?? s.seriesStyle;
      labels.set(key, display?.x ?? s.categoryLabels?.[key] ?? key);
      const segment = stacks?.segments[i][index];
      const end = segment?.end ?? (value ?? 0) / bound.unit;
      bound.min = Math.min(bound.min, end);
      bound.max = Math.max(bound.max, end);
      return {
        base: segment?.base ?? 0,
        oppositeBase: segment?.oppositeBase ?? 0,
        end,
        outer: segment?.outer ?? (value !== null && value !== 0),
        category: categories.get(key)!,
        value,
        display: display?.value,
        label: display?.label,
        tooltip: display?.tooltip,
        style,
        color: style?.color ?? display?.color ?? seriesColor,
        keepMarker:
          !!display?.color || overridesPaint(pointStyle, s.seriesStyle),
      };
    });
    if (style !== "bar") points.sort((a, b) => a.category - b.category);
    return {
      points,
      style,
      side,
      numberFormat: formats[side],
      name: s.caption ?? s.name,
      key: s.colorKey ?? String(i),
      seriesIndex: i,
      metricId: stacks?.metricIds[i] ?? s.metricId,
      color: seriesColor,
      seriesStyle: s.seriesStyle,
    };
  });
  const hasLabels = marks.some((mark) =>
    mark.points.some(
      (p) => p.value !== null && p.label !== "" && (p.style?.showLabel ?? spec.showLabels),
    ),
  );
  const outside =
    hasLabels &&
    !(
      spec.kind === "bar" &&
      (spec.labelPosition === "inside" ||
        (stacked && spec.labelPosition !== "outside"))
    );
  let before = 0;
  let after = 0;
  if (horizontal && outside) {
    for (const mark of marks) {
      for (const point of mark.points) {
        if (
          point.value === null ||
          point.label === "" ||
          !(point.style?.showLabel ?? spec.showLabels)
        )
          continue;
        const text = point.label ?? point.display ?? formatAxisNumber(point.value, spec);
        const space = Math.min(width * 0.14, text.length * 7) + 6;
        if (point.value < 0) before = Math.max(before, space);
        else after = Math.max(after, space);
      }
    }
  }
  const totals = (stacks?.totals ?? []).map((total) => ({
    ...total,
    label: formatAxisNumber(total.value, spec, "left", columns),
  }));
  const hasTopTotal = totals.some((t) => t.value >= 0);
  const hasBottomTotal = totals.some((t) => t.value < 0);
  if (horizontal) {
    for (const t of totals) {
      const space = Math.min(width * 0.14, t.label.length * 7) + 6;
      if (t.value < 0) before = Math.max(before, space);
      else after = Math.max(after, space);
    }
  }
  const axisWidth = (side: ChartAxisSide) => {
    const settings = spec.axisSettings?.[side];
    if (!settings?.unit && !settings?.scale && !settings?.decimals) return 58;
    const sample = formatAxisNumber(
      settings?.max ?? bounds[side].magnitude,
      spec,
      side,
      columns,
    );
    return Math.max(58, sample.length * 6.4 + 24);
  };
  const categoryNames = [...categories.keys()].map(
    (x) => labels.get(x) ?? series[0]?.categoryLabels?.[x] ?? x,
  );
  const categoryTicks = spec.categoryDateFormat
    ? categoryNames.map((name) =>
        formatChartDate(name, spec.categoryDateFormat),
      )
    : categoryNames;
  const xLabels = xLabelLayout(
    spec,
    width,
    height,
    horizontal ? undefined : categoryTicks,
  );
  const dateWidth =
    horizontal && showY ? dateTickWidth(spec, categoryTicks) : 0;
  const compactAxisLeft = showY
    ? Math.max(
        Math.min(horizontal ? 98 : axisWidth("left"), width * 0.26),
        dateWidth ? Math.min(width * 0.48, dateWidth + 18) : 0,
      )
    : 8;
  const rightInset = Math.max(
    (showRightY ? Math.min(axisWidth("right"), width * 0.26) : 12) + after,
    xLabels.rightInset,
  );
  // Keep the existing gutters on small cards. Once 184px are available
  // for the bars, give any extra width to clipped category ticks first.
  const axisLeft =
    horizontal && showY && spec.categoryLabelPriority !== false
      ? Math.max(
          compactAxisLeft,
          Math.min(
            (dateWidth || labelWidth(categoryTicks, false)) + 18,
            width - before - rightInset - 184,
          ),
        )
      : compactAxisLeft;
  const left = Math.max(axisLeft + before, xLabels.leftInset);
  const right = Math.max(left + 1, width - rightInset);
  const twoLabels = Boolean(outside && totals.length);
  const horizontalPadding = horizontal && twoLabels ? 12 : 0;
  const customBounds = [...assigned].some((side) => {
    const options = spec.axisSettings?.[side];
    return (
      options?.min !== undefined ||
      options?.max !== undefined ||
      options?.step !== undefined
    );
  });
  const top =
    (customBounds ? 14 : 0) +
    (hasLabels || (!horizontal && hasTopTotal) ? 20 : 10) +
    (!horizontal && outside && hasTopTotal ? 14 : horizontalPadding);
  const bottomGutter = horizontal
    ? horizontalPadding
    : (outside && (bounds.left.min < 0 || bounds.right.min < 0) ? 14 : 0) +
      (hasBottomTotal ? 14 : 0);
  const bottom = Math.max(
    top + 1,
    height - (showX ? 32 : 10) - bottomGutter - xLabels.extraHeight,
  );
  const tickCount = Math.max(
    2,
    Math.min(
      7,
      Math.floor(
        (horizontal ? right - left : bottom - top) / (horizontal ? 66 : 45),
      ),
    ),
  );
  function valueAxis(side: ChartAxisSide) {
    const { min, max, unit } = bounds[side];
    const settings = assigned.has(side) ? spec.axisSettings?.[side] : undefined;
    return numericAxis(
      min,
      max,
      horizontal ? [left, right] : [bottom, top],
      tickCount,
      settings,
      unit,
    );
  }
  const primary = valueAxis("left");
  const secondary = valueAxis("right");
  const { axis, scale, ticks } = primary;
  const slot =
    Math.max(1, horizontal ? bottom - top : right - left) /
    Math.max(1, categories.size);
  const center = (index: number) =>
    (horizontal ? top : left) + slot * (index + 0.5);
  const styles = ["area", "bar", "line"];
  let barIndex = 0;
  const bars = seriesBarLayout(
    slot,
    Math.max(
      1,
      stacks?.laneByMetric.size ??
        marks.filter((m) => m.style === "bar").length,
    ),
  );
  const laneOffset = (lane: number) =>
    lane * (bars.width + bars.gap) - bars.groupWidth / 2;
  const zero = primary.bounded(0);
  const plotted = marks
    .map((m) => {
      const valueScale = m.side === "left" ? primary : secondary;
      const axis = valueScale.axis;
      const bounded = valueScale.bounded;
      const offset =
        m.style === "bar"
          ? laneOffset(
              stacks ? stacks.laneByMetric.get(m.metricId!)! : barIndex++,
            )
          : 0;
      const path = {
        x: (point: Point) => center(point.category),
        y: (point: Point) => axis(point.end),
        defined: (point: Point) => point.value !== null,
        // Shared interpolation keeps neighbouring bands flush, including at the ends of null runs.
        curve: stacked ? curveBumpX : curveMonotoneX,
      };
      const pathPoints =
        stacked && m.style === "area" ? splitSignedArea(m.points) : m.points;
      const stroke = m.style === "bar" ? "" : linePathD(pathPoints, path);
      const fill =
        m.style === "area"
          ? areaClosedD(pathPoints, {
              ...path,
              y0: (point) => axis(point.base),
            })
          : "";
      // Legacy table colors apply to the marker. Only a chart style can recolor its incoming path.
      const parts =
        m.style !== "bar" && hasPointPaint(series[m.seriesIndex])
          ? styledPathRuns(
              pathPoints.map((p) =>
                !p.style?.color && p.color !== m.color
                  ? { ...p, color: m.color }
                  : p,
              ),
              path.curve,
              path.x,
              path.y,
              m.style === "area" ? (p) => axis(p.base) : undefined,
            )
          : undefined;
      const points = m.points.map(({ base, end, ...point }) => ({
        ...point,
        clipped: point.value !== null && valueScale.outside(end),
        basePx: bounded(base),
        endPx: bounded(end),
      }));
      return { ...m, points, stroke, fill, parts, offset };
    })
    .sort((a, b) => styles.indexOf(a.style) - styles.indexOf(b.style));
  return {
    horizontal,
    stacked,
    clipped: plotted.some((m) => m.points.some((p) => p.clipped)),
    automaticStep: primary.automaticStep || secondary.automaticStep,
    cropPaths: customBounds,
    stackTotals: totals
      .filter((t) => !primary.outside(t.extent))
      .map((t) => {
        const category = categories.get(t.category)!;
        const cross =
          center(category) +
          laneOffset(stacks!.laneByMetric.get(t.metricId)!) +
          bars.width / 2;
        const end = axis(t.extent);
        return {
          metricId: t.metricId,
          category,
          value: t.value,
          label: t.label,
          x: horizontal ? end : cross,
          y: horizontal ? cross : end,
        };
      }),
    showX,
    showY,
    showRightY,
    secondary,
    primaryAssigned: !composed || assigned.has("left"),
    hasLabels,
    left,
    right,
    top,
    bottom,
    scale,
    ticks,
    axisLeft,
    bottomGutter,
    zero,
    slot,
    center,
    marks: plotted,
    barWidth: bars.width,
    categories: categoryNames,
    categoryTicks,
    dateWidth: dateWidth || xLabels.dateWidth,
    categoryLabel: (index: number, pixels: number) =>
      categoryTick(categoryNames[index], categoryTicks[index], spec, pixels),
    xLabels,
  };
}

export function truncateTick(text: string, pixels: number) {
  const limit = Math.max(2, Math.floor(pixels / 6.4));
  return text.length <= limit ? text : text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, "") + "…";
}
