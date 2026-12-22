import {
  formatChartDate,
  type ChartDateFormat,
} from "../../../shared/chart-date";
import { dateValue } from "../../../shared/date-values";
import type { ChartSpec } from "../../../shared/types";

const yearMonth = /^\d{4}-(0[1-9]|1[0-2])$/;

function isChartDate(text: string) {
  return yearMonth.test(text.trim()) || dateValue(text) !== undefined;
}

// Keep in sync with the two SVG font sizes.
export function labelWidth(labels: readonly string[], matrix: boolean) {
  const length = labels.reduce((max, text) => Math.max(max, text.length), 0);
  return length * (matrix ? 7 : 6.4) + 3;
}

/** Automatic date axes also include raw SQL timestamps and monthly buckets. */
export function dateTickWidth(spec: ChartSpec, labels: readonly string[]) {
  const dates = spec.categoryDateFormat || labels.some(isChartDate);
  return dates ? labelWidth(labels, spec.kind === "heatmap") : 0;
}

/** A forced tick frequency or a small plot can leave too little room even
 * after sizing the gutters. Use a complete date component instead of “23 с…”. */
export function categoryTick(
  source: string,
  label: string,
  spec: ChartSpec,
  pixels: number,
) {
  const matrix = spec.kind === "heatmap";
  const count = Math.floor(pixels / (matrix ? 7 : 6.4));
  if (label.length <= count) return label;
  if (!isChartDate(source)) {
    const limit = Math.max(matrix ? 1 : 2, count);
    return label.length <= limit ? label : label.slice(0, limit - 1) + "…";
  }
  const limit = Math.max(2, count);
  const format = spec.categoryDateFormat;
  let shorter: ChartDateFormat;
  if (format === "YYYY") return label.slice(-2);
  if (format === "HH:mm" && label.includes(":")) return label.slice(0, 2);
  if (yearMonth.test(source.trim()) || (format && !format.includes("D"))) {
    if (limit < 3) return formatChartDate(source, "MM.YY").slice(0, 2);
    shorter =
      limit >= 5 && (!format || format.includes("YY")) ? "MM.YY" : "MMM";
  } else if (limit >= 11 && (format?.includes("HH") ?? source.includes(":"))) {
    shorter = "DD.MM HH:mm";
  } else if (limit >= 8 && (!format || format.includes("YY"))) {
    shorter = "DD.MM.YY";
  } else if (limit >= 6 && format?.includes("MMM")) {
    shorter = format.startsWith("MMM") ? "MMM D" : "D MMM";
  } else {
    shorter = limit >= 5 ? "DD.MM" : "D";
  }
  return formatChartDate(source, shorter);
}

/** Leave rotated ticks below the marks and above the horizontal axis title. */
export function xLabelLayout(
  spec: ChartSpec,
  width: number,
  height: number,
  labels?: readonly string[],
) {
  const matrix = spec.kind === "heatmap";
  const defaultSpacing = matrix ? 60 : 66;
  const angle = spec.showXAxis === false ? 0 : (spec.xLabelAngle ?? 0);
  const radians = (angle * Math.PI) / 180;
  const sin = Math.sin(radians);
  const cos = Math.cos(radians);
  const dateWidth =
    labels && spec.showXAxis !== false ? dateTickWidth(spec, labels) : 0;
  const longest =
    dateWidth ||
    (labels && angle ? labelWidth(labels, matrix) : defaultSpacing);
  // Limit both gutters on small cards. At 90° the text uses no horizontal
  // space beyond its line height, even for long timestamps.
  const maxWidth = angle
    ? Math.max(
        14,
        Math.min(
          dateWidth ? 250 : 150,
          longest,
          (height * (dateWidth ? 0.6 : 0.45) - 14) / sin,
          (width * (dateWidth ? 0.45 : 0.32) - 6) / cos,
        ),
      )
    : dateWidth
      ? Math.min(width * 0.7, longest)
      : Math.min(120, longest);
  // Parallel labels need one line height between baselines, measured
  // perpendicular to the text, rather than a full label width per tick.
  const spacing = angle
    ? Math.ceil(Math.min(14 / sin, maxWidth * cos + 14))
    : dateWidth
      ? Math.max(18, maxWidth + 6)
      : defaultSpacing;
  // Thinning labels increases the gap between ticks, but leaves the first
  // and last category centers only half a *single* slot from the SVG edges.
  const edge = !angle && dateWidth ? Math.ceil(maxWidth / 2) + 2 : 0;
  return {
    angle,
    dateWidth,
    maxWidth,
    spacing,
    tickWidth(slot: number) {
      if (angle) return maxWidth;
      const limit = dateWidth ? maxWidth : matrix ? 90 : Infinity;
      return Math.min(limit, slot - (matrix ? 3 : 0));
    },
    leftInset: angle ? Math.ceil(maxWidth * cos + 6) : edge,
    rightInset: angle ? 7 : edge,
    extraHeight: angle ? Math.ceil(maxWidth * sin + 6 * cos - 5) : 0,
    position(x: number, bottom: number) {
      if (!angle) return { x, y: bottom + 14, textAnchor: "middle" as const };
      const y = bottom + 9;
      return {
        x,
        y,
        transform: `rotate(-${angle} ${x} ${y})`,
        textAnchor: "end" as const,
        dominantBaseline: "central" as const,
      };
    },
  };
}
