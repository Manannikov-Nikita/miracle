import type { NodeChange, NodePositionChange } from "@xyflow/react";
import { getNodeVisualBounds } from "../../shared/board-geometry";
import type { BoardNode } from "../../shared/types";
import type { ArtifactFlowNode } from "./ArtifactNode";

export * from "../../shared/board-groups";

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
