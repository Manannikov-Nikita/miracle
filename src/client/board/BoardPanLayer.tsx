import { memo, useMemo, useSyncExternalStore, type CSSProperties } from "react";
import { ViewportPortal } from "@xyflow/react";
import { edgeLabelScale } from "./BoardEdgeView";
import BoardPanCard from "./BoardPanCard";
import BoardPanEdge from "./BoardPanEdge";
import { windowBoard, type BoardGraph, type PanWindow } from "./board-window";

// The viewport already carries the camera transform. Only paint objects
// outside the mounted window, without adding XYFlow drag handlers, observers
// or hundreds of new subscriptions while the user is moving.
export default memo(function BoardPanLayer({ pan, graph, live }: {
  pan: PanWindow; graph: BoardGraph; live: BoardGraph;
}) {
  const paint = useSyncExternalStore(pan.subscribe, pan.snapshot);
  const extra = useMemo(() => {
    if (!paint) return;
    const region = windowBoard(graph, paint.area, null);
    const nodes = new Map(region.nodes.map(node => [node.id, node]));
    const mounted = new Set(live.nodes.map(node => node.id));
    const edges = new Set(live.edges.map(item => item.edge.id));
    return {
      cards: region.nodes.filter(node => !mounted.has(node.id) && !node.hidden),
      paths: region.edges.filter(item => !edges.has(item.edge.id)),
      nodes,
    };
  }, [paint, graph, live]);
  if (!paint || !extra || (!extra.cards.length && !extra.paths.length)) return null;
  return (
    <ViewportPortal>
      <div inert aria-hidden="true" className="board-pan-layer" style={{
        pointerEvents: "none", "--board-edge-label-scale": edgeLabelScale(paint.zoom),
      } as CSSProperties}>
        {extra.paths.map(({ edge, source, target }) => (
          <BoardPanEdge key={edge.id} edge={edge} source={extra.nodes.get(source)!} target={extra.nodes.get(target)!} />
        ))}
        {extra.cards.map(node => <BoardPanCard key={node.id} node={node} />)}
      </div>
    </ViewportPortal>
  );
});
