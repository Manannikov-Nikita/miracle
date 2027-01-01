import {
  nearestPresentationGuide,
  PRESENTATION_SNAP_RADIUS,
} from "../../shared/presentation";
import { slideSnapLines } from "./presentation-grid";
import type { BoardNode, PresentationGrid } from "../../shared/types";
import {
  presentationSnapOffset,
  slideCenterSnap,
  type AlignmentGuide,
  type SnapAnchor,
  type SnapFrame,
} from "./alignment";
import { getNodeVisualBounds } from "./shape-geometry";
import { textBlockMinimum } from "./text-block-layout";

export type ResizeSides = {
  left?: boolean;
  right?: boolean;
  top?: boolean;
  bottom?: boolean;
};

export type ResizeSize = { width: number; height: number };
export const TABLE_RESIZE_MAXIMUM = 10_000;
export const TABLE_RESIZE_MINIMUM = { width: 280, height: 180 };
type ResizeRectangle = ResizeSize & { x: number; y: number };

export function tableResizeMaximum(measured?: ResizeSize): ResizeSize {
  const width = measured?.width;
  return {
    width: width !== undefined && Number.isFinite(width) && width > 0
      ? Math.min(width, TABLE_RESIZE_MAXIMUM)
      : TABLE_RESIZE_MAXIMUM,
    height: TABLE_RESIZE_MAXIMUM,
  };
}

export function limitTableResize(
  raw: ResizeRectangle,
  start: ResizeRectangle,
  sides: ResizeSides,
  maximum: ResizeSize,
  visibleHeight = start.height,
  minimumWidth = 0,
  minimumHeight = 0,
): { rectangle: ResizeRectangle; snapSides: ResizeSides } {
  // An unscrollable grid can outgrow the document's saved size on either axis.
  const movesX = minimumWidth <= TABLE_RESIZE_MAXIMUM &&
    Boolean(sides.left) !== Boolean(sides.right) && raw.width !== start.width;
  const movesY = minimumHeight <= TABLE_RESIZE_MAXIMUM &&
    Boolean(sides.top) !== Boolean(sides.bottom) && raw.height !== start.height;
  const width = movesX
    ? Math.min(maximum.width, Math.max(minimumWidth || TABLE_RESIZE_MINIMUM.width, raw.width))
    : start.width;
  // XYFlow may start from the saved viewport limit, above the visible last row.
  const requestedHeight = visibleHeight + (raw.height - start.height);
  const minHeight = Math.max(minimumHeight, Math.min(TABLE_RESIZE_MINIMUM.height, visibleHeight));
  const height = movesY
    ? Math.min(maximum.height, Math.max(minHeight, requestedHeight))
    : visibleHeight;
  const snapX = movesX && width === raw.width;
  const snapY = movesY && height === requestedHeight;
  return {
    rectangle: {
      x:
        sides.left && width !== start.width
          ? start.x + start.width - width
          : start.x,
      y:
        sides.top && height !== visibleHeight
          ? start.y + visibleHeight - height
          : start.y,
      width,
      height,
    },
    // Let the pointer reach either limit even near a guide on that axis.
    snapSides: {
      left: snapX && sides.left,
      right: snapX && sides.right,
      top: snapY && sides.top,
      bottom: snapY && sides.bottom,
    },
  };
}

type Axis = "x" | "y";
type Snap = SnapAnchor & { locked?: boolean };

function size(node: BoardNode, axis: Axis): number {
  return axis === "x" ? (node.width ?? 480) : (node.height ?? 300);
}

function nearestSnap(
  stationary: BoardNode[],
  axis: Axis,
  edge: number,
  opposite: number,
  isStart: boolean,
  limits: { minimum: number; maximum: number },
  threshold: number,
  frame?: SnapFrame,
  grid?: ReturnType<typeof slideSnapLines>,
): Snap | undefined {
  const canSnapTo = (coordinate: number) => {
    const nextSize = isStart ? opposite - coordinate : coordinate - opposite;
    return nextSize >= limits.minimum && nextSize <= limits.maximum;
  };
  if (frame) {
    const center = slideCenterSnap(frame, axis, threshold, edge);
    if (center && canSnapTo(center.coordinate)) return center;
  }
  let best: Snap | undefined;
  for (const target of stationary) {
    const box = getNodeVisualBounds(target);
    const start = box[axis];
    const length = box[axis === "x" ? "right" : "bottom"] - start;
    for (const coordinate of [start, start + length / 2, start + length]) {
      const delta = coordinate - edge;
      if (Math.abs(delta) > threshold || !canSnapTo(coordinate)) continue;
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
      if (Math.abs(delta) > threshold || !canSnapTo(coordinate)) continue;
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
    const lines = grid[axis].filter(canSnapTo);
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
          kind: "grid",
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
  sides: ResizeSides & { proportional?: boolean },
  zoom: number,
  frame?: SnapFrame,
  grid?: PresentationGrid,
  maximum?: ResizeSize,
  tableStartHeight = Infinity,
  tableMinimumWidth = 0,
  tableMinimumHeight = 0,
): { nodes: BoardNode[]; guides: AlignmentGuide[] } {
  const moving = nodes.find((node) => node.id === nodeId);
  const stationary = nodes.filter((node) => node.id !== nodeId);
  const layout = slideSnapLines(grid, frame);
  if (!moving || (!stationary.length && !frame && !layout))
    return { nodes, guides: [] };

  const scale = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const width = size(moving, "x");
  const height = size(moving, "y");
  const right = moving.position.x + width;
  const bottom = moving.position.y + height;
  const markdown = moving.data.kind === "markdown";
  const freeformMinimum = moving.data.kind === "text" ? textBlockMinimum(moving.data) : 40;
  const freeform =
    (!moving.slideId && moving.data.view === "chart") ||
    moving.data.kind === "shape" ||
    moving.data.kind === "text" ||
    moving.data.kind === "note" ||
    moving.data.kind === "image" ||
    moving.data.kind === "frame";
  const { proportional } = sides;
  const maxWidth = maximum?.width ?? (proportional ? 10_000 : Infinity);
  const maxHeight = maximum?.height ?? (proportional ? 10_000 : Infinity);
  const minWidth = Math.min(
    freeform ? freeformMinimum : markdown ? 240 : tableMinimumWidth || TABLE_RESIZE_MINIMUM.width,
    maxWidth,
  );
  const minHeight = Math.max(tableMinimumHeight, Math.min(
    freeform ? freeformMinimum : markdown ? 140 : TABLE_RESIZE_MINIMUM.height,
    tableStartHeight,
    maxHeight,
  ));
  // A proportional snap must fit the limits on both axes at once.
  const xLimits = { minimum: minWidth, maximum: maxWidth };
  const yLimits = { minimum: minHeight, maximum: maxHeight };
  if (proportional) {
    xLimits.minimum = Math.max(minWidth, minHeight * width / height);
    xLimits.maximum = Math.min(maxWidth, maxHeight * width / height);
    yLimits.minimum = Math.max(minHeight, minWidth * height / width);
    yLimits.maximum = Math.min(maxHeight, maxWidth * height / width);
  }
  // A resize handle controls one edge on each axis at most.
  let snapX =
    Boolean(sides.left) !== Boolean(sides.right)
      ? nearestSnap(
          stationary,
          "x",
          sides.left ? moving.position.x : right,
          sides.left ? right : moving.position.x,
          Boolean(sides.left),
          xLimits,
          6 / scale,
          frame,
          layout,
        )
      : undefined;
  let snapY =
    Boolean(sides.top) !== Boolean(sides.bottom)
      ? nearestSnap(
          stationary,
          "y",
          sides.top ? moving.position.y : bottom,
          sides.top ? bottom : moving.position.y,
          Boolean(sides.top),
          yLimits,
          6 / scale,
          frame,
          layout,
        )
      : undefined;

  let nextWidth = snapX?.delta
    ? sides.left ? right - snapX.coordinate : snapX.coordinate - moving.position.x
    : width;
  let nextHeight = snapY?.delta
    ? sides.top ? bottom - snapY.coordinate : snapY.coordinate - moving.position.y
    : height;
  if (proportional && (snapX || snapY)) {
    // Choose the closest scale. Show two guides only if both agree on it.
    const sx = nextWidth / width;
    const sy = nextHeight / height;
    if (Math.abs(sx - sy) > 1e-10) {
      if (!snapY || (snapX && Math.abs(sx - 1) <= Math.abs(sy - 1))) {
        nextHeight = Math.max(minHeight, Math.min(maxHeight, nextWidth * height / width));
        snapY = undefined;
      } else {
        nextWidth = Math.max(minWidth, Math.min(maxWidth, nextHeight * width / height));
        snapX = undefined;
      }
    }
  }
  const changedX = nextWidth !== width;
  const changedY = nextHeight !== height;
  const x = sides.left && changedX ? snapX?.coordinate ?? right - nextWidth : moving.position.x;
  const y = sides.top && changedY ? snapY?.coordinate ?? bottom - nextHeight : moving.position.y;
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
      kind: snapX.kind,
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
      kind: snapY.kind,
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
