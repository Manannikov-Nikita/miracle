import { memo, useMemo, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { useStore, ViewportPortal } from "@xyflow/react";
import { edgeLabelScale } from "./BoardEdgeView";
import BoardPanCard from "./BoardPanCard";
import BoardPanEdge from "./BoardPanEdge";
import { windowBoard, type BoardGraph, type PanWindow } from "./board-window";

// Keep captions in sync with live edges without reconciling all of the
// preview artwork on every pinch event.
function PanConnections({ children }: { children: ReactNode }) {
  const scale = useStore(state => edgeLabelScale(state.transform[2]));
  return <div style={{ "--board-edge-label-scale": scale } as CSSProperties}>{children}</div>;
}

// The viewport already carries the camera transform. Only paint objects
// outside the mounted window, without adding XYFlow drag handlers, observers
// or hundreds of new subscriptions while the user is moving.
export default memo(function BoardPanLayer({ pan, graph }: {
  pan: PanWindow; graph: BoardGraph;
}) {
  const paint = useSyncExternalStore(pan.subscribe, pan.snapshot);
  // React Flow adopts controlled props in an effect. Retire a preview in
  // the same render that mounts its live wrapper, not one commit earlier.
  const liveNodes = useStore(state => paint && state.nodes);
  const liveEdges = useStore(state => paint && state.edges);
  const extra = useMemo(() => {
    if (!paint || !liveNodes || !liveEdges) return;
    const region = windowBoard(graph, paint.area, null);
    const nodes = new Map(region.nodes.map(node => [node.id, node]));
    const mounted = new Set(liveNodes.map(node => node.id));
    const edges = new Set(liveEdges.map(item => item.id));
    return {
      cards: region.nodes.filter(node => !mounted.has(node.id) && !node.hidden),
      paths: region.edges.filter(item => !edges.has(item.edge.id)),
      nodes,
    };
  }, [paint, graph, liveNodes, liveEdges]);
  if (!paint || !extra || (!extra.cards.length && !extra.paths.length)) return null;
  return (
    <ViewportPortal>
      <div inert aria-hidden="true" className="board-pan-layer" style={{ pointerEvents: "none" }}>
        {!!extra.paths.length && <PanConnections>
          {extra.paths.map(({ edge, source, target }) => (
            <BoardPanEdge key={edge.id} edge={edge} source={extra.nodes.get(source)!} target={extra.nodes.get(target)!} />
          ))}
        </PanConnections>}
        {extra.cards.map(node => <BoardPanCard key={node.id} node={node} />)}
      </div>
    </ViewportPortal>
  );
});
