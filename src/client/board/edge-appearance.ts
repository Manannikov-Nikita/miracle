import { getBezierPath, getStraightPath } from "@xyflow/react";
import type { BoardEdge, BoardEdgeAppearance, BoardNode } from "../../shared/types";
import { documentEdgeGeometry } from "./edge-geometry";
import { angularRoute, roundedPath } from "./edge-routing";
import type { EdgeGeometry, EdgePoint } from "./edge-geometry";

export function edgeAppearance(value: BoardEdgeAppearance = {}) {
  const width = value.width ?? 1.5;
  return {
    path: value.path ?? "smoothstep",
    line: value.line ?? "solid",
    color: value.color ?? "var(--board-muted)",
    width,
    startArrow: value.startArrow ?? false,
    endArrow: value.endArrow ?? true,
    dash:
      value.line === "dashed"
        ? `${width * 4} ${width * 3}`
        : value.line === "dotted"
          ? `1 ${width * 3}`
          : undefined,
  };
}

export function edgeGeometry(
  props: EdgeGeometry,
  appearance?: BoardEdgeAppearance,
  bend?: BoardEdge["bend"],
) {
  if (appearance?.path === "straight") return getStraightPath(props);
  const point = bend && {
    x: (props.sourceX + props.targetX) / 2 + bend.x,
    y: (props.sourceY + props.targetY) / 2 + bend.y,
  };
  if (appearance?.path === "bezier") {
    // When the handles face one another on the same axis both control
    // points lie inside the segment. Drawing the identical line avoids
    // tessellating hundreds of wide, degenerate cubics on selection.
    if (!bend && isAlignedSegment(props)) return getStraightPath(props);
    const base = getBezierPath(props);
    if (!point) return base;
    const n = numbers(base[0]);
    const dx = ((point.x - base[1]) * 4) / 3;
    const dy = ((point.y - base[2]) * 4) / 3;
    if (!dx && !dy) return base;
    return [
      `M${n[0]},${n[1]} C${n[2] + dx},${n[3] + dy} ${n[4] + dx},${n[5] + dy} ${n[6]},${n[7]}`,
      point.x,
      point.y,
      Math.abs(point.x - props.sourceX),
      Math.abs(point.y - props.sourceY),
    ] as const;
  }
  const { points, anchor } = angularRoute(props, point);
  return [
    roundedPath(points),
    anchor.x,
    anchor.y,
    Math.abs(anchor.x - props.sourceX),
    Math.abs(anchor.y - props.sourceY),
  ] as const;
}

export function isAlignedSegment({ sourcePosition: from, targetPosition: to, sourceX, sourceY, targetX, targetY }: EdgeGeometry) {
  if (sourceY === targetY)
    return (from === "right" && to === "left" && sourceX < targetX) ||
      (from === "left" && to === "right" && sourceX > targetX);
  return sourceX === targetX && (
    (from === "bottom" && to === "top" && sourceY < targetY) ||
    (from === "top" && to === "bottom" && sourceY > targetY)
  );
}

// For opposing handles the automatic cubic has mirrored control points
// and the automatic elbows have equal-length legs and corner radii.
// In either case edgeGeometry already returned the half-length anchor.
export function hasExactEdgeMidpoint(
  { sourcePosition: from, targetPosition: to }: EdgeGeometry,
  appearance?: BoardEdgeAppearance,
  bend?: BoardEdge["bend"],
) {
  if (appearance?.path === "straight") return true;
  if (bend || from === to) return false;
  const horizontal = (side: typeof from) => side === "left" || side === "right";
  return horizontal(from) === horizontal(to);
}

const numbers = (path: string) =>
  path.match(/[-+]?(?:\d*\.)?\d+(?:e[-+]?\d+)?/gi)!.map(Number);

/** Include elbows and manually displaced paths beyond the two blocks. */
export function edgeBounds(edge: BoardEdge, nodes: BoardNode[]) {
  const geometry = documentEdgeGeometry(edge, nodes);
  if (!geometry) return;
  const [path, anchorX, anchorY] = edgeGeometry(geometry, edge.appearance, edge.bend);
  // Our paths use absolute M/L/Q/C coordinates. Their control polygon
  // encloses the painted path, including Bézier curves and rounded elbows.
  const coordinates = numbers(path);
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = 0; i < coordinates.length; i += 2) {
    xs.push(coordinates[i]);
    ys.push(coordinates[i + 1]);
  }
  if (edge.label && edge.labelOffset) {
    xs.push(anchorX + edge.labelOffset.x);
    ys.push(anchorY + edge.labelOffset.y);
  }
  const margin = 4 + (edge.appearance?.width ?? 1.5);
  return {
    x: Math.min(...xs) - margin,
    y: Math.min(...ys) - margin,
    right: Math.max(...xs) + margin,
    bottom: Math.max(...ys) + margin,
  };
}

export function edgeBendPoint(
  geometry: EdgeGeometry,
  appearance?: BoardEdgeAppearance,
  bend?: BoardEdge["bend"],
): EdgePoint {
  const midpoint = {
    x: (geometry.sourceX + geometry.targetX) / 2,
    y: (geometry.sourceY + geometry.targetY) / 2,
  };
  if (appearance?.path === "straight") return midpoint;
  if (bend) return { x: midpoint.x + bend.x, y: midpoint.y + bend.y };
  if (appearance?.path === "bezier") {
    const base = getBezierPath(geometry);
    return { x: base[1], y: base[2] };
  }
  return angularRoute(geometry).anchor;
}
