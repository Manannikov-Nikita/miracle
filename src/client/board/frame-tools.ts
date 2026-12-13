import { frameSelectionIds, getBoardFrame } from "../../shared/board-frames";
import { getNodeVisualBounds } from "../../shared/board-geometry";
import type { BoardNode } from "../../shared/types";

function boundsWithPadding(members: BoardNode[], padding: number) {
  const bounds = members.map(getNodeVisualBounds);
  const x = Math.min(...bounds.map((box) => box.x)) - padding;
  const y = Math.min(...bounds.map((box) => box.y)) - padding;
  return {
    position: { x, y },
    width: Math.max(...bounds.map((box) => box.right)) - x + padding,
    height: Math.max(...bounds.map((box) => box.bottom)) - y + padding,
  };
}

/** Wrap the selected roots, preserving nested frames and their visual positions.
 * When siblings are wrapped, replace them in their original parent's order. */
export function wrapInFrame(
  nodes: BoardNode[],
  newFrame: BoardNode,
  selection: ReadonlySet<string>,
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
      ...boundsWithPadding(roots, spec.padding),
      data: {
        ...newFrame.data,
        frame: { ...spec, childIds: roots.map((node) => node.id) },
      },
    },
  ];
}

/** Adding through the inspector brings an outside block into the free frame. */
export function updateFrameNode(nodes: BoardNode[], next: BoardNode) {
  const old = getBoardFrame(nodes.find((node) => node.id === next.id)?.data);
  const frame = getBoardFrame(next.data);
  if (frame?.layout === "free" && old && old.padding !== frame.padding) {
    // Fit only on an explicit padding edit. Free frames remain manually resizable.
    const ids = new Set(frame.childIds);
    const members = nodes.filter((node) => ids.has(node.id));
    if (members.length) {
      const { position, width, height } = boundsWithPadding(members, frame.padding);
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
        x: parent.x + frame.padding + (node.position.x - bounds.x),
        y: parent.y + frame.padding + (node.position.y - bounds.y),
      },
    };
  });
}
