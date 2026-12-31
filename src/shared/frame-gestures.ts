import { isBoardTableCard } from "./board-card-heading.js";
import { frameSelectionIds, getBoardFrame } from "./board-frames.js";
import { getNodeVisualBounds } from "./board-geometry.js";
import { scaleGroup } from "./board-groups.js";
import type { BoardDocument, BoardNode } from "./types.js";

export function visibleTableSize(
  node: Pick<BoardNode, "id" | "width" | "height" | "data">,
  heights?: Map<string, number>,
  widths?: Map<string, number>,
) {
  const height = heights?.get(node.id);
  const width = widths?.get(node.id);
  if ((!height && !width) || !isBoardTableCard(node.data)) return;
  return {
    ...(height && (height > (node.height ?? 300) || !node.data.tableFillHeight) && { height }),
    ...(width && width > (node.width ?? 480) && { width }),
  };
}

/** Containment is local to this gesture. Never rewrite saved frame membership
 * when passing over another block or opening an existing board. */
export function frameGestureIds(
  nodes: BoardNode[],
  selected: ReadonlySet<string>,
  tableHeights?: Map<string, number>,
  tableWidths?: Map<string, number>,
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
    const size = visibleTableSize(node, tableHeights, tableWidths);
    const bounds = getNodeVisualBounds(size ? { ...node, ...size } : node);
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

export function resizeFrameContents(
  source: BoardDocument,
  frame: BoardNode,
  members: ReadonlySet<string>,
  tableHeights?: Map<string, number>,
  tableWidths?: Map<string, number>,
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
    if (!ids.has(node.id) || !isBoardTableCard(node.data)) return node;
    const size = visibleTableSize(node, tableHeights, tableWidths);
    return {
      ...node,
      ...(scaleX !== 1 && size?.width && { width: size.width }),
      ...(scaleY !== 1 && {
        height: size?.height ?? node.height,
        data: { ...node.data, tableFillHeight: true },
      }),
    };
  });
  // The frame already has its new geometry, but edges attached to it still
  // belong to the selection and must scale along with its contents.
  return scaleGroup({ ...source, nodes }, ids, original.position, frame.position, scaleX, scaleY, members);
}
