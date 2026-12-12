import { getBezierPath, getStraightPath } from "@xyflow/react";
import type { BoardEdge, BoardEdgeAppearance } from "../../shared/types";
import { angularRoute, roundedPath } from "./edge-routing";
import type { EdgeGeometry, EdgePoint } from "./edge-geometry";

export const edgeColors = [
  {
    label: "По умолчанию",
    value: undefined,
    color: "var(--board-muted, var(--muted))",
  },
  { label: "Зелёный", value: "#a4c3b2", color: "#a4c3b2" },
  { label: "Синий", value: "#91b5ff", color: "#91b5ff" },
  { label: "Жёлтый", value: "#e6c28d", color: "#e6c28d" },
  { label: "Красный", value: "#e6a0a5", color: "#e6a0a5" },
  { label: "Фиолетовый", value: "#c5a4eb", color: "#c5a4eb" },
];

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

const numbers = (path: string) =>
  path.match(/[-+]?(?:\d*\.)?\d+(?:e[-+]?\d+)?/gi)!.map(Number);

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
