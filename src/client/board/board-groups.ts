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
import type { BoardDocument, BoardEdge, BoardNode } from "../../shared/types";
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

export function selectionEdges(nodes: BoardNode[], edges: BoardEdge[], ids: ReadonlySet<string>) {
  if (!ids.size) return [];
  const slideId = nodes.find(node => ids.has(node.id))?.slideId;
  const groups = new Set(nodes.flatMap(node =>
    node.groupId && ids.has(node.id) ? [node.groupId] : []));
  return edges.filter(edge =>
    edge.slideId === slideId &&
    (!edge.source || ids.has(edge.source)) &&
    (!edge.target || ids.has(edge.target)) &&
    ((edge.source && edge.target) || (edge.groupId && groups.has(edge.groupId))));
}

/** Shift loose endpoints along with the group. Attached ends follow XYFlow handles. */
export function moveGroupEdges(
  before: BoardNode[],
  after: BoardNode[],
  edges: BoardEdge[],
  changed: Set<string>,
  slideId?: string,
) {
  if (!edges.some(edge => edge.groupId)) return edges;
  const positions = new Map(after.map(node => [node.id, node.position]));
  const deltas = new Map<string, Point>();
  const removed = new Set<string>();
  for (const node of before) {
    if (!node.groupId || node.slideId !== slideId) continue;
    const position = positions.get(node.id);
    if (!position) {
      removed.add(node.groupId);
      continue;
    }
    deltas.set(node.groupId, {
      x: position.x - node.position.x,
      y: position.y - node.position.y,
    });
  }
  let modified = false;
  const result = edges.flatMap(edge => {
    if (!edge.groupId || edge.slideId !== slideId) return [edge];
    const delta = deltas.get(edge.groupId);
    if (!delta && removed.has(edge.groupId)) {
      modified = true;
      changed.add(edge.id);
      return [];
    }
    if (!delta || (!delta.x && !delta.y)) return [edge];
    const move = (point: Point) => ({ x: point.x + delta.x, y: point.y + delta.y });
    modified = true;
    changed.add(edge.id);
    return [{
      ...edge,
      sourcePoint: edge.sourcePoint && move(edge.sourcePoint),
      targetPoint: edge.targetPoint && move(edge.targetPoint),
    }];
  });
  return modified ? result : edges;
}

export function copyGroupEdge(
  edge: BoardEdge,
  ids: ReadonlyMap<string, string>,
  groups: ReadonlyMap<string, string>,
  scale = 1,
  offset: Point = { x: 0, y: 0 },
): BoardEdge {
  const distance = (point: Point) => ({ x: point.x * scale, y: point.y * scale });
  const position = (point: Point) => ({
    x: offset.x + point.x * scale,
    y: offset.y + point.y * scale,
  });
  return {
    ...structuredClone(edge),
    id: crypto.randomUUID(),
    groupId: edge.groupId && groups.get(edge.groupId),
    source: edge.source && ids.get(edge.source),
    target: edge.target && ids.get(edge.target),
    sourcePoint: edge.sourcePoint && position(edge.sourcePoint),
    targetPoint: edge.targetPoint && position(edge.targetPoint),
    bend: edge.bend && distance(edge.bend),
    labelOffset: edge.labelOffset && distance(edge.labelOffset),
  };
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
  return scaleGroup(document, ids, anchor, anchor, scale, scale);
}

/** Free frames can stretch on one axis. Keep type and strokes undistorted. */
export function scaleGroup(
  document: BoardDocument,
  ids: ReadonlySet<string>,
  from: Point,
  to: Point,
  scaleX: number,
  scaleY: number,
): BoardDocument {
  const scale = Math.min(scaleX, scaleY);
  const font = (size: number) => Math.min(144, Math.max(8, size * scale));
  const offset = (point: Point) => ({ x: point.x * scaleX, y: point.y * scaleY });
  const point = (p: Point) => ({
    x: to.x + (p.x - from.x) * scaleX,
    y: to.y + (p.y - from.y) * scaleY,
  });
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
      };
    } else if (data.kind === "note" && data.textStyle?.fontSize !== undefined) {
      data = {
        ...data,
        textStyle: { ...data.textStyle, fontSize: font(data.textStyle.fontSize) },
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
    if (scale !== 1 && data.textRuns?.some(run => run.fontSize !== undefined))
      data = {
        ...data,
        textRuns: data.textRuns.map(run => run.fontSize ? { ...run, fontSize: font(run.fontSize) } : run),
      };
    return {
      ...node,
      data,
      position: point(node.position),
      width: (node.width ?? 480) * scaleX,
      height: (node.height ?? 300) * scaleY,
    };
  });
  const selected = new Set(selectionEdges(document.nodes, document.edges, ids));
  const edges = document.edges.map((edge) =>
    selected.has(edge) && (edge.bend || edge.labelOffset || edge.sourcePoint || edge.targetPoint)
      ? {
          ...edge,
          sourcePoint: edge.sourcePoint && point(edge.sourcePoint),
          targetPoint: edge.targetPoint && point(edge.targetPoint),
          bend: edge.bend && offset(edge.bend),
          labelOffset: edge.labelOffset && offset(edge.labelOffset),
        }
      : edge,
  );
  return { ...document, nodes: layoutBoardFrames(nodes), edges };
}
