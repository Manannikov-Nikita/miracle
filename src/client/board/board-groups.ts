import type { NodeChange, NodePositionChange } from "@xyflow/react";
import {
  FRAME_SPACING_LIMIT,
  getBoardFrame,
  layoutBoardFrames,
} from "../../shared/board-frames";
import { getNodeVisualBounds, type Point } from "../../shared/board-geometry";
import { mapPadding } from "../../shared/board-padding";
import { resolveShape } from "../../shared/shapes";
import { resolveTextStyle } from "../../shared/text-style";
import type { BoardDocument, BoardNode } from "../../shared/types";
import type { ArtifactFlowNode } from "./ArtifactNode";

/** Membership is local to one canvas. A partial selection picks up its peers. */
export function groupSelectionIds(
  nodes: BoardNode[],
  selected: ReadonlySet<string>,
) {
  const ids = new Set(selected);
  if (!ids.size) return ids;
  const groups = new Set(
    nodes.flatMap((node) =>
      node.groupId && selected.has(node.id) ? [node.groupId] : [],
    ),
  );
  for (const node of nodes)
    if (node.groupId && groups.has(node.groupId)) ids.add(node.id);
  return ids;
}

export function assignGroup(
  nodes: BoardNode[],
  members: ReadonlySet<string>,
  groupId?: string,
) {
  return nodes.map((node) => {
    if (!members.has(node.id) || node.groupId === groupId) return node;
    const updated = { ...node };
    if (groupId) updated.groupId = groupId;
    else delete updated.groupId;
    return updated;
  });
}

// XYFlow collects drag items synchronously on pointer down, before it sees the
// expanded React selection. Fill in missing positions for a direct group drag.
export function groupDragChanges(
  nodes: BoardNode[],
  changes: NodeChange<ArtifactFlowNode>[],
  canEdit: (id: string) => boolean,
): NodeChange<ArtifactFlowNode>[] {
  if (
    !nodes.some((node) => node.groupId) ||
    !changes.some((c) => c.type === "position")
  )
    return changes;
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const blocked = new Set(
    nodes.flatMap((node) =>
      node.groupId && !canEdit(node.id) ? [node.groupId] : [],
    ),
  );
  const moving = new Map<
    string,
    { dx: number; dy: number; dragging?: boolean }
  >();
  const touched = new Set<string>();
  const result = changes.filter((change) => {
    if (change.type !== "position") return true;
    const node = byId.get(change.id);
    if (!node?.groupId) return true;
    if (blocked.has(node.groupId)) return false;
    if (change.position) {
      const bounds = getNodeVisualBounds(node);
      moving.set(node.groupId, {
        dx: change.position.x - bounds.x,
        dy: change.position.y - bounds.y,
        dragging: change.dragging,
      });
      touched.add(node.id);
    }
    return true;
  });
  for (const node of nodes) {
    const delta = node.groupId && moving.get(node.groupId);
    if (!delta || touched.has(node.id)) continue;
    const bounds = getNodeVisualBounds(node);
    const change: NodePositionChange = {
      type: "position",
      id: node.id,
      dragging: delta.dragging,
      position: { x: bounds.x + delta.dx, y: bounds.y + delta.dy },
    };
    result.push(change);
  }
  return result;
}

/** Always scale from the gesture's original document to avoid rounding drift. */
export function resizeGroup(
  document: BoardDocument,
  ids: ReadonlySet<string>,
  anchor: Point,
  factor: number,
): BoardDocument {
  if (!Number.isFinite(factor) || !ids.size) return document;
  let lower = 0,
    upper = Infinity;
  for (const node of document.nodes) {
    if (!ids.has(node.id)) continue;
    const width = node.width ?? 480,
      height = node.height ?? 300;
    lower = Math.max(lower, Math.min(1, 16 / Math.min(width, height)));
    upper = Math.min(upper, 10000 / width, 10000 / height);
  }
  const scale = Math.max(lower, Math.min(factor, upper));
  if (scale === 1) return document;
  const font = (size: number) => Math.min(144, Math.max(8, size * scale));
  const offset = (point: Point) => ({ x: point.x * scale, y: point.y * scale });
  const nodes = document.nodes.map((node) => {
    if (!ids.has(node.id)) return node;
    let data = node.data;
    const frame = getBoardFrame(data);
    if (frame) {
      data = {
        ...data,
        frame: {
          ...frame,
          padding: mapPadding(frame.padding, value => Math.min(FRAME_SPACING_LIMIT, value * scale)),
          gap: Math.min(FRAME_SPACING_LIMIT, frame.gap * scale),
        },
      };
    } else if (data.kind === "text") {
      const style = data.textStyle;
      data = {
        ...data,
        textStyle: {
          ...style,
          sizing: "fixed",
          fontSize: font(resolveTextStyle(style).fontSize),
          ...(style?.padding && {
            padding: mapPadding(style.padding, value => Math.min(64, Math.round(value * scale))),
          }),
        },
        textRuns: data.textRuns?.map((run) =>
          run.fontSize ? { ...run, fontSize: font(run.fontSize) } : run,
        ),
      };
    } else if (data.kind === "shape" && data.shape) {
      const style = resolveShape(data.shape);
      data = {
        ...data,
        shape: {
          ...data.shape,
          fontSize: font(style.fontSize),
          strokeWidth: Math.min(12, style.strokeWidth * scale),
        },
      };
    }
    return {
      ...node,
      data,
      position: {
        x: anchor.x + (node.position.x - anchor.x) * scale,
        y: anchor.y + (node.position.y - anchor.y) * scale,
      },
      width: (node.width ?? 480) * scale,
      height: (node.height ?? 300) * scale,
    };
  });
  const edges = document.edges.map((edge) =>
    edge.source &&
    edge.target &&
    ids.has(edge.source) &&
    ids.has(edge.target) &&
    (edge.bend || edge.labelOffset)
      ? {
          ...edge,
          bend: edge.bend && offset(edge.bend),
          labelOffset: edge.labelOffset && offset(edge.labelOffset),
        }
      : edge,
  );
  return { ...document, nodes: layoutBoardFrames(nodes), edges };
}
