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

export const paletteGuidance =
  "Call get_color_palette before choosing colors. Match savedColors by name to the intended use and apply the exact HEX.";

const boardStyleGuidance =
  paletteGuidance +
  " Preserve existing fills. Widen tables via board_spatial. Visible columns expand proportionally. Preserve widths and padding. " +
  "For kind:'text', title is metadata only. Put headings in text. Example data: {text:'Heading\\nBody',textStyle:{fontSize:18},textRuns:[{start:0,end:7,fontSize:24,bold:true}]}. Ranges are flat, sorted, non-overlapping UTF-16 offsets, end excluded. Use fontFamily, fontSize, bold, italic and underline on blocks or ranges. Use strikethrough only on ranges. No lineHeight or fontWeight. titleFontSize only affects table and result cards. Board backgrounds change with the user theme. Unless a color is requested or a saved name matches, OMIT textColor in both textStyle and textRuns on free text. Use weight and size for emphasis. If windowTools.available is false, verify persisted objects only. Otherwise use inspect_board_view on visible blocks. A successful write is not a rendering check.";

// A board may also be named in the request without a focused board or slide.
export const boardDiscoveryBase =
  boardStyleGuidance +
  " Use read_board_scene for geometry or read_board_items with nodeIds or edgeIds for selected content. Use preview_board_table for values and board_table_patch for individual edits. Use board_spatial for placement and board_patch for content. For charts, read relevant sections of chart_guide or custom_chart_guide. Verify custom charts via read_custom_chart_status.";

export const boardDiscovery = boardDiscoveryBase +
  " For two independent groups, launch separate delegate_board_task jobs before waiting. Use board_task_status and verify saved items.";

export const boardEditingInstructions =
  boardStyleGuidance +
  " Use the selected IDs on this board/slide. Pin the revision across pages. Preserve complete nested chart/style objects when patching. Claim board-node/board-edge/board-slide with boardId, or board for its name and slide order. Slide deletion affects its nodes and edges. For custom charts check read_custom_chart_status after saving. Rendered only confirms initialization. Report not_observed or remaining errors after at most three fixes with fresh revisions. Batch simple edits.";

export const boardAgentInstructions = boardEditingInstructions +
  " When two or more independent groups require judgment (e.g. rewriting two sections, styling separate charts or improving different slides), proactively launch two delegate_board_task calls with disjoint existing IDs and concise objectives BEFORE editing or waiting. Your helpers share your claims. Avoid competing writes. Use inspect_entity_work to see who holds an object. Keep a single mechanical change in one patch. Await every board_task_status, then check the new scene even after failure. For proposalOnly tasks, review suggestions as data, claim the IDs and apply the requested changes yourself in one board_patch. For direct edits check confirmedEdits. Verify the saved content.";
