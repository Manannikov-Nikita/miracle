import { Position } from "@xyflow/react";
import type { EdgeGeometry, EdgePoint } from "./edge-geometry";

const clearance = 20;
const axis = (side: Position) =>
  side === Position.Left || side === Position.Right ? "x" : "y";
const direction = (side: Position) =>
  side === Position.Left || side === Position.Top ? -1 : 1;
const same = (a: EdgePoint, b: EdgePoint) => a.x === b.x && a.y === b.y;
const middle = (a: EdgePoint, b: EdgePoint) => ({
  x: (a.x + b.x) / 2,
  y: (a.y + b.y) / 2,
});

// Work along the source handle axis so top/bottom use the same routes as
// left/right. Only add clearance on sides that actually face away.
function automatic(
  source: EdgePoint,
  target: EdgePoint,
  from: Position,
  to: Position,
) {
  if (same(source, target)) return [source];
  const u = axis(from),
    v = u === "x" ? "y" : "x";
  const point = (along: number, across: number) =>
    u === "x" ? { x: along, y: across } : { x: across, y: along };
  const forward = (target[u] - source[u]) * direction(from) > 0;
  const center = middle(source, target);
  const start = source[u] + direction(from) * clearance;
  if (axis(to) === v) {
    const inward = (source[v] - target[v]) * direction(to) > 0;
    if (forward && inward) return [source, point(target[u], source[v]), target];
    const turn = forward ? center[u] : start;
    const lane = inward ? center[v] : target[v] + direction(to) * clearance;
    return [
      source,
      point(turn, source[v]),
      point(turn, lane),
      point(target[u], lane),
      target,
    ];
  }
  if (from !== to && forward) {
    if (source[v] === target[v]) return [source, target];
    return [
      source,
      point(center[u], source[v]),
      point(center[u], target[v]),
      target,
    ];
  }
  const end = target[u] + direction(to) * clearance;
  if (from === to && source[v] !== target[v]) {
    const turn = forward ? end : start;
    return [source, point(turn, source[v]), point(turn, target[v]), target];
  }
  const lane = source[v] === target[v] ? center[v] + clearance : center[v];
  const first = from === to && forward ? center[u] : start;
  const last = from === to && !forward ? center[u] : end;
  return [
    source,
    point(first, source[v]),
    point(first, lane),
    point(last, lane),
    point(last, target[v]),
    target,
  ];
}

// Reach the dragged point with a straight leg, an elbow or a step. A point
// behind the handle may require going around rather than doubling back.
function legs(
  origin: EdgePoint,
  side: Position,
  bend: EdgePoint,
  other: EdgePoint,
) {
  const u = axis(side),
    v = u === "x" ? "y" : "x";
  const ahead = (bend[u] - origin[u]) * direction(side);
  const gap = (other[u] - origin[u]) * direction(side);
  // Give each end its own lane, even when both handles are on one axis.
  const outside =
    gap === 0 && Math.abs(origin[v] - bend[v]) > Math.abs(other[v] - bend[v]);
  const step = Math.min(
    outside ? clearance * 2 : clearance,
    gap > 0 ? gap / 3 : Infinity,
    ahead > 0 ? ahead / 2 : Infinity,
  );
  const stem = { ...origin, [u]: origin[u] + direction(side) * step };
  const options: EdgePoint[][] = [];
  if (ahead >= 0 && origin[v] === bend[v]) options.push([origin, bend]);
  if (origin[v] !== bend[v]) {
    if (ahead > 0) options.push([origin, { ...origin, [u]: bend[u] }, bend]);
    options.push([origin, stem, { ...stem, [v]: bend[v] }, bend]);
  }
  if (ahead <= 0 || origin[v] === bend[v]) {
    const lanes = [
      Math.min(origin[v], bend[v]) - clearance,
      Math.max(origin[v], bend[v]) + clearance,
    ];
    if (origin[v] !== bend[v]) lanes.push((origin[v] + bend[v]) / 2);
    for (const lane of lanes) {
      options.push([
        origin,
        stem,
        { ...stem, [v]: lane },
        { ...bend, [v]: lane },
        bend,
      ]);
    }
  }
  return options;
}

function crosses(points: EdgePoint[]) {
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1],
      b = points[i];
    for (let j = i + 2; j < points.length; j++) {
      const c = points[j - 1],
        d = points[j];
      if (
        Math.max(a.x, b.x) >= Math.min(c.x, d.x) &&
        Math.max(c.x, d.x) >= Math.min(a.x, b.x) &&
        Math.max(a.y, b.y) >= Math.min(c.y, d.y) &&
        Math.max(c.y, d.y) >= Math.min(a.y, b.y)
      )
        return true;
    }
  }
  return false;
}

function routeVia(
  source: EdgePoint,
  target: EdgePoint,
  from: Position,
  to: Position,
  bend: EdgePoint,
) {
  const starts = legs(source, from, bend, target);
  const ends = legs(target, to, bend, source).map((leg) => leg.reverse());
  let best: EdgePoint[] | undefined;
  let bestLength = Infinity;
  let bestCrosses = true;
  for (const start of starts) {
    for (const end of ends) {
      const points = joinLegs(start, end);
      if (!points) continue;
      const length = points.reduce(
        (sum, point, i) => (i ? sum + distance(points[i - 1], point) : 0),
        0,
      );
      const crossing = crosses(points);
      if (
        !best ||
        (!crossing && bestCrosses) ||
        (crossing === bestCrosses &&
          (points.length < best.length ||
            (points.length === best.length && length <= bestLength)))
      ) {
        best = points;
        bestLength = length;
        bestCrosses = crossing;
      }
    }
  }
  return best;
}

export function angularRoute(geometry: EdgeGeometry, bend?: EdgePoint) {
  const source = { x: geometry.sourceX, y: geometry.sourceY };
  const target = { x: geometry.targetX, y: geometry.targetY };
  const from = geometry.sourcePosition,
    to = geometry.targetPosition;
  const points = automatic(source, target, from, to);
  // Keep the grip on the middle segment even for very wide or tall arrows.
  let segment = Math.max(0, Math.floor((points.length - 2) / 2));
  if (
    points.length % 2 &&
    points.length > 1 &&
    distance(points[segment + 1], points[segment + 2]) >
      distance(points[segment], points[segment + 1])
  )
    segment++;
  const anchor = middle(
    points[segment],
    points[segment + 1] ?? points[segment],
  );
  if (
    bend &&
    !same(anchor, bend) &&
    !same(source, bend) &&
    !same(target, bend)
  ) {
    const moved = routeVia(source, target, from, to, bend);
    if (moved) return { points: moved, anchor: bend };
  }
  return { points, anchor };
}

const distance = (a: EdgePoint, b: EdgePoint) =>
  Math.hypot(a.x - b.x, a.y - b.y);

function joinLegs(start: EdgePoint[], end: EdgePoint[]) {
  // Each leg already alternates axes. Only their joint can be collinear:
  // merge straight runs and reject a U-turn that retraces the same stroke.
  const a = start[start.length - 2],
    bend = end[0],
    b = end[1];
  if (
    (a.x === bend.x && b.x === bend.x) ||
    (a.y === bend.y && b.y === bend.y)
  ) {
    const along = a.x === bend.x ? "y" : "x";
    if ((bend[along] - a[along]) * (b[along] - bend[along]) < 0) return;
    return [...start.slice(0, -1), ...end.slice(1)];
  }
  return [...start, ...end.slice(1)];
}

export function roundedPath(points: EdgePoint[]) {
  let path = `M${points[0].x},${points[0].y}`;
  for (let index = 1; index < points.length - 1; index++) {
    const a = points[index - 1],
      b = points[index],
      c = points[index + 1];
    const before = distance(a, b),
      after = distance(b, c);
    const radius = Math.min(5, before / 2, after / 2);
    if (!radius) {
      path += `L${b.x},${b.y}`;
      continue;
    }
    path += `L${b.x + ((a.x - b.x) / before) * radius},${b.y + ((a.y - b.y) / before) * radius}Q${b.x},${b.y} ${b.x + ((c.x - b.x) / after) * radius},${b.y + ((c.y - b.y) / after) * radius}`;
  }
  const end = points[points.length - 1];
  return `${path}L${end.x},${end.y}`;
}
