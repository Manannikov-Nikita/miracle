import { applyNodeChanges, type NodeChange } from "@xyflow/react";
import { isBoardTableCard } from "../../shared/board-card-heading";
import { visibleTableSize } from "../../shared/frame-gestures";
import type { BoardNode } from "../../shared/types";
import type { ArtifactFlowNode } from "./ArtifactNode";
import { getNodeRotation, getNodeVisualBounds } from "./shape-geometry";

export const tableHeaderDragSelector =
  ".board-table-column-drag, .board-table-draggable-grid .ag-header";
const boardTableDragSelector =
  `[data-board-table-card]:not(.board-artifact-selected), ${tableHeaderDragSelector}`;

export type TableMeasurements = {
  scope: string;
  heights: Map<string, number>;
  widths: Map<string, number>;
};

// Retain the painted size through selection and position changes without
// replacing the authored viewport when the content grows or shrinks.
export function updateTableMeasurements(
  previous: TableMeasurements | undefined,
  scope: string,
  nodes: BoardNode[],
  changes: NodeChange<ArtifactFlowNode>[],
) {
  const current = previous?.scope === scope ? previous : undefined;
  const tables = new Map(nodes.filter(node => isBoardTableCard(node.data)).map(node => [node.id, node]));
  const heights = new Map(current?.heights);
  const widths = new Map(current?.widths);
  for (const change of changes) {
    if (change.type !== "dimensions" || change.resizing !== undefined || !change.dimensions) continue;
    const { height, width } = change.dimensions;
    const table = tables.get(change.id);
    if (!table || height <= 0 || width <= 0) continue;
    if (height !== (table.height ?? 300)) heights.set(table.id, height);
    else heights.delete(table.id);
    if (width > Math.round(table.width ?? 480)) widths.set(table.id, width);
    else widths.delete(table.id);
  }
  for (const sizes of [heights, widths])
    for (const id of sizes.keys()) if (!tables.has(id)) sizes.delete(id);
  const unchanged = (next: Map<string, number>, prior?: Map<string, number>) =>
    next.size === (prior?.size ?? 0) && [...next].every(([id, value]) => prior?.get(id) === value);
  if (unchanged(heights, current?.heights) && unchanged(widths, current?.widths)) return previous;
  return { scope, heights, widths };
}

export { visibleTableSize };

export function withTableSize(node: BoardNode, tables?: TableMeasurements) {
  const size = visibleTableSize(node, tables?.heights, tables?.widths);
  return size ? { ...node, ...size } : node;
}

// Board nodes are immutable. Retain at most the two selection variants per
// live node without keeping discarded documents or history entries alive.
const flowNodes = new WeakMap<
  BoardNode,
  { selected?: ArtifactFlowNode; unselected?: ArtifactFlowNode }
>();

function needsLocalFrame(node: BoardNode) {
  return node.data.kind === "shape" || getNodeRotation(node) !== 0;
}

export function toArtifactFlowNode(
  node: BoardNode,
  selected: string | null | ReadonlySet<string>,
): ArtifactFlowNode {
  const isSelected =
    typeof selected === "string"
      ? node.id === selected
      : !!selected?.has(node.id);
  const variant = isSelected ? "selected" : "unselected";
  let cached = flowNodes.get(node);
  if (cached?.[variant]) return cached[variant];
  // The local frame and projected data are identical for both variants.
  const other = cached?.unselected ?? cached?.selected;
  if (cached && other) {
    const result = { ...other, selected: isSelected };
    cached[variant] = result;
    return result;
  }
  const width = node.width ?? 480;
  const height = node.height ?? 300;
  const visible = getNodeVisualBounds(node);
  const projected = needsLocalFrame(node);
  const renderedWidth = projected
    ? Math.max(0.001, visible.right - visible.x)
    : width;
  const renderedHeight = projected
    ? Math.max(0.001, visible.bottom - visible.y)
    : height;
  const result: ArtifactFlowNode = {
    ...node,
    ...(projected && {
      position: { x: visible.x, y: visible.y },
      width: renderedWidth,
      height: renderedHeight,
      data: {
        ...node.data,
        // Runtime only: original local frame inside the tight painted bounds.
        shapeFrame: {
          x: node.position.x - visible.x,
          y: node.position.y - visible.y,
          width,
          height,
        },
      },
      className: node.data.kind === "shape" ? "board-flow-shape" : `board-flow-rotated-${node.data.kind}`,
    }),
    ...(node.data.kind === "drawing" && { className: "board-flow-drawing" }),
    selected: isSelected,
    dragHandle:
      node.data.kind === "frame" || node.data.kind === "note" || node.data.kind === "markdown" ||
      node.data.kind === "function-plot" || node.data.kind === "drawing"
        ? `.board-artifact-${node.data.kind}`
        : node.data.kind === "shape"
          ? ".board-shape-content"
          : node.data.kind === "image"
            ? ".board-image-content"
            : node.data.kind === "text"
              ? ".board-text-content"
              : `.board-node-header, [data-captionless-chart] > .board-node-body, ${boardTableDragSelector}`,
    // These nodes have explicit sizes. React Flow resets internal measurements
    // when controlled nodes change, so the resizer needs them on every render.
    measured: { width: renderedWidth, height: renderedHeight },
    style: {
      width: renderedWidth,
      height: renderedHeight,
      // XYFlow sets this inline; CSS alone cannot disable its empty hit box.
      ...((projected || node.data.kind === "drawing") && { pointerEvents: "none" }),
    },
  };
  if (!cached) {
    cached = {};
    flowNodes.set(node, cached);
  }
  cached[variant] = result;
  return result;
}

export function applyBoardNodeChanges(
  changes: NodeChange<ArtifactFlowNode>[],
  nodes: BoardNode[],
): BoardNode[] {
  if (!changes.length) return nodes;
  const previous = new Map(nodes.map((node) => [node.id, node]));
  const layoutChanges = changes.map((change) => {
    if (change.type !== "position" || !change.position) return change;
    const node = previous.get(change.id);
    if (!node || !needsLocalFrame(node)) return change;
    const visible = getNodeVisualBounds(node);
    const dx = change.position.x - visible.x;
    const dy = change.position.y - visible.y;
    return {
      ...change,
      position: {
        x: node.position.x + dx,
        y: node.position.y + dy,
      },
    };
  });
  const result = applyNodeChanges(
    layoutChanges,
    nodes as ArtifactFlowNode[],
  ).map((changed) => {
    const old = previous.get(changed.id);
    if (changed === old) return old;
    const {
      selected: _,
      dragging: __,
      measured: ___,
      resizing: ____,
      ...node
    } = changed;
    const keys = Object.keys(node) as (keyof BoardNode)[];
    // Runtime selection/measurement/drag flags and identical coordinates do
    // not constitute a persisted edit, including the final drag callback.
    if (
      old &&
      keys.length === Object.keys(old).length &&
      keys.every((key) =>
        key === "position"
          ? node.position.x === old.position.x &&
            node.position.y === old.position.y
          : node[key] === old[key],
      )
    )
      return old;
    return node as BoardNode;
  });
  return result.length === nodes.length &&
    result.every((node, index) => node === nodes[index])
    ? nodes
    : result;
}
