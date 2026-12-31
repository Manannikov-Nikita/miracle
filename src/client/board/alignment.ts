import type { BoardNode, PresentationGrid } from "../../shared/types";
import {
  nearestPresentationGuide,
  presentationGridLines,
  PRESENTATION_SNAP_RADIUS,
} from "../../shared/presentation";
import { getNodeVisualBounds } from "./shape-geometry";
import { withTableSize, type TableMeasurements } from "./flow-nodes";
import {
  unionBounds as bounds,
  updatePositions,
} from "../../shared/board-layout";
import {
  nearestSpacingSnap,
  spacingGuides,
  type SnapAxis,
  type SnapBounds,
  type SnapTarget,
  type SpacingGuide,
  type SpacingSnap,
} from "./equal-spacing";

export {
  alignBoardNodes,
  type AlignmentAction,
} from "../../shared/board-layout";

export type AlignmentGuide =
  | {
      kind?: "grid";
      distance?: never;
      axis: SnapAxis;
      coordinate: number;
      from: number;
      to: number;
    }
  | SpacingGuide;

type Axis = SnapAxis;
export type SnapFrame = SnapBounds;
type Bounds = SnapBounds;

type Snap = {
  delta: number;
  coordinate: number;
  target: Bounds;
  id: string;
  frame?: boolean;
  grid?: boolean;
  offset?: number;
};

function anchors(box: Bounds, axis: Axis): number[] {
  const start = box[axis];
  const end = axis === "x" ? box.right : box.bottom;
  return [start, (start + end) / 2, end];
}

/** Ease into the guide from its outer radius, then lock the edge exactly. */
export function presentationSnapOffset({
  delta,
  radius,
}: {
  delta: number;
  radius: number;
}) {
  const distance = Math.abs(delta);
  if (distance >= radius) return undefined;
  const pull = Math.min(1, (radius - distance) / (radius * 0.36));
  return pull === 1 ? delta : delta * pull * pull * (3 - 2 * pull);
}

function nearestSnap(
  moving: Bounds,
  stationary: readonly SnapTarget[],
  axis: Axis,
  threshold: number,
  frame?: SnapFrame,
  grid?: ReturnType<typeof presentationGridLines>,
): Snap | undefined {
  let best: Snap | undefined;
  const movingAnchors = anchors(moving, axis);
  for (const { id, bounds: targetBounds } of stationary) {
    for (const coordinate of anchors(targetBounds, axis)) {
      for (const anchor of movingAnchors) {
        const delta = coordinate - anchor;
        if (Math.abs(delta) > threshold) continue;
        // Coordinate and id break equal-distance ties independently of document order.
        if (
          !best ||
          Math.abs(delta) < Math.abs(best.delta) ||
          (Math.abs(delta) === Math.abs(best.delta) &&
            (coordinate < best.coordinate ||
              (coordinate === best.coordinate &&
                id.localeCompare(best.id) < 0)))
        ) {
          best = { delta, coordinate, target: targetBounds, id };
        }
      }
    }
  }
  if (frame) {
    const end = axis === "x" ? "right" : "bottom";
    for (const coordinate of [frame[axis], frame[end]]) {
      for (const anchor of [moving[axis], moving[end]]) {
        const delta = coordinate - anchor;
        if (Math.abs(delta) > threshold) continue;
        if (
          !best ||
          Math.abs(delta) < Math.abs(best.delta) ||
          (Math.abs(delta) === Math.abs(best.delta) &&
            (!best.frame || coordinate < best.coordinate))
        )
          best = { delta, coordinate, target: frame, id: "", frame: true };
      }
    }
  }
  if (grid) {
    const guide = nearestPresentationGuide(moving, axis, grid[axis], threshold);
    if (guide && (!best || Math.abs(guide.delta) <= Math.abs(best.delta))) {
      const offset = presentationSnapOffset(guide);
      if (offset !== undefined)
        return {
          delta: guide.delta,
          coordinate: guide.coordinate,
          offset,
          target: grid.frame,
          id: "",
          frame: true,
          grid: true,
        };
    }
  }
  return best;
}

export function snapBoardNodes(
  nodes: BoardNode[],
  movingIds: ReadonlySet<string>,
  zoom: number,
  frame?: SnapFrame,
  grid?: PresentationGrid,
  tables?: TableMeasurements,
): { nodes: BoardNode[]; guides: AlignmentGuide[] } {
  const moving = nodes.filter((node) => movingIds.has(node.id));
  const stationary = nodes.filter((node) => !movingIds.has(node.id));
  const layout = grid?.snap ? presentationGridLines(grid) : undefined;
  if (!moving.length || (!stationary.length && !frame && !layout))
    return { nodes, guides: [] };

  const box = bounds(moving.map(node => getNodeVisualBounds(withTableSize(node, tables))));
  const { dx, dy, guides } = snapBoardBounds(
    box, boardSnapTargets(stationary, tables), zoom, frame, layout,
  );
  const positions = new Map(
    moving.map((node) => [
      node.id,
      { x: node.position.x + dx, y: node.position.y + dy },
    ]),
  );
  return { nodes: updatePositions(nodes, positions), guides };
}

export function boardSnapTargets(stationary: readonly BoardNode[], tables?: TableMeasurements): SnapTarget[] {
  return stationary.map((node) => ({
    id: node.id,
    bounds: getNodeVisualBounds(withTableSize(node, tables)),
  }));
}

// Previews and existing nodes use the same anchors, gap rules and screen radius.
export function snapBoardBounds(
  box: Bounds,
  targets: readonly SnapTarget[],
  zoom: number,
  frame?: SnapFrame,
  layout?: ReturnType<typeof presentationGridLines>,
) {
  const scale = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const threshold = layout
    ? Math.min(PRESENTATION_SNAP_RADIUS, 6 / scale)
    : 6 / scale;
  const snapX = nearestSnap(box, targets, "x", threshold, frame, layout);
  const snapY = nearestSnap(box, targets, "y", threshold, frame, layout);
  const preferredSpacing = (
    spacing: SpacingSnap | undefined,
    anchor: Snap | undefined,
  ) =>
    spacing &&
    (!anchor || Math.abs(spacing.delta) + 1e-9 < Math.abs(anchor.delta))
      ? spacing
      : undefined;
  const candidateX = nearestSpacingSnap(box, targets, "x", threshold);
  const candidateY = nearestSpacingSnap(box, targets, "y", threshold);
  let spacingX = preferredSpacing(candidateX, snapX);
  let spacingY = preferredSpacing(candidateY, snapY);
  let dx: number;
  let dy: number;
  let xGuides: SpacingGuide[];
  let yGuides: SpacingGuide[];
  // A perpendicular correction can close the shared strip. Revert any
  // invalid spacing candidate and validate the remaining one again.
  for (;;) {
    dx = spacingX?.delta ?? snapX?.offset ?? snapX?.delta ?? 0;
    dy = spacingY?.delta ?? snapY?.offset ?? snapY?.delta ?? 0;
    const final = {
      x: box.x + dx,
      y: box.y + dy,
      right: box.right + dx,
      bottom: box.bottom + dy,
    };
    // A gap can share an anchor's exact position without overriding it.
    const x = candidateX && Math.abs(candidateX.delta - dx) <= 1e-9;
    const y = candidateY && Math.abs(candidateY.delta - dy) <= 1e-9;
    xGuides = x ? spacingGuides(candidateX, final, targets, "x") : [];
    yGuides = y ? spacingGuides(candidateY, final, targets, "y") : [];
    if (spacingX && !xGuides.length) spacingX = undefined;
    else if (spacingY && !yGuides.length) spacingY = undefined;
    else break;
  }
  const padding = 8 / scale;
  const guides: AlignmentGuide[] = [];
  if (!spacingX && snapX && (!snapX.grid || snapX.delta === dx)) {
    const target = snapX.target;
    guides.push({
      ...(snapX.grid ? { kind: "grid" as const } : {}),
      axis: "x",
      coordinate: snapX.coordinate,
      from: snapX.frame ? target.y : Math.min(box.y + dy, target.y) - padding,
      to: snapX.frame
        ? target.bottom
        : Math.max(box.bottom + dy, target.bottom) + padding,
    });
  }
  guides.push(...xGuides);
  if (!spacingY && snapY && (!snapY.grid || snapY.delta === dy)) {
    const target = snapY.target;
    guides.push({
      ...(snapY.grid ? { kind: "grid" as const } : {}),
      axis: "y",
      coordinate: snapY.coordinate,
      from: snapY.frame ? target.x : Math.min(box.x + dx, target.x) - padding,
      to: snapY.frame
        ? target.right
        : Math.max(box.right + dx, target.right) + padding,
    });
  }
  guides.push(...yGuides);
  return { dx, dy, guides };
}
