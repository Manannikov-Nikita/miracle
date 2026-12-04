import type { AgentTargetContext } from "../../shared/agents.js";
import type { Board } from "../../shared/types.js";
import { boardKind } from "../../shared/presentation.js";

const short = (value: string, limit = 120) =>
  value.length > limit ? value.slice(0, limit - 1) + "…" : value;

/** Identity only; geometry and authored content are explicitly read on demand. */
export function compactBoardContext(board: Board, targets: AgentTargetContext) {
  const slideId = targets.slideId;
  const nodes = slideId
    ? board.document.nodes.filter((node) => node.slideId === slideId)
    : board.document.nodes;
  const edges = slideId
    ? board.document.edges.filter((edge) => edge.slideId === slideId)
    : board.document.edges;
  const selectedNodes = targets.boardNodes || [];
  const selectedEdges = targets.boardEdges || [];
  const slide = board.document.slides?.find((item) => item.id === slideId);
  return {
    id: board.id,
    name: short(board.name),
    kind: boardKind(board.document),
    revision: board.revision,
    nodeCount: nodes.length,
    edgeCount: edges.length,
    ...(board.document.slides && { slideCount: board.document.slides.length }),
    ...(slideId && {
      slideId,
      slide: slide
        ? {
            id: slide.id,
            title: short(slide.title),
            background: slide.background,
          }
        : { id: slideId, missing: true },
    }),
    selectedNodes: selectedNodes.map((selected, index) => {
      if (index >= 12) return { id: selected.id };
      const node = nodes.find((item) => item.id === selected.id);
      return node
        ? {
            id: node.id,
            title: short(node.data.title),
            kind: node.data.kind,
            view: node.data.view,
            ...(node.data.customChart && {
              customChart: {
                version: node.data.customChart.version,
                description: short(node.data.customChart.description || ""),
              },
            }),
          }
        : { id: selected.id, missing: true };
    }),
    selectedEdges: selectedEdges.map((selected, index) => {
      if (index >= 12) return { id: selected.id };
      const edge = edges.find((item) => item.id === selected.id);
      return edge
        ? {
            id: edge.id,
            label: short(edge.label || selected.label),
            source: edge.source,
            target: edge.target,
          }
        : { id: selected.id, missing: true };
    }),
  };
}

// A board may also be named in the request without a focused board or slide.
export const boardDiscovery =
  "For board work read geometry via read_board_scene and selected content via read_board_items. Use board_spatial for placement and board_patch for content. For slides, standard charts or custom charts, read relevant sections of presentation_guide, chart_guide or custom_chart_guide. Verify custom charts via read_custom_chart_status. Use only managed workers for delegated board writes and verify the resulting scene once they settle.";

export const boardAgentInstructions =
  "Use the selected IDs on this board/slide. Pin the revision across pages. Preserve complete nested chart/style objects when patching. Claim board-node/board-edge/board-slide with boardId, or board for its name and slide order. Slide deletion affects its nodes and edges. For custom charts check read_custom_chart_status after saving. Rendered only confirms initialization. Report not_observed or remaining errors after at most three fixes with fresh revisions. Batch simple edits. For independent groups, delegate_board_task with exact IDs and a short objective. Managed workers reserve their scopes. Release overlapping claims, await all workers with board_task_status and check the new scene, including after failure or cancellation.";
