import type { NodeChange, NodePositionChange } from "@xyflow/react";
import { getNodeVisualBounds } from "../../shared/board-geometry";
import type { BoardNode } from "../../shared/types";
import type { ArtifactFlowNode } from "./ArtifactNode";
import type { BoardCanvasNode } from "./edge-flow";
import { touchesContour } from "./marquee-geometry";

export * from "../../shared/board-groups";

// Use the full projected scene, not just the current batch in React Flow.
// The same hit test and group expansion drive the preview and mouseup.
export function marqueeSelection(
  nodes: readonly BoardCanvasNode[],
  start: { x: number; y: number },
  end: { x: number; y: number },
) {
  const left = Math.min(start.x, end.x), right = Math.max(start.x, end.x);
  const top = Math.min(start.y, end.y), bottom = Math.max(start.y, end.y);
  const box = { x: left, y: top, right, bottom };
  const selected = new Set<string>();
  const groups = new Set<string>();
  for (const node of nodes) {
    if (node.type !== "artifact" || node.hidden || node.selectable === false || node.data.sourceOnly) continue;
    const { x, y } = node.position;
    const width = node.measured?.width ?? node.width ?? 0;
    const height = node.measured?.height ?? node.height ?? 0;
    if (x > right || y > bottom || x + width < left || y + height < top) continue;
    if (x < left || y < top || x + width > right || y + height > bottom) {
      // Frames must be enclosed. A marquee drawn inside a larger background
      // object should not pick it up until the user actually touches its edge.
      if (node.data.kind === "frame") continue;
      if (node.data.shapeFrame || node.data.kind === "shape") {
        if (!touchesContour(node, box)) continue;
      } else if (x < left && y < top && x + width > right && y + height > bottom) continue;
    }
    selected.add(node.id);
    if (node.groupId) groups.add(node.groupId);
  }
  if (groups.size) for (const node of nodes) {
    if (node.type === "artifact" && node.groupId && groups.has(node.groupId) &&
        !node.hidden && node.selectable !== false && !node.data.sourceOnly) selected.add(node.id);
  }
  return selected;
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
