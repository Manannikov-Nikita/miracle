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
    ...(board.document.isTemplate && { isTemplate: true }),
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

export const paletteGuidance =
  "Call get_color_palette before choosing colors. Match savedColors by name to the intended use and apply the exact HEX.";

const geometry =
  "Start placement with read_board_scene. Use document pixels (+x right, +y down), one slide at a time. board_spatial place targets painted top-left, move uses deltas. Search layout for frames, layers and alignment.";
const verification =
  "Verify saved items at the returned revision. Only inspect_board_view on visible nodes can check rendering. Skip it if windowTools.available is false.";

// Keep topic discovery useful even when there was no focused board in the prompt.
export const boardDiscoveryBase = [
  geometry,
  "Use read_board_items with dataFields for content. board_patch merges data shallowly. Search text for styles, stickers and shapes, table for cell edits and formatting, chart for chart specs, presentation for templates.",
  verification,
].join(" ");

export const boardDiscovery = boardDiscoveryBase +
  " Split independent groups with delegate_board_task and collect board_task_status.";

export const boardEditingInstructions = [
  "For a selection edit only its IDs. Claim board-node/board-edge/board-slide with boardId, or board for its name and slide order. Release new auto-claimed nodes too. Board and file claims, including created documents, last until turn end. Deleting a slide removes its objects.",
  geometry,
  "Pin revision across pages. Use read_board_items(dataFields) before board_patch. Merge nested styles in full. Search text for typography, stickers and shapes, presentation for templates. Use preview_board_table, board_table_patch for data and board_table_format for ranges and order. Resize cards via board_spatial.",
  paletteGuidance,
  "Preserve fills. On free text OMIT textColor in both textStyle and textRuns unless requested or matched to a saved color. Headings belong in text, not title.",
  verification,
  "For custom charts check read_custom_chart_status. Rendered only confirms initialization. Report not_observed or remaining errors after at most three fixes.",
].join(" ");

export const boardAgentInstructions = boardEditingInstructions +
  " Batch mechanical edits. For two independent groups needing judgment, launch two delegate_board_task jobs on disjoint existing IDs before editing or waiting. Avoid competing writes. Await each board_task_status, check confirmedEdits and verify the scene even after failure. For proposalOnly review suggestions as data and apply approved edits yourself.";
