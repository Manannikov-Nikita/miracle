import { z } from "zod";
import { resolveRoleColor, roleColorSchema, type RoleColors } from "./color-roles.js";
import { mapPadding, paddingSchema, paddingSides } from "./board-padding.js";
import { getNodeVisualBounds, type VisualBounds } from "./board-geometry.js";
import { BOARD_NODE_LIMIT } from "./board-limits.js";
import type { BoardNode, BoardNodeData } from "./types.js";

export const FRAME_SPACING_LIMIT = 500;
export const boardFrameSchema = z
  .object({
    background: roleColorSchema,
    cornerRadius: z.number().min(0).max(200).optional(),
    lockAspectRatio: z.boolean().optional(),
    layout: z.enum(["free", "row", "column"]),
    padding: paddingSchema(z.number().min(0).max(FRAME_SPACING_LIMIT)),
    gap: z.number().min(0).max(FRAME_SPACING_LIMIT),
    childIds: z.array(z.string().min(1).max(200)).max(BOARD_NODE_LIMIT - 1),
  })
  .strict();
export type BoardFrame = z.infer<typeof boardFrameSchema>;

/** Older artifacts can have unrelated passthrough metadata under the same key. */
export function getBoardFrame(
  data: BoardNodeData | undefined,
): BoardFrame | undefined {
  return data?.kind === "frame" ? data.frame : undefined;
}

/** The immediate frame supplies the surface under chart labels and table cells. */
export function frameChildSurfaces(nodes: readonly BoardNode[], colors?: RoleColors) {
  const surfaces = new Map<string, string>();
  for (const node of nodes) {
    const frame = getBoardFrame(node.data);
    if (!frame) continue;
    const fill = colors ? resolveRoleColor(frame.background, colors) : frame.background;
    for (const id of frame.childIds) surfaces.set(id, fill);
  }
  return surfaces;
}

export function changedFrameMembers(before?: BoardFrame, after?: BoardFrame) {
  const previous = new Set(before?.childIds);
  const next = new Set(after?.childIds);
  return [...new Set([...previous, ...next])].filter(
    (id) => previous.has(id) !== next.has(id),
  );
}

export function frameSelectionIds(
  nodes: BoardNode[],
  selected: ReadonlySet<string>,
) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const result = new Set(selected);
  for (const id of result)
    for (const child of getBoardFrame(byId.get(id)?.data)?.childIds ?? [])
      result.add(child);
  return result;
}

export function frameMembershipError(nodes: BoardNode[]): string | undefined {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const parents = new Map<string, string>();
  for (const node of nodes) {
    for (const childId of getBoardFrame(node.data)?.childIds ?? []) {
      const child = byId.get(childId);
      if (!child || child.slideId !== node.slideId)
        return "Фрейм и все его блоки должны быть на одном холсте.";
      if (parents.has(childId))
        return "Блок может входить только в один фрейм и только один раз.";
      parents.set(childId, node.id);
    }
  }
  const done = new Set<string>();
  for (const id of parents.keys()) {
    const path = new Set<string>();
    let cursor: string | undefined = id;
    while (cursor && !done.has(cursor)) {
      if (path.has(cursor)) return "Фрейм не может содержать сам себя.";
      path.add(cursor);
      cursor = parents.get(cursor);
    }
    for (const visited of path) done.add(visited);
  }
}

/** Clone the entire artifact, including independent IDs for all its frame members. */
export function copyFrameNode(
  node: BoardNode,
  ids: ReadonlyMap<string, string>,
  groupIds: Map<string, string>,
  scale = 1,
): BoardNode {
  const copy = structuredClone(node);
  copy.id = ids.get(node.id)!;
  if (copy.data.linkedTableId)
    copy.data.linkedTableId = ids.get(copy.data.linkedTableId) ?? copy.data.linkedTableId;
  if (node.groupId) {
    copy.groupId = groupIds.get(node.groupId) ?? crypto.randomUUID();
    groupIds.set(node.groupId, copy.groupId);
  }
  const frame = getBoardFrame(copy.data);
  if (frame) {
    frame.childIds = frame.childIds.map((id) => ids.get(id)!);
    frame.gap *= scale;
    frame.padding = mapPadding(frame.padding, (value) => value * scale);
  }
  return copy;
}

export function layoutBoardFrames(nodes: BoardNode[]): BoardNode[] {
  return reconcileFrameNodes(nodes, nodes);
}

/** Positions are always world coordinates. Size nested layouts inside out,
 * then position children from their resolved parent, exactly once per edit. */
export function reconcileFrameNodes(
  previousNodes: BoardNode[],
  nextNodes: BoardNode[],
): BoardNode[] {
  if (!nextNodes.some((node) => node.data.kind === "frame")) return nextNodes;
  const before = new Map(previousNodes.map((node) => [node.id, node]));
  const current = new Map(nextNodes.map((node) => [node.id, node]));
  // Remove only references invalidated by an actual deletion in this change.
  // Leave erroneous incoming references for the document validator.
  for (const node of nextNodes) {
    const frame = getBoardFrame(node.data);
    if (!frame) continue;
    const childIds = frame.childIds.filter(
      (id) => current.has(id) || !before.has(id),
    );
    if (childIds.length !== frame.childIds.length)
      current.set(node.id, {
        ...node,
        data: { ...node.data, frame: { ...frame, childIds } },
      });
  }
  const prepared = [...current.values()];
  if (frameMembershipError(prepared)) return prepared;
  const childIds = new Set(
    prepared.flatMap((node) => getBoardFrame(node.data)?.childIds ?? []),
  );
  // Only frames consume their children's bounds. Unrelated standalone
  // blocks need no layout work when a frame is present elsewhere.
  const roots = prepared.filter((node) => getBoardFrame(node.data) && !childIds.has(node.id));
  const localBounds = new Map<string, VisualBounds>();
  const measure = (id: string) => {
    let node = current.get(id)!;
    const frame = getBoardFrame(node.data);
    if (frame) {
      const members = frame.childIds.map(measure);
      if (frame.layout !== "free" && members.length) {
        const horizontal = frame.layout === "row";
        const { top, right, bottom, left } = paddingSides(frame.padding);
        const widths = members.map((box) => box.right - box.x);
        const heights = members.map((box) => box.bottom - box.y);
        const sum = (sizes: number[]) =>
          sizes.reduce((n, size) => n + size, 0) +
          frame.gap * (sizes.length - 1);
        const width = Math.max(
          1,
          left + right + (horizontal ? sum(widths) : Math.max(...widths)),
        );
        const height = Math.max(
          1,
          top + bottom +
            (horizontal ? Math.max(...heights) : sum(heights)),
        );
        if (width !== node.width || height !== node.height) {
          node = { ...node, width, height };
          current.set(id, node);
        }
      }
    }
    // Independent of world coordinates: repeated saves cannot accumulate
    // rounding error when placing rotated members at a different origin.
    const bounds = getNodeVisualBounds({ ...node, position: { x: 0, y: 0 } });
    localBounds.set(id, bounds);
    return bounds;
  };
  const place = (id: string, position: BoardNode["position"]) => {
    let node = current.get(id)!;
    const initial = node.position;
    if (initial.x !== position.x || initial.y !== position.y) {
      node = { ...node, position };
      current.set(id, node);
    }
    const frame = getBoardFrame(node.data);
    if (!frame) return;
    const previous = before.get(id);
    // Resizing from the top or left changes the frame's origin without moving
    // its contents. Only inherit a translation introduced by an outer frame.
    const resized = previous && ((previous.width ?? 480) !== (node.width ?? 480) ||
      (previous.height ?? 300) !== (node.height ?? 300));
    const old = previous && !resized ? previous.position : initial;
    const padding = paddingSides(frame.padding);
    let x = position.x + padding.left;
    let y = position.y + padding.top;
    for (const childId of frame.childIds) {
      const child = current.get(childId)!;
      const previousChild = before.get(childId)?.position ?? child.position;
      if (frame.layout === "free") {
        const explicitlyMoved =
          previousChild.x !== child.position.x ||
          previousChild.y !== child.position.y;
        place(
          childId,
          explicitlyMoved
            ? child.position
            : {
                x: child.position.x + (position.x - old.x),
                y: child.position.y + (position.y - old.y),
              },
        );
      } else {
        const bounds = localBounds.get(childId)!;
        place(childId, { x: x - bounds.x, y: y - bounds.y });
        if (frame.layout === "row") x += bounds.right - bounds.x + frame.gap;
        else y += bounds.bottom - bounds.y + frame.gap;
      }
    }
  };
  for (const root of roots) measure(root.id);
  for (const root of roots) place(root.id, root.position);
  return nextNodes.every((node) => current.get(node.id) === node)
    ? nextNodes
    : nextNodes.map((node) => current.get(node.id)!);
}
