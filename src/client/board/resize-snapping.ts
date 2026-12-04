import {
  nearestPresentationGuide,
  presentationGridLines,
  PRESENTATION_SNAP_RADIUS,
} from "../../shared/presentation";
import type { BoardNode, PresentationGrid } from "../../shared/types";
import {
  presentationSnapOffset,
  type AlignmentGuide,
  type SnapFrame,
} from "./alignment";
import { getNodeVisualBounds } from "./shape-geometry";

export type ResizeSides = {
  left?: boolean;
  right?: boolean;
  top?: boolean;
  bottom?: boolean;
};

type Axis = "x" | "y";
type Snap = {
  coordinate: number;
  delta: number;
  target: SnapFrame;
  id: string;
  frame?: boolean;
  grid?: boolean;
  locked?: boolean;
};

function size(node: BoardNode, axis: Axis): number {
  return axis === "x" ? (node.width ?? 480) : (node.height ?? 300);
}

function nearestSnap(
  stationary: BoardNode[],
  axis: Axis,
  edge: number,
  opposite: number,
  isStart: boolean,
  minimum: number,
  threshold: number,
  frame?: SnapFrame,
  grid?: ReturnType<typeof presentationGridLines>,
): Snap | undefined {
  let best: Snap | undefined;
  for (const target of stationary) {
    const box = getNodeVisualBounds(target);
    const start = box[axis];
    const length = box[axis === "x" ? "right" : "bottom"] - start;
    for (const coordinate of [start, start + length / 2, start + length]) {
      const delta = coordinate - edge;
      const nextSize = isStart ? opposite - coordinate : coordinate - opposite;
      if (Math.abs(delta) > threshold || nextSize < minimum) continue;
      if (
        !best ||
        Math.abs(delta) < Math.abs(best.delta) ||
        (Math.abs(delta) === Math.abs(best.delta) &&
          (coordinate < best.coordinate ||
            (coordinate === best.coordinate &&
              target.id.localeCompare(best.id) < 0)))
      ) {
        best = {
          coordinate,
          delta,
          target: box,
          id: target.id,
        };
      }
    }
  }
  if (frame) {
    for (const coordinate of [
      frame[axis],
      frame[axis === "x" ? "right" : "bottom"],
    ]) {
      const delta = coordinate - edge;
      const nextSize = isStart ? opposite - coordinate : coordinate - opposite;
      if (Math.abs(delta) > threshold || nextSize < minimum) continue;
      if (
        !best ||
        Math.abs(delta) < Math.abs(best.delta) ||
        (Math.abs(delta) === Math.abs(best.delta) &&
          (!best.frame || coordinate < best.coordinate))
      )
        best = { coordinate, delta, target: frame, id: "", frame: true };
    }
  }
  if (grid) {
    const lines = grid[axis].filter(
      (coordinate) =>
        (isStart ? opposite - coordinate : coordinate - opposite) >= minimum,
    );
    // Only the moving edge participates. The opposite edge stays fixed.
    const point = { x: edge, y: edge, right: edge, bottom: edge };
    const guide = nearestPresentationGuide(
      point,
      axis,
      lines,
      Math.min(threshold, PRESENTATION_SNAP_RADIUS),
    );
    if (guide && (!best || Math.abs(guide.delta) <= Math.abs(best.delta))) {
      const offset = presentationSnapOffset(guide);
      if (offset !== undefined)
        return {
          coordinate: offset === guide.delta ? guide.coordinate : edge + offset,
          delta: offset,
          target: grid.frame,
          id: "",
          frame: true,
          grid: true,
          locked: offset === guide.delta,
        };
    }
  }
  return best;
}

/** Snap a raw resize result while keeping the opposite edges anchored. */
export function snapResizedNode(
  nodes: BoardNode[],
  nodeId: string,
  sides: ResizeSides,
  zoom: number,
  frame?: SnapFrame,
  grid?: PresentationGrid,
): { nodes: BoardNode[]; guides: AlignmentGuide[] } {
  const moving = nodes.find((node) => node.id === nodeId);
  const stationary = nodes.filter((node) => node.id !== nodeId);
  const layout = grid?.snap ? presentationGridLines(grid) : undefined;
  if (!moving || (!stationary.length && !frame && !layout))
    return { nodes, guides: [] };

  const scale = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const width = size(moving, "x");
  const height = size(moving, "y");
  const right = moving.position.x + width;
  const bottom = moving.position.y + height;
  const markdown = moving.data.kind === "markdown";
  const freeform =
    moving.data.kind === "shape" ||
    moving.data.kind === "text" ||
    moving.data.kind === "image" ||
    moving.data.kind === "frame";
  // A resize handle controls one edge on each axis at most.
  const snapX =
    Boolean(sides.left) !== Boolean(sides.right)
      ? nearestSnap(
          stationary,
          "x",
          sides.left ? moving.position.x : right,
          sides.left ? right : moving.position.x,
          Boolean(sides.left),
          freeform ? 40 : markdown ? 240 : 280,
          6 / scale,
          frame,
          layout,
        )
      : undefined;
  const snapY =
    Boolean(sides.top) !== Boolean(sides.bottom)
      ? nearestSnap(
          stationary,
          "y",
          sides.top ? moving.position.y : bottom,
          sides.top ? bottom : moving.position.y,
          Boolean(sides.top),
          freeform ? 40 : markdown ? 140 : 180,
          6 / scale,
          frame,
          layout,
        )
      : undefined;

  const x = sides.left && snapX ? snapX.coordinate : moving.position.x;
  const y = sides.top && snapY ? snapY.coordinate : moving.position.y;
  const nextWidth = snapX
    ? sides.left
      ? right - x
      : snapX.coordinate - x
    : width;
  const nextHeight = snapY
    ? sides.top
      ? bottom - y
      : snapY.coordinate - y
    : height;
  const changedX = Boolean(snapX && snapX.delta !== 0);
  const changedY = Boolean(snapY && snapY.delta !== 0);
  const resized =
    changedX || changedY
      ? {
          ...moving,
          position:
            x === moving.position.x && y === moving.position.y
              ? moving.position
              : { x, y },
          ...(changedX ? { width: nextWidth } : {}),
          ...(changedY ? { height: nextHeight } : {}),
        }
      : moving;
  const result =
    resized === moving
      ? nodes
      : nodes.map((node) => (node === moving ? resized : node));

  const padding = 8 / scale;
  const guides: AlignmentGuide[] = [];
  if (snapX && snapX.locked !== false) {
    guides.push({
      ...(snapX.grid ? { kind: "grid" as const } : {}),
      axis: "x",
      coordinate: snapX.coordinate,
      from: snapX.frame
        ? snapX.target.y
        : Math.min(y, snapX.target.y) - padding,
      to: snapX.frame
        ? snapX.target.bottom
        : Math.max(y + nextHeight, snapX.target.bottom) + padding,
    });
  }
  if (snapY && snapY.locked !== false) {
    guides.push({
      ...(snapY.grid ? { kind: "grid" as const } : {}),
      axis: "y",
      coordinate: snapY.coordinate,
      from: snapY.frame
        ? snapY.target.x
        : Math.min(x, snapY.target.x) - padding,
      to: snapY.frame
        ? snapY.target.right
        : Math.max(x + nextWidth, snapY.target.right) + padding,
    });
  }
  return { nodes: result, guides };
}
