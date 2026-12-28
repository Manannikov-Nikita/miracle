import {
  Position,
  type EdgeProps,
  type InternalNode,
} from "@xyflow/react";
import { getNodeRotation, rotatePoint } from "../../shared/board-geometry";
import { rotatedHandleSide } from "./connection-sides";
import type { BoardCanvasNode } from "./edge-flow";
import type {
  BoardEdge,
  BoardEdgeAppearance,
  BoardHandleSide,
  BoardNode,
} from "../../shared/types";

export type EdgePoint = { x: number; y: number };
export type EdgeEnd = "source" | "target";
export type BoardEdgeGeometryPatch = Partial<
  Pick<
    BoardEdge,
    | "source"
    | "target"
    | "sourcePoint"
    | "targetPoint"
    | "sourceHandle"
    | "targetHandle"
    | "labelPosition"
    | "labelOffset"
    | "bend"
  >
> & { appearance?: Pick<BoardEdgeAppearance, "path"> };
export type EdgeGeometry = Pick<
  EdgeProps,
  | "sourceX"
  | "sourceY"
  | "targetX"
  | "targetY"
  | "sourcePosition"
  | "targetPosition"
>;
export type PathMeasurement = Pick<
  SVGPathElement,
  "getTotalLength" | "getPointAtLength"
>;
export type SnapHandle = {
  nodeId: string;
  side: BoardHandleSide;
  point: EdgePoint;
};

const LIMIT = 1_000_000;
export const clampFraction = (value: number) => Math.max(0, Math.min(1, value));
const clampCoordinate = (value: number) =>
  Math.max(-LIMIT, Math.min(LIMIT, value));
export const boundedPoint = (point: EdgePoint): EdgePoint => ({
  x: clampCoordinate(point.x),
  y: clampCoordinate(point.y),
});

export function directionToward(point: EdgePoint, other: EdgePoint): Position {
  const dx = other.x - point.x;
  const dy = other.y - point.y;
  return Math.abs(dx) >= Math.abs(dy)
    ? dx >= 0
      ? Position.Right
      : Position.Left
    : dy >= 0
      ? Position.Bottom
      : Position.Top;
}

// Navigation and presentation export can run before XYFlow measures the handles.
function endpoint(node: BoardNode | undefined, side: BoardHandleSide) {
  if (!node) return undefined;
  const { x, y } = node.position,
    w = node.width ?? 480,
    h = node.height ?? 300;
  const shape = node.data.shape;
  const relativeX =
    side === "left"
      ? shape?.type === "triangle"
        ? 0.25
        : 0
      : side === "right"
        ? shape?.type === "triangle"
          ? 0.75
          : 1
        : shape?.type === "arrow"
          ? 0.62
          : 0.5;
  const rotation = getNodeRotation(node);
  const point = rotatePoint(
    {
      x: x + w * relativeX,
      y: y + h * (side === "top" ? 0 : side === "bottom" ? 1 : 0.5),
    },
    { x: x + w / 2, y: y + h / 2 },
    rotation,
  );
  return { ...point, side: rotatedHandleSide(side, rotation) as Position };
}

export function documentEdgeGeometry(edge: BoardEdge, nodes: BoardNode[]) {
  type Anchor = EdgePoint & { side?: Position };
  const source: Anchor | undefined =
    edge.sourcePoint ??
    endpoint(
      nodes.find((node) => node.id === edge.source),
      edge.sourceHandle ?? "right",
    );
  const target: Anchor | undefined =
    edge.targetPoint ??
    endpoint(
      nodes.find((node) => node.id === edge.target),
      edge.targetHandle ?? "left",
    );
  if (!source || !target) return;
  return canonicalEdgeGeometry({
    sourceX: source.x,
    sourceY: source.y,
    targetX: target.x,
    targetY: target.y,
    sourcePosition: source.side ?? Position.Right,
    targetPosition: target.side ?? Position.Left,
  }, edge);
}

export function canonicalEdgeGeometry(
  props: EdgeGeometry,
  edge?: BoardEdge,
): EdgeGeometry {
  const source = edge?.sourcePoint ?? { x: props.sourceX, y: props.sourceY };
  const target = edge?.targetPoint ?? { x: props.targetX, y: props.targetY };
  return {
    sourceX: source.x,
    sourceY: source.y,
    targetX: target.x,
    targetY: target.y,
    sourcePosition: edge?.sourcePoint
      ? ((edge.sourceHandle as Position | undefined) ??
        directionToward(source, target))
      : props.sourcePosition,
    targetPosition: edge?.targetPoint
      ? ((edge.targetHandle as Position | undefined) ??
        directionToward(target, source))
      : props.targetPosition,
  };
}

export function translateEdge(
  geometry: EdgeGeometry,
  delta: EdgePoint,
): EdgeGeometry {
  // Clamp the common delta, preserving the line's length at board limits.
  const dx = Math.max(
    -LIMIT - Math.min(geometry.sourceX, geometry.targetX),
    Math.min(delta.x, LIMIT - Math.max(geometry.sourceX, geometry.targetX)),
  );
  const dy = Math.max(
    -LIMIT - Math.min(geometry.sourceY, geometry.targetY),
    Math.min(delta.y, LIMIT - Math.max(geometry.sourceY, geometry.targetY)),
  );
  return {
    ...geometry,
    sourceX: geometry.sourceX + dx,
    sourceY: geometry.sourceY + dy,
    targetX: geometry.targetX + dx,
    targetY: geometry.targetY + dy,
  };
}

export function endpointPatch(
  end: EdgeEnd,
  point: EdgePoint,
  side: Position,
  nodeId?: string,
): BoardEdgeGeometryPatch {
  return {
    [end]: nodeId,
    [`${end}Point`]: nodeId ? undefined : point,
    [`${end}Handle`]: side as BoardHandleSide,
  };
}

export function closestHandle(
  point: EdgePoint,
  nodes: BoardCanvasNode[],
  internal: (id: string) => InternalNode | undefined,
  radius: number,
): SnapHandle | undefined {
  let closest: SnapHandle | undefined;
  let distance = radius * radius;
  for (const node of nodes) {
    if (node.type !== "artifact" || node.hidden || node.connectable === false) continue;
    if (node.data?.kind === "shape" && node.data.shape?.type === "line") continue;
    const measured = internal(node.id);
    if (!measured) continue;
    const origin = measured.internals.positionAbsolute;
    const bounds = measured.internals.handleBounds;
    for (const handle of [
      ...(bounds?.source ?? []),
      ...(bounds?.target ?? []),
    ]) {
      if (!handle.id || !["top", "right", "bottom", "left"].includes(handle.id))
        continue;
      const x = origin.x + handle.x;
      const y = origin.y + handle.y;
      // Match XYFlow's edge anchor: the outer tip, not the handle's centre.
      const tip = {
        x:
          x +
          (handle.position === Position.Right
            ? handle.width
            : handle.position === Position.Left
              ? 0
              : handle.width / 2),
        y:
          y +
          (handle.position === Position.Bottom
            ? handle.height
            : handle.position === Position.Top
              ? 0
              : handle.height / 2),
      };
      const squared = (point.x - tip.x) ** 2 + (point.y - tip.y) ** 2;
      if (squared > distance) continue;
      closest = {
        nodeId: node.id,
        side: handle.id as BoardHandleSide,
        point: tip,
      };
      distance = squared;
    }
  }
  return closest;
}

export function pointAlongPath(
  path: PathMeasurement | null | undefined,
  position: number,
): EdgePoint | undefined {
  if (!path || typeof path.getTotalLength !== "function") return;
  try {
    const point = path.getPointAtLength(
      path.getTotalLength() * clampFraction(position),
    );
    return { x: point.x, y: point.y };
  } catch {
    return;
  }
}

// Sample once per drag. Calling SVG geometry methods hundreds of times per
// pointer event is particularly expensive on long, rounded connectors.
export function sampleEdgePath(path: PathMeasurement | null | undefined): EdgePoint[] {
  if (!path || typeof path.getTotalLength !== "function") return [];
  const length = path.getTotalLength();
  if (!Number.isFinite(length) || length <= 0) return [];
  const steps = Math.min(512, Math.max(32, Math.ceil(length / 6)));
  return Array.from({ length: steps + 1 }, (_, index) =>
    path.getPointAtLength(length * index / steps),
  );
}

export function closestPathPosition(
  path: PathMeasurement | EdgePoint[] | null | undefined,
  point: EdgePoint,
): number | undefined {
  const samples = Array.isArray(path) ? path : sampleEdgePath(path);
  if (samples.length < 2) return;
  let best = 0;
  let bestDistance = Infinity;
  for (let index = 1; index < samples.length; index++) {
    const a = samples[index - 1], b = samples[index];
    const dx = b.x - a.x, dy = b.y - a.y;
    const squared = dx * dx + dy * dy;
    const fraction = squared
      ? clampFraction(((point.x - a.x) * dx + (point.y - a.y) * dy) / squared)
      : 0;
    const candidateDistance =
      (a.x + fraction * dx - point.x) ** 2 + (a.y + fraction * dy - point.y) ** 2;
    if (candidateDistance < bestDistance) {
      best = (index - 1 + fraction) / (samples.length - 1);
      bestDistance = candidateDistance;
    }
  }
  return Math.round(best * 10000) / 10000;
}
