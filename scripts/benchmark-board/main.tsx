import { createRoot } from "react-dom/client";
import { ConnectionMode, MiniMap, type ReactFlowInstance } from "@xyflow/react";
import { benchmarkBoard } from "./fixtures";
import { measureBoard } from "./measure";
import BoardFlow from "../../src/client/board/BoardFlow";
import ArtifactNode, { BoardActions } from "../../src/client/board/ArtifactNode";
import BoardEdgeView, { type BoardFlowEdge } from "../../src/client/board/BoardEdgeView";
import { toBoardFlow, type BoardCanvasNode } from "../../src/client/board/edge-flow";
import "@xyflow/react/dist/style.css";
import "../../src/client/styles.css";
import "../../src/client/board/board-base.css";
import "../../src/client/board/board.css";

const noop = () => {};
const params = new URLSearchParams(location.search);
const count = params.get("count") === "1000" ? 1000 : 400;
const initial = params.has("overview") ? 0.15 : 1;
const scene = document.getElementById("scene")!;
const report = document.getElementById("results")!;
const root = createRoot(scene);
async function run() {
  const { nodes, edges } = benchmarkBoard(count, initial);
  const graph = toBoardFlow({ schemaVersion: 1, nodes, edges }, new Set());
  const links: BoardFlowEdge[] = graph.edges.map(({ source, target, edge }) => ({
    id: edge.id, source, target, type: "board", sourceHandle: "right", targetHandle: "left",
    data: { edge, editable: true, editing: false, onChange: noop, onEdit: noop,
      onGeometryChange: noop, onFinishEdit: noop, onClose: noop },
  }));
  const start = performance.now();
  const flow = await new Promise<ReactFlowInstance<BoardCanvasNode, BoardFlowEdge>>(resolve => {
    root.render(
      <div className="board-workspace"><div className="board-canvas" style={{ height: "100%" }}>
        <BoardActions.Provider value={{ boardId: "benchmark", editable: true, update: noop,
          remove: noop, openSource: noop, inspect: noop, metadata: noop, resize: noop, resizeStart: noop }}>
          <BoardFlow gestureScope="benchmark" nodes={graph.nodes} edges={links}
            connectionMode={ConnectionMode.Loose}
            nodeTypes={{ artifact: ArtifactNode }} edgeTypes={{ board: BoardEdgeView }}
            defaultViewport={{ x: 0, y: 0, zoom: initial }} minZoom={0.15} maxZoom={2}
            panOnScroll zoomOnDoubleClick={false} onInit={resolve}>
            <MiniMap position="top-right" style={{ width: 120, height: 75 }} />
          </BoardFlow>
        </BoardActions.Provider>
      </div></div>,
    );
  });
  const result = await measureBoard(scene, flow, count, initial, start);
  report.textContent = JSON.stringify(result);
}
run().catch(error => { report.textContent = String(error); });
