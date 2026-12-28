import { getBoardFrame } from "./board-frames.js";
import type { BoardEdge, BoardNode } from "./types.js";
import { groupSelectionIds } from "./board-groups.js";

export type LayerMove = "up" | "down";

export function boardLayerStacks(
  nodes: BoardNode[],
  slideId: string | undefined,
) {
  const parents = new Map<string, string>();
  for (const node of nodes) {
    if (node.slideId !== slideId || node.data.sourceOnly) continue;
    for (const child of getBoardFrame(node.data)?.childIds ?? []) parents.set(child, node.id);
  }

  // Match toBoardFlow: artifacts share a stack, frames stack by nesting depth.
  const stacks = new Map<number, number[]>();
  nodes.forEach((node, index) => {
    if (node.slideId !== slideId || node.data.sourceOnly) return;
    let depth = -1;
    if (node.data.kind === "frame") {
      depth = 0;
      for (let id = parents.get(node.id); id && depth < nodes.length; id = parents.get(id)) depth++;
    }
    const stack = stacks.get(depth) ?? [];
    stack.push(index);
    stacks.set(depth, stack);
  });
  return stacks;
}

export function moveBoardLayers(
  nodes: BoardNode[],
  slideId: string | undefined,
  ids: ReadonlySet<string>,
  move: LayerMove,
): BoardNode[] {
  if (!ids.size) return nodes;
  const items = nodes.filter(node => node.slideId === slideId && !node.data.sourceOnly);
  const selected = groupSelectionIds(items, ids);
  const stacks = boardLayerStacks(nodes, slideId);

  // Keep the entire selection together if any member is already at its limit.
  for (const stack of stacks.values()) {
    if (move === "up") stack.reverse();
    if (selected.has(nodes[stack[0]].id)) return nodes;
  }

  let next = nodes;
  for (const stack of stacks.values()) {
    // Scan from the destination end. Insert each selected run just before
    // its neighbour. Only adjacent group members form a single neighbour.
    const ordered: BoardNode[] = [];
    let before = 0;
    let previousGroup: string | undefined;
    for (const index of stack) {
      const node = nodes[index];
      if (selected.has(node.id)) {
        ordered.splice(before++, 0, node);
      } else {
        if (!node.groupId || node.groupId !== previousGroup) before = ordered.length;
        ordered.push(node);
      }
      previousGroup = node.groupId;
    }
    stack.forEach((index, i) => {
      if (nodes[index] === ordered[i]) return;
      if (next === nodes) next = nodes.slice();
      next[index] = ordered[i];
    });
  }
  return next;
}

export function moveEdgeLayer(
  edges: BoardEdge[],
  slideId: string | undefined,
  id: string,
  move: LayerMove,
): BoardEdge[] {
  const index = edges.findIndex(edge => edge.id === id && edge.slideId === slideId);
  if (index < 0) return edges;
  const step = move === "up" ? 1 : -1;
  for (let i = index + step; i >= 0 && i < edges.length; i += step) {
    if (edges[i].slideId !== slideId) continue;
    const next = edges.slice();
    next[index] = edges[i];
    next[i] = edges[index];
    return next;
  }
  return edges;
}
