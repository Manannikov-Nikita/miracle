import type { NodeChange } from "@xyflow/react";
import { isBoardTableCard } from "../../shared/board-card-heading";
import { frameSelectionIds, getBoardFrame } from "../../shared/board-frames";
import { getNodeVisualBounds } from "../../shared/board-geometry";
import { paddingSides, type BoardPadding } from "../../shared/board-padding";
import type { BoardDocument, BoardNode } from "../../shared/types";
import type { ArtifactFlowNode } from "./ArtifactNode";
import { scaleGroup } from "./board-groups";
import { visibleTableHeight } from "./flow-nodes";

/** Containment is local to this gesture. Never rewrite saved frame membership
 * when passing over another block or opening an existing board. */
export function frameGestureIds(
  nodes: BoardNode[],
  selected: ReadonlySet<string>,
  tableHeights?: Map<string, number>,
) {
  const ids = frameSelectionIds(nodes, selected);
  const frames = nodes.filter(node => ids.has(node.id) && getBoardFrame(node.data)?.layout === "free");
  if (!frames.length) return ids;
  const parents = new Map<string, string>();
  for (const node of nodes)
    for (const child of getBoardFrame(node.data)?.childIds ?? []) parents.set(child, node.id);
  const ancestors = new Set<string>();
  for (const frame of frames) {
    let parent = parents.get(frame.id);
    while (parent && !ancestors.has(parent)) {
      ancestors.add(parent);
      parent = parents.get(parent);
    }
  }
  const candidates = new Set<string>();
  const boxes = frames.map(node => ({ ...getNodeVisualBounds(node), slideId: node.slideId }));
  for (const node of nodes) {
    if (ids.has(node.id) || parents.has(node.id) || ancestors.has(node.id) || node.data.sourceOnly) continue;
    const height = visibleTableHeight(node, tableHeights);
    const bounds = getNodeVisualBounds(height ? { ...node, height } : node);
    if (boxes.some(box =>
      node.slideId === box.slideId &&
      bounds.x >= box.x && bounds.y >= box.y &&
      bounds.right <= box.right && bounds.bottom <= box.bottom &&
      // Coincident frames are peers, never each other's parents.
      (node.data.kind !== "frame" || bounds.x > box.x || bounds.y > box.y ||
        bounds.right < box.right || bounds.bottom < box.bottom)
    )) candidates.add(node.id);
  }
  // Don't pull a single block out of a group straddling the boundary.
  const partial = new Set(nodes.flatMap(node =>
    node.groupId && !ids.has(node.id) && !candidates.has(node.id) ? [node.groupId] : []));
  for (const node of nodes)
    if (candidates.has(node.id) && (!node.groupId || !partial.has(node.groupId))) ids.add(node.id);
  return frameSelectionIds(nodes, ids);
}

/** XYFlow sends only directly dragged positions. Use the same initial world
 * coordinates for all other members, including the final mouseup event. */
export function startFrameDrag(
  start: BoardNode[],
  changes: NodeChange<ArtifactFlowNode>[],
  tableHeights?: Map<string, number>,
) {
  const positions = changes.flatMap(c => c.type === "position" && c.position ? [c] : []);
  if (!positions.length) return;
  const moving = new Set(positions.map(item => item.id));
  const frame = start.find(node => moving.has(node.id) && node.data.kind === "frame");
  if (!frame) return;
  const ids = frameGestureIds(start, moving, tableHeights);
  const followers = start
    .filter(node => !moving.has(node.id) && ids.has(node.id))
    .map(node => ({ id: node.id, bounds: getNodeVisualBounds(node) }));
  if (!followers.length) return;
  return (incoming: NodeChange<ArtifactFlowNode>[]) => {
    const drag = incoming.find(c => c.type === "position" && c.id === frame.id);
    if (drag?.type !== "position" || !drag.position) return incoming;
    const dx = drag.position.x - frame.position.x;
    const dy = drag.position.y - frame.position.y;
    const result = [...incoming];
    for (const { id, bounds } of followers)
      result.push({
        type: "position",
        id,
        dragging: drag.dragging,
        position: { x: bounds.x + dx, y: bounds.y + dy },
      });
    return result;
  };
}

export function resizeFrameContents(
  source: BoardDocument,
  frame: BoardNode,
  members: ReadonlySet<string>,
  tableHeights?: Map<string, number>,
) {
  const original = source.nodes.find(node => node.id === frame.id)!;
  const scaleX = (frame.width ?? 480) / (original.width ?? 480);
  const scaleY = (frame.height ?? 300) / (original.height ?? 300);
  if (scaleX === 1 && scaleY === 1 &&
      original.position.x === frame.position.x && original.position.y === frame.position.y)
    return source;
  const ids = new Set(members);
  ids.delete(frame.id);
  const nodes = source.nodes.map(node => {
    if (node.id === frame.id) return frame;
    if (scaleY === 1 || !ids.has(node.id) || !isBoardTableCard(node.data)) return node;
    const height = visibleTableHeight(node, tableHeights) ?? node.height;
    return { ...node, height, data: { ...node.data, tableFillHeight: true } };
  });
  return scaleGroup({ ...source, nodes }, ids, original.position, frame.position, scaleX, scaleY);
}

function boundsWithPadding(
  members: BoardNode[],
  padding: BoardPadding,
  tableHeights?: Map<string, number>,
) {
  const { top, right, bottom, left } = paddingSides(padding);
  const bounds = members.map(node => {
    const height = visibleTableHeight(node, tableHeights);
    return getNodeVisualBounds(height ? { ...node, height } : node);
  });
  const x = Math.min(...bounds.map((box) => box.x)) - left;
  const y = Math.min(...bounds.map((box) => box.y)) - top;
  return {
    position: { x, y },
    width: Math.max(...bounds.map((box) => box.right)) - x + right,
    height: Math.max(...bounds.map((box) => box.bottom)) - y + bottom,
  };
}

/** Wrap the selected roots, preserving nested frames and their visual positions.
 * When siblings are wrapped, replace them in their original parent's order. */
export function wrapInFrame(
  nodes: BoardNode[],
  newFrame: BoardNode,
  selection: ReadonlySet<string>,
  tableHeights?: Map<string, number>,
) {
  const members = nodes.filter(
    (node) => selection.has(node.id) && node.slideId === newFrame.slideId,
  );
  const descendants = new Set(
    members.flatMap((node) => getBoardFrame(node.data)?.childIds ?? []),
  );
  const nested = frameSelectionIds(nodes, descendants);
  const roots = members.filter((node) => !nested.has(node.id));
  const spec = getBoardFrame(newFrame.data)!;
  if (!roots.length) return [...nodes, newFrame];
  const ids = new Set(roots.map((node) => node.id));
  const grouped = nodes.map((node) => {
    const frame = getBoardFrame(node.data);
    if (!frame || !frame.childIds.some((id) => ids.has(id))) return node;
    const groupedSiblings = roots.every((child) =>
      frame.childIds.includes(child.id),
    );
    const first = frame.childIds.find((id) => ids.has(id));
    const childIds = frame.childIds.flatMap((id) =>
      !ids.has(id)
        ? [id]
        : groupedSiblings && id === first
          ? [newFrame.id]
          : [],
    );
    return { ...node, data: { ...node.data, frame: { ...frame, childIds } } };
  });
  return [
    ...grouped,
    {
      ...newFrame,
      ...boundsWithPadding(roots, spec.padding, tableHeights),
      data: {
        ...newFrame.data,
        frame: { ...spec, childIds: roots.map((node) => node.id) },
      },
    },
  ];
}

/** Adding through the inspector brings an outside block into the free frame. */
export function updateFrameNode(nodes: BoardNode[], next: BoardNode, tableHeights?: Map<string, number>) {
  const old = getBoardFrame(nodes.find((node) => node.id === next.id)?.data);
  const frame = getBoardFrame(next.data);
  const padding = paddingSides(frame?.padding);
  const prior = paddingSides(old?.padding);
  if (frame?.layout === "free" && old && (
    padding.left !== prior.left || padding.top !== prior.top ||
    padding.right !== prior.right || padding.bottom !== prior.bottom
  )) {
    // Fit only on an explicit padding edit. Free frames remain manually resizable.
    const ids = new Set(frame.childIds);
    const members = nodes.filter((node) => ids.has(node.id));
    if (members.length) {
      const { position, width, height } = boundsWithPadding(members, frame.padding, tableHeights);
      const dx = next.position.x - position.x;
      const dy = next.position.y - position.y;
      return nodes.map((node) => {
        if (node.id === next.id) return { ...next, width, height };
        if (!ids.has(node.id)) return node;
        const { x, y } = node.position;
        return { ...node, position: { x: x + dx, y: y + dy } };
      });
    }
  }
  return nodes.map((node) => {
    if (node.id === next.id) return next;
    if (
      !frame ||
      frame.layout !== "free" ||
      !frame.childIds.includes(node.id) ||
      old?.childIds.includes(node.id)
    )
      return node;
    const bounds = getNodeVisualBounds(node);
    const parent = getNodeVisualBounds(next);
    if (
      bounds.x >= parent.x &&
      bounds.y >= parent.y &&
      bounds.right <= parent.right &&
      bounds.bottom <= parent.bottom
    )
      return node;
    return {
      ...node,
      position: {
        x: parent.x + padding.left + (node.position.x - bounds.x),
        y: parent.y + padding.top + (node.position.y - bounds.y),
      },
    };
  });
}
