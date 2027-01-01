import { BaseEdge } from "@xyflow/react";
import { memo, useRef, type RefObject } from "react";
import type { BoardEdge } from "../../shared/types";
import { useBoardEdgePaint, useEdgeLabelPoint } from "./BoardEdgeView";
import { edgeGeometry, hasExactEdgeMidpoint } from "./edge-appearance";
import { flowEdgeGeometry, type BoardCanvasNode } from "./edge-flow";

function PanLabel({ edge, root, path, fallbackX, fallbackY, midpoint }: {
  edge: BoardEdge;
  root: RefObject<SVGSVGElement | null>;
  path: string;
  fallbackX: number;
  fallbackY: number;
  midpoint: boolean;
}) {
  const position = edge.labelPosition ?? 0.5;
  const point = useEdgeLabelPoint(root, position === 0.5 && midpoint ? undefined : edge, path, position);
  const left = (point?.x ?? fallbackX) + (edge.labelOffset?.x ?? 0);
  const top = (point?.y ?? fallbackY) + (edge.labelOffset?.y ?? 0);
  return <span className="board-edge-label" style={{ left, top, pointerEvents: "none" }}>{edge.label}</span>;
}

// The parent moves this whole layer. No camera subscriptions or interaction paths.
export default memo(function BoardPanEdge({ edge, source, target }: {
  edge: BoardEdge;
  source: BoardCanvasNode;
  target: BoardCanvasNode;
}) {
  const root = useRef<SVGSVGElement>(null);
  const { marker, line } = useBoardEdgePaint(edge);
  const geometry = flowEdgeGeometry(edge, source, target);
  if (!geometry) return null;
  const [path, fallbackX, fallbackY] = edgeGeometry(geometry, edge.appearance, edge.bend);
  return (
    <>
      <svg ref={root} width={1} height={1}
        style={{ position: "absolute", left: 0, top: 0, overflow: "visible", pointerEvents: "none" }}>
        {marker}
        <BaseEdge path={path} interactionWidth={0} {...line} />
      </svg>
      {edge.label && <PanLabel edge={edge} root={root} path={path} fallbackX={fallbackX} fallbackY={fallbackY}
        midpoint={hasExactEdgeMidpoint(geometry, edge.appearance, edge.bend)} />}
    </>
  );
});
