import { metricSource } from "./chart-aggregates.js";
import type {
  Cell,
  ChartAxisSide,
  ChartKind,
  ChartMarkRule,
  ChartMarkStyle,
  ChartMetricStyle,
  ChartSpec,
} from "./types.js";

export const CHART_SERIES_COLOR_KEY_LIMIT = 10000;
export const CHART_SERIES_COLOR_LIMIT = 5000;
export const CHART_METRIC_LIMIT = 20;
export const CHART_POINT_LIMIT = 5000;
export const CHART_LABEL_ANGLES = [0, 30, 45, 60, 90] as const;
export const CHART_LABEL_STEPS = [1, 2, 3, 5, 10] as const;
export const HISTOGRAM_BIN_LIMIT = 100;
export const CHART_MARK_RULE_LIMIT = 32;
export const MAX_PALETTE_COLORS = 64;
export const MAX_PALETTE_NAME_LENGTH = 80;
export const unfinishedPeriodRule: ChartMarkRule = {
  when: { field: "position", op: "last" },
  style: {
    color: "#9299A4",
    opacity: 0.78,
    borderColor: "#BEC5D0",
    borderStyle: "dashed",
    borderWidth: 1.5,
    pattern: "diagonal",
  },
};

export function isCalendarHeatmap(spec: Pick<ChartSpec, "kind" | "heatmapLayout">) {
  return (
    spec.kind === "heatmap" &&
    (spec.heatmapLayout === "week" ||
      spec.heatmapLayout === "month" ||
      spec.heatmapLayout === "year")
  );
}

export function supportsChartStacking(kind: ChartKind) {
  return kind === "bar" || kind === "line" || kind === "area";
}

export function chartMetricName(spec: ChartSpec, id: string): string | undefined {
  const names = spec.metricNames;
  if (!names || !Object.hasOwn(names, id) || !spec.y.includes(id)) return;
  if (spec.kind === "gantt" || spec.kind === "histogram" || (spec.countRows && spec.kind !== "scatter")) return;
  return names[id].trim() || undefined;
}

export function composedMetricStyle(
  spec: Pick<ChartSpec, "metricStyles" | "y">,
  metricId: string,
): ChartMetricStyle {
  const styles = spec.metricStyles;
  if (styles && Object.hasOwn(styles, metricId)) return styles[metricId];
  return metricId === spec.y[0] ? "bar" : "line";
}

export function metricAxis(spec: ChartSpec, metricId: string): ChartAxisSide {
  if (spec.kind !== "composed") return "left";
  if (spec.metricAxes && Object.hasOwn(spec.metricAxes, metricId))
    return spec.metricAxes[metricId];
  // Compare aggregates of one column on one scale until a side is chosen.
  const source = metricSource(spec, metricId);
  const id = source !== metricId && spec.y.includes(source) ? source : metricId;
  if (spec.metricAxes && Object.hasOwn(spec.metricAxes, id)) return spec.metricAxes[id];
  return id === spec.y[0] || !spec.y.length ? "left" : "right";
}

export function axisNumberFormat(spec: ChartSpec, side: ChartAxisSide) {
  return (
    (spec.kind === "composed"
      ? spec.composedAxes?.[side]?.numberFormat
      : undefined) ??
    spec.numberFormat ??
    "compact"
  );
}

export const CHART_PALETTES: {
  id: NonNullable<ChartSpec["palette"]>;
  name: string;
  colors: string[];
}[] = [
  {
    id: "default",
    name: "Стандартная",
    colors: ["#82aaff", "#8ec9b0", "#dfb986", "#c99bd8", "#ef9292"],
  },
  {
    id: "cool",
    name: "Холодная",
    colors: ["#75b9f2", "#72d4cc", "#a4b4ff", "#9ad9a9", "#bfa8ef"],
  },
  {
    id: "warm",
    name: "Тёплая",
    colors: ["#f0ad72", "#eb8c87", "#e5c76b", "#d99dc4", "#b9c87f"],
  },
  {
    id: "vivid",
    name: "Яркая",
    colors: ["#55a8ff", "#ff8473", "#5fd4a7", "#c28bff", "#f4cf5b"],
  },
];

// The shadcn.io histogram examples use five blue chart tokens in both themes.
// A single distribution starts at chart-1, an overlay at chart-3, and a stack at chart-2.
const histogramPalette = {
  ...CHART_PALETTES[0],
  colors: ["#8ec5ff", "#2b7fff", "#155dfc", "#1447e6", "#193cb8"],
};
const [chart1, chart2, chart3, ...otherBlues] = histogramPalette.colors;
const histogramOverlayPalette = {
  ...histogramPalette,
  colors: [chart3, chart1, chart2, ...otherBlues],
};
const histogramStackedPalette = {
  ...histogramPalette,
  colors: [chart2, chart1, chart3, ...otherBlues],
};

type PaletteSpec = Pick<
  ChartSpec,
  "palette" | "customPalette" | "series" | "stacked"
> & {
  kind?: ChartKind;
};

/** A type-aware identity; neither display names nor row positions are unique. */
export function chartSeriesColorKey(
  metricId: string,
  seriesId: string | undefined,
  rawGroup: Cell | undefined,
) {
  return JSON.stringify([metricId, seriesId ?? null, rawGroup ?? null]);
}

export function chartPalette(spec: PaletteSpec) {
  if (spec.customPalette?.colors.length) return spec.customPalette;
  const palette =
    CHART_PALETTES.find((palette) => palette.id === spec.palette) ??
    CHART_PALETTES[0];
  if (spec.kind !== "histogram" || palette.id !== "default") return palette;
  if (!spec.series) return histogramPalette;
  return spec.stacked ? histogramStackedPalette : histogramOverlayPalette;
}

type SeriesColorSpec = PaletteSpec &
  Pick<ChartSpec, "seriesColors" | "seriesStyles">;

/** A saved assignment only applies while its swatch belongs to this palette. */
export function chartSeriesColorOverride(
  spec: SeriesColorSpec,
  series: { colorKey?: string },
): string | undefined {
  const custom = series.colorKey
    ? (spec.seriesStyles?.[series.colorKey]?.color ??
      spec.seriesColors?.[series.colorKey])
    : undefined;
  if (typeof custom !== "string" || !/^#[0-9a-f]{6}$/i.test(custom))
    return undefined;
  const hex = custom.toLowerCase();
  return chartPalette(spec).colors.find((color) => color.toLowerCase() === hex);
}

/** Filter the base paint before merging any per-point rules. Keep saved
 * assignments intact so they can be used again with the matching palette. */
export function chartSeriesStyle(
  spec: SeriesColorSpec,
  series: { colorKey?: string },
): ChartMarkStyle | undefined {
  let style = series.colorKey
    ? spec.seriesStyles?.[series.colorKey]
    : undefined;
  if (style?.color !== undefined) {
    const override = chartSeriesColorOverride(spec, series);
    if (override !== style.color) {
      style = { ...style };
      if (override) style.color = override;
      else delete style.color;
    }
  }
  return style && Object.keys(style).length ? style : undefined;
}

export function chartSeriesColor(
  spec: SeriesColorSpec,
  series: { colorKey?: string },
  index: number,
) {
  const override = chartSeriesColorOverride(spec, series);
  if (override) return override;
  const colors = chartPalette(spec).colors;
  return colors[index % colors.length];
}
