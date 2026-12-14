import type { ChartMarkStyle } from "../../../shared/types";
import type { ChartSeriesItem } from "../model";

// A label rule inherits the series paint. It should not create a marker or
// switch a plain line to per-point colors from the source table.
export function overridesPaint(style?: ChartMarkStyle, base?: ChartMarkStyle) {
  return (
    !!style &&
    style !== base &&
    (style.color !== base?.color ||
      style.opacity !== base?.opacity ||
      style.borderColor !== base?.borderColor ||
      style.borderWidth !== base?.borderWidth ||
      style.borderStyle !== base?.borderStyle ||
      style.pattern !== base?.pattern)
  );
}

export function hasPointPaint(item: ChartSeriesItem) {
  return !!item.pointStyles?.some((style) =>
    overridesPaint(style, item.seriesStyle),
  );
}

/** Point rules are resolved over series defaults before the chart is rendered. */
export function pointAppearance(
  item: ChartSeriesItem,
  index: number,
  base: string,
) {
  const style = item.pointStyles?.[index] ?? item.seriesStyle;
  return {
    style,
    color: style?.color ?? item.displayData?.[index]?.color ?? base,
  };
}

export function hasChartLabels(
  series: ChartSeriesItem[],
  showLabels?: boolean,
) {
  return (
    showLabels ||
    series.some(
      (item) =>
        item.seriesStyle?.showLabel ||
        item.pointStyles?.some((style) => style?.showLabel),
    )
  );
}
