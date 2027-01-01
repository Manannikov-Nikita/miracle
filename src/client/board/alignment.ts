import type { BoardNode, PresentationGrid } from "../../shared/types";
import {
  nearestPresentationGuide,
  PRESENTATION_SNAP_RADIUS,
} from "../../shared/presentation";
import { slideSnapLines } from "./presentation-grid";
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

type GuideKind = "grid" | "slide-center";

export type AlignmentGuide =
  | {
      kind?: GuideKind;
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

export type SnapAnchor = {
  delta: number;
  coordinate: number;
  target: Bounds;
  id: string;
  frame?: boolean;
  kind?: GuideKind;
};

type Snap = SnapAnchor & { offset?: number };

// Keep the slide center reachable even when a nearby grid line already
// matches an edge. Cap the capture distance at very small zoom levels.
export function slideCenterSnap(
  frame: SnapFrame,
  axis: Axis,
  threshold: number,
  ...candidates: number[]
): SnapAnchor | undefined {
  const end = axis === "x" ? frame.right : frame.bottom;
  const coordinate = (frame[axis] + end) / 2;
  let delta = Infinity;
  for (const anchor of candidates) {
    const distance = coordinate - anchor;
    if (Math.abs(distance) < Math.abs(delta)) delta = distance;
  }
  if (Math.abs(delta) > Math.min(threshold, PRESENTATION_SNAP_RADIUS)) return;
  return { delta, coordinate, target: frame, id: "", frame: true, kind: "slide-center" };
}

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
  grid?: ReturnType<typeof slideSnapLines>,
): Snap | undefined {
  let best: Snap | undefined;
  const movingAnchors = anchors(moving, axis);
  if (frame) {
    // On small selections more than one anchor can be in reach. Prefer
    // the midpoint on a tie, without changing ordinary object snapping.
    const [start, middle, end] = movingAnchors;
    const center = slideCenterSnap(frame, axis, threshold, middle, start, end);
    if (center) return center;
  }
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
          kind: "grid",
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
  const layout = slideSnapLines(grid, frame);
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
  layout?: ReturnType<typeof slideSnapLines>,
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
    anchor?.kind !== "slide-center" &&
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
  if (!spacingX && snapX && snapX.delta === dx) {
    const target = snapX.target;
    guides.push({
      kind: snapX.kind,
      axis: "x",
      coordinate: snapX.coordinate,
      from: snapX.frame ? target.y : Math.min(box.y + dy, target.y) - padding,
      to: snapX.frame
        ? target.bottom
        : Math.max(box.bottom + dy, target.bottom) + padding,
    });
  }
  guides.push(...xGuides);
  if (!spacingY && snapY && snapY.delta === dy) {
    const target = snapY.target;
    guides.push({
      kind: snapY.kind,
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
