import { DRAWING_POINT_LIMIT, type Drawing, type DrawingPoint, type DrawingStyle } from "../../shared/drawing";
import type { BoardNode } from "../../shared/types";

const widths = { pen: [2, 4, 8], crayon: [5, 11, 20], marker: [9, 17, 30], brush: [6, 14, 26] };
export const strokeWidth = ({ brush, size }: DrawingStyle) => widths[brush][size - 1];
const round = (x: number) => Math.round(x * 100) / 100;
type XY = { x: number; y: number };

export function appendSample(samples: DrawingPoint[], point: XY, pressure: number, zoom: number) {
  const last = samples.at(-1);
  const distance = last && Math.hypot(last[0] - point.x, last[1] - point.y) * zoom;
  // Decimate old samples as needed. A continuous gesture must not silently
  // truncate at the persistence limit, even with high-rate pen events.
  if (distance !== undefined && distance < .9) return;
  if (samples.length === DRAWING_POINT_LIMIT) {
    for (let i = 1; i < samples.length / 2; i++) samples[i] = samples[i * 2];
    samples.length /= 2;
  }
  const inferred = .35 + .55 / (1 + (distance ?? 0) / 7);
  const p = pressure > 0 ? Math.min(1, pressure) : inferred;
  samples.push([point.x, point.y, round(last ? .65 * last[2] + .35 * p : p)]);
}

export function drawingNode(samples: DrawingPoint[], style: DrawingStyle, id: string, slideId?: string) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const [x, y] of samples) {
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  }
  const pad = strokeWidth(style) / 2 + 1;
  const width = round(right - left + pad * 2), height = round(bottom - top + pad * 2);
  const points: DrawingPoint[] = samples.map(([x, y, pressure]) =>
    [round(x - left + pad), round(y - top + pad), pressure]);
  return {
    id, type: "artifact", slideId,
    position: { x: round(left - pad), y: round(top - pad) }, width, height,
    data: { kind: "drawing", title: "Рисунок", drawing: { ...style, width, height, points } },
  } satisfies BoardNode;
}

/** A continuous path through the midpoints keeps fast pointer movements smooth. */
export function smoothPath(points: DrawingPoint[]) {
  const [x, y] = points[0];
  let path = "M" + x + " " + y;
  if (points.length === 1) return path + "l.01 0";
  for (let i = 1; i < points.length - 1; i++) {
    const [a, b] = points[i], [c, d] = points[i + 1];
    path += "Q" + a + " " + b + " " + round((a + c) / 2) + " " + round((b + d) / 2);
  }
  const last = points.at(-1)!;
  return path + "L" + last[0] + " " + last[1];
}

/** Pressure modulates the nib. A mouse derives pressure from sample spacing. */
export function nibPath(stroke: Drawing) {
  const { points, brush } = stroke;
  const left: DrawingPoint[] = [], right: DrawingPoint[] = [];
  const radius = strokeWidth(stroke) / 2;
  for (let i = 0; i < points.length; i++) {
    const [x, y, pressure] = points[i];
    const a = points[i - 1] ?? points[i], b = points[i + 1] ?? points[i];
    const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const taper = Math.min(1, (i + 1) / 4, (points.length - i) / 6);
    const r = brush === "brush" ? radius * (.15 + .85 * pressure) * (.2 + .8 * taper)
      : radius * (.45 + .55 * pressure) * (.64 + .36 * taper);
    const dx = Math.sin(angle) * r, dy = Math.cos(angle) * r;
    left.push([round(x - dx), round(y + dy), 0]);
    right.push([round(x + dx), round(y - dy), 0]);
  }
  return smoothPath(left) + smoothPath(right.reverse()).replace(/^M/, "L") + "Z";
}

// Windowing can mount the same drawing several times (preview, live card,
// return trip). The document never mutates a saved stroke. Pointer samples
// are copied into a new local drawing by drawingNode before reaching here.
type StrokePaths = { line: string; outline?: string };
const paths = new WeakMap<Drawing, StrokePaths>();
export function strokePaths(stroke: Drawing): StrokePaths {
  const cached = paths.get(stroke);
  if (cached) return cached;
  const nib = stroke.brush === "pen" || stroke.brush === "brush";
  const result = {
    line: smoothPath(stroke.points),
    outline: nib && stroke.points.length > 1 ? nibPath(stroke) : undefined,
  };
  paths.set(stroke, result);
  return result;
}

const squaredDistanceToSegment = (p: XY, a: XY, b: XY) => {
  const dx = b.x - a.x, dy = b.y - a.y;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  const x = p.x - a.x - t * dx, y = p.y - a.y - t * dy;
  return x * x + y * y;
};
const side = (a: XY, b: XY, p: XY) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);

/** Hit the painted stroke, not the rectangular area inside a loop. */
export function erasesStroke(node: BoardNode, a: XY, b: XY, radius: number) {
  if (node.data.kind !== "drawing") return false;
  const stroke = node.data.drawing;
  const { x, y } = node.position;
  const width = node.width ?? stroke.width, height = node.height ?? stroke.height;
  if (Math.max(a.x, b.x) + radius < x || Math.min(a.x, b.x) - radius > x + width ||
      Math.max(a.y, b.y) + radius < y || Math.min(a.y, b.y) - radius > y + height) return false;
  const sx = width / stroke.width, sy = height / stroke.height;
  const tolerance2 = (radius + strokeWidth(stroke) * Math.sqrt(sx * sy) / 2) ** 2;
  let previous: XY | undefined;
  for (const [u, v] of stroke.points) {
    const point = { x: x + u * sx, y: y + v * sy };
    if (squaredDistanceToSegment(point, a, b) <= tolerance2) return true;
    if (previous && (squaredDistanceToSegment(a, previous, point) <= tolerance2 ||
        squaredDistanceToSegment(b, previous, point) <= tolerance2 ||
        (side(a, b, point) * side(a, b, previous) < 0 && side(previous, point, a) * side(previous, point, b) < 0))) return true;
    previous = point;
  }
  return false;
}
