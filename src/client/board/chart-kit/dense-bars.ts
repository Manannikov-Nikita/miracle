import type { ChartSpec } from "../../../shared/types";
import { barRect, type Geometry, type Sample } from "./cartesian-focus";

export const denseBarThreshold = 384;

// Use the very same corner radius as <rect rx>. Relative arcs keep the path
// compact even when every observation has its own category.
function roundedBar(rect: ReturnType<typeof barRect>) {
  const { x, y, width, height, rx: r } = rect;
  const arc = `a${r} ${r} 0 0 1 `;
  return (
    `M${x + r} ${y}H${x + width - r}${arc}${r} ${r}` +
    `V${y + height - r}${arc}-${r} ${r}` +
    `H${x + r}${arc}-${r} -${r}` +
    `V${y + r}${arc}${r} -${r}Z`
  );
}

/** Optimize paint only. Geometry, keyboard focus and the tooltip retain the
 * original samples, including all observations at the same category. */
export function denseBarPaths(g: Geometry, spec: ChartSpec) {
  if (spec.kind !== "bar" || g.stacked) return;
  if (spec.showLabels && g.slot >= (g.horizontal ? 13 : 20)) return;
  const paths = new Map<Sample["mark"], string>();
  for (const mark of g.marks) {
    if (
      mark.style !== "bar" ||
      mark.points.length < denseBarThreshold ||
      !/^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(mark.color)
    )
      continue;
    // At a common baseline, only the furthest opaque endpoint on either side
    // is visible. Never merge across series, custom paints, or labels.
    const ends = new Map<number, Sample["point"]>();
    let uniform = true;
    for (const point of mark.points) {
      if (point.value === null) continue;
      if (
        point.style ||
        point.color !== mark.color ||
        point.basePx !== g.zero
      ) {
        uniform = false;
        break;
      }
      if (point.endPx === g.zero) continue;
      const direction = point.endPx > g.zero;
      const key = 2 * point.category + Number(direction);
      const previous = ends.get(key);
      if (
        !previous ||
        (direction
          ? point.endPx > previous.endPx
          : point.endPx < previous.endPx)
      )
        ends.set(key, point);
    }
    if (!uniform) continue;
    const commands: string[] = [];
    for (const point of ends.values()) {
      const start = g.center(point.category) + mark.offset;
      commands.push(roundedBar(barRect(g, start, point.endPx, point.basePx)));
    }
    paths.set(mark, commands.join(""));
  }
  return paths.size ? paths : undefined;
}
