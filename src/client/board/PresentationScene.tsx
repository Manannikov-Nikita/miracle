import { colorScheme, useAppearance } from "../appearance";
import { useRoleColors } from "../colors/role-colors";
import { frameChildSurfaces } from "../../shared/board-frames";
import { memo, useId, useMemo } from "react";
import { ConnectionMode, ReactFlow, ReactFlowProvider } from "@xyflow/react";
import type { BoardDocument, PresentationSlide } from "../../shared/types";
import { presentationSize } from "../../shared/presentation";
import ArtifactNode from "./ArtifactNode";
import { BoardActions } from "./board-actions";
import BoardEdgeView, { type BoardFlowEdge } from "./BoardEdgeView";
import { toBoardFlow, type BoardCanvasNode } from "./edge-flow";
import { presentationSlideContent } from "./presentation-model";

const noop = () => {};
const staticNodeTypes = { artifact: ArtifactNode, "edge-anchor": () => null };
const staticEdgeTypes = { board: BoardEdgeView };
const noSelection = new Set<string>();

function PresentationScene({
  document,
  boardId,
  slide,
  scale = 1,
  inspectCharts = false,
}: {
  document: BoardDocument;
  boardId: string;
  slide: PresentationSlide;
  scale?: number;
  inspectCharts?: boolean;
}) {
  const scheme = colorScheme(useAppearance());
  const roleColors = useRoleColors();
  const flowId = useId();
  const { width, height } = presentationSize(slide);
  const viewport = useMemo(() => ({ x: 0, y: 0, zoom: scale }), [scale]);
  const frameSurfaces = useMemo(
    () => frameChildSurfaces(document.nodes, roleColors),
    [document.nodes, roleColors],
  );
  const actions = useMemo(
    () => ({
      boardId,
      editable: false,
      presentation: true,
      slideSize: { width, height },
      roleColors,
      inspectPresentationCharts: inspectCharts,
      slideBackground: slide.background,
      slideGradientEnd: slide.backgroundGradient?.endColor,
      frameSurfaces,
      reportChartStatus: false,
      update: noop,
      remove: noop,
      openSource: noop,
      inspect: noop,
      metadata: noop,
      resizeStart: noop,
      resize: noop,
    }),
    [boardId, width, height, slide.background, slide.backgroundGradient?.endColor, inspectCharts, frameSurfaces, roleColors],
  );
  const scene = useMemo(() => {
    const elements = presentationSlideContent(document, slide.id);
    const rendered = toBoardFlow({ ...document, ...elements }, noSelection);
    const edges = rendered.edges.map(
      ({ edge, source, target }): BoardFlowEdge => ({
        ...edge,
        source,
        target,
        sourceHandle: edge.sourceHandle ?? "right",
        targetHandle: edge.targetHandle ?? "left",
        type: "board",
        data: {
          edge,
          editable: false,
          editing: false,
          onEdit: noop,
          onFinishEdit: noop,
          onChange: noop,
          onGeometryChange: noop,
          onClose: noop,
        },
      }),
    );
    return { nodes: rendered.nodes, edges };
  }, [document, slide.id]);
  return (
    <ReactFlowProvider>
      <BoardActions.Provider value={actions}>
        <ReactFlow<BoardCanvasNode, BoardFlowEdge>
          id={flowId}
          className="presentation-readonly-flow"
          colorMode={scheme}
          viewport={viewport}
          minZoom={Math.min(scale, 0.005)}
          maxZoom={Math.max(scale, 2)}
          nodes={scene.nodes}
          edges={scene.edges}
          nodeTypes={staticNodeTypes}
          edgeTypes={staticEdgeTypes}
          // Both ends use source handles, including the anchors for free arrows.
          connectionMode={ConnectionMode.Loose}
          nodesDraggable={false}
          nodesConnectable={false}
          nodesFocusable={false}
          edgesFocusable={false}
          elementsSelectable={false}
          panOnDrag={false}
          panOnScroll={false}
          zoomOnDoubleClick={false}
          zoomOnScroll={false}
          zoomOnPinch={false}
          preventScrolling={false}
          deleteKeyCode={null}
          selectionKeyCode={null}
          multiSelectionKeyCode={null}
          panActivationKeyCode={null}
          zoomActivationKeyCode={null}
          proOptions={{ hideAttribution: true }}
        />
      </BoardActions.Provider>
    </ReactFlowProvider>
  );
}

export default memo(PresentationScene);
