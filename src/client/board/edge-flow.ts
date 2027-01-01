import { getBoardFrame } from "../../shared/board-frames";
import { hasBoardCardHeading } from "../../shared/board-card-heading";
import { Position, type Node } from "@xyflow/react";
import type {
  BoardDocument,
  BoardEdge,
  BoardHandleSide,
} from "../../shared/types";
import type { ArtifactFlowNode } from "./ArtifactNode";
import { toArtifactFlowNode } from "./flow-nodes";
import { isAlignedSegment } from "./edge-appearance";
import { documentEdgeGeometry } from "./edge-geometry";
import { marqueeNode } from "./marquee-geometry";

export type EdgeAnchorFlowNode = Node<Record<string, never>, "edge-anchor">;
export type BoardCanvasNode = ArtifactFlowNode | EdgeAnchorFlowNode;

// Restore local frames for rotated endpoints. Loose ends live on the edge itself.
export function flowEdgeGeometry(edge: BoardEdge, source: BoardCanvasNode, target: BoardCanvasNode) {
  const nodes = [];
  if (source.type === "artifact") nodes.push(marqueeNode(source));
  if (target.type === "artifact") nodes.push(marqueeNode(target));
  return documentEdgeGeometry(edge, nodes);
}

// At low zoom, promoting a viewport full of curved SVGs or wide selection
// strokes can be much more expensive than painting at display size. Decide
// once per graph, including previews outside the currently mounted window.
export function hasDenseEdgeLayer(graph: ReturnType<typeof toBoardFlow>) {
  if (graph.edges.length <= 20) return false;
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  let count = 0;
  for (const { edge, source, target } of graph.edges) {
    const a = nodes.get(source), b = nodes.get(target);
    if (!a || !b) continue;
    if (!(a.selected && b.selected)) {
      if (edge.appearance?.path === "straight") continue;
      if (!edge.bend) {
        const geometry = flowEdgeGeometry(edge, a, b);
        if (!geometry || isAlignedSegment(geometry)) continue;
      }
    }
    if (++count > 20) return true;
  }
  return false;
}

const highlights = new WeakMap<BoardCanvasNode, BoardCanvasNode>();
export function withSourceHighlight(node: BoardCanvasNode): BoardCanvasNode {
  const cached = highlights.get(node);
  if (cached) return cached;
  const highlighted = {
    ...node,
    className: node.className ? node.className + " board-source-related" : "board-source-related",
  };
  highlights.set(node, highlighted);
  return highlighted;
}

function visibleSourceId(node: BoardCanvasNode) {
  if (
    node.type !== "artifact" ||
    node.hidden ||
    node.style?.opacity === 0 ||
    node.data.sourceOnly ||
    !hasBoardCardHeading(node.data)
  ) return;
  // Independent tables can share a SQL snapshot, but not their edits or filters.
  return node.data.linkedTableId ?? node.id;
}

export function relatedSourceNodeIds(nodes: readonly BoardCanvasNode[]): ReadonlySet<string> {
  const sources = new Set<string>();
  const related = new Set<string>();
  for (const node of nodes) {
    if (!node.selected) continue;
    const source = visibleSourceId(node);
    if (source) sources.add(source);
  }
  if (!sources.size) return related;
  for (const node of nodes) {
    if (node.selected) continue;
    const source = visibleSourceId(node);
    if (source && sources.has(source)) related.add(node.id);
  }
  return related;
}

const positions: Record<BoardHandleSide, Position> = {
  top: Position.Top,
  right: Position.Right,
  bottom: Position.Bottom,
  left: Position.Left,
};

// React Flow requires two nodes to render an edge. Free ends use invisible,
// runtime-only anchors; the saved document contains only their coordinates.
export function toBoardFlow(
  document: BoardDocument,
  selected: ReadonlySet<string>,
) {
  const parents = new Map(
    document.nodes.flatMap((node) =>
      (getBoardFrame(node.data)?.childIds ?? []).map(
        (id) => [id, node.id] as const,
      ),
    ),
  );
  const nodes: BoardCanvasNode[] = document.nodes.map((node) => {
    const flow = toArtifactFlowNode(node, selected);
    if (node.data.kind !== "frame") return flow;
    // React Flow raises selected nodes by 1000. Keep nested backgrounds
    // above their ancestors even while an ancestor is selected.
    let depth = 0;
    let parent = parents.get(node.id);
    while (parent && depth < document.nodes.length) {
      depth++;
      parent = parents.get(parent);
    }
    return { ...flow, zIndex: -1024 * (document.nodes.length - depth) };
  });
  const used = new Set(nodes.map((node) => node.id));
  const endpoint = (edge: BoardEdge, end: "source" | "target") => {
    const point = edge[end === "source" ? "sourcePoint" : "targetPoint"];
    if (!point) return edge[end]!;
    let id = `__edge-anchor:${edge.id}:${end}`;
    while (used.has(id)) id += ":";
    used.add(id);
    const side =
      edge[end === "source" ? "sourceHandle" : "targetHandle"] ??
      (end === "source" ? "right" : "left");
    nodes.push({
      id,
      type: "edge-anchor",
      position: { ...point },
      data: {},
      width: 1,
      height: 1,
      measured: { width: 1, height: 1 },
      hidden: true,
      draggable: false,
      selectable: false,
      connectable: false,
      deletable: false,
      focusable: false,
      handles: [
        {
          id: side,
          type: "source",
          position: positions[side],
          x: 0,
          y: 0,
          width: 0,
          height: 0,
        },
      ],
    });
    return id;
  };
  const edges = document.edges.map((edge) => ({
    edge,
    source: endpoint(edge, "source"),
    target: endpoint(edge, "target"),
  }));
  return { nodes, edges };
}

// Key order and absent defaults are irrelevant when deciding whether a drag
// still applies to the same geometry after a remote document update.
export function edgeGeometryKey(edge: BoardEdge) {
  return JSON.stringify([
    edge.source ?? null,
    edge.target ?? null,
    edge.sourceHandle ?? "right",
    edge.targetHandle ?? "left",
    edge.sourcePoint?.x ?? null,
    edge.sourcePoint?.y ?? null,
    edge.targetPoint?.x ?? null,
    edge.targetPoint?.y ?? null,
    edge.labelPosition ?? 0.5,
    edge.labelOffset?.x ?? 0,
    edge.labelOffset?.y ?? 0,
    edge.bend?.x ?? null,
    edge.bend?.y ?? null,
    edge.appearance?.path ?? "smoothstep",
  ]);
}
