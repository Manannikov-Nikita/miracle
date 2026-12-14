import type { ChartSpec } from "../../../shared/types";

/** Leave rotated ticks below the marks and above the horizontal axis title. */
export function xLabelLayout(
  spec: ChartSpec,
  width: number,
  height: number,
  labels?: readonly string[],
) {
  const matrix = spec.kind === "heatmap";
  const defaultSpacing = matrix ? 60 : 66;
  // Match the width estimates used for ellipsizing the two SVG font sizes.
  const charWidth = matrix ? 7 : 6.4;
  const angle = spec.showXAxis === false ? 0 : (spec.xLabelAngle ?? 0);
  const radians = (angle * Math.PI) / 180;
  const sin = Math.sin(radians);
  const cos = Math.cos(radians);
  const measure = angle || spec.categoryDateFormat;
  const longest =
    labels && measure
      ? labels.reduce(
          (max, text) => Math.max(max, text.length * charWidth + 3),
          0,
        )
      : defaultSpacing;
  // Limit both gutters on small cards. At 90° the text uses no horizontal
  // space beyond its line height, even for long timestamps.
  const maxWidth = angle
    ? Math.max(
        14,
        Math.min(
          150,
          longest,
          (height * 0.45 - 14) / sin,
          (width * 0.32 - 6) / cos,
        ),
      )
    : Math.min(120, longest);
  // Parallel labels need one line height between baselines, measured
  // perpendicular to the text, rather than a full label width per tick.
  const spacing = angle
    ? Math.ceil(Math.min(14 / sin, maxWidth * cos + 14))
    : labels && spec.categoryDateFormat
      ? Math.max(18, maxWidth + 6)
      : defaultSpacing;
  return {
    angle,
    maxWidth,
    spacing,
    leftInset: angle ? Math.ceil(maxWidth * cos + 6) : 0,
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
