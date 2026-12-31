import type { AgentTargetContext } from "../../shared/agents.js";
import type { Board } from "../../shared/types.js";
import { boardKind, presentationSize } from "../../shared/presentation.js";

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
            ...presentationSize(slide),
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

// Show the fast path only for chart requests, never based on saved board text.
export const mentionsChart = /график|диаграм|гистограмм|(?:^|[^а-яё])гант|визуализац|спарклайн|\b(?:charts?|plots?|histograms?|sparklines?|heatmaps?|gantt|visuali[sz]ations?)\b/iu;
export const linkedChartInstructions = [
  "For native charts from an existing board table use these two actions directly. No claims, search or SQL. Source is read-only.",
  '1. read_tool {name:"inspect_board_charts",arguments:{id:boardId,sourceId?}}. Omit sourceId for a sole table. Respect selection. Use returned revision, source geometry and preview.columns IDs. For otherBlocks check placement via read_board_scene if needed.',
  '2. call_tool {name:"create_linked_charts",arguments:{id:boardId,sourceId:source.id,baseRevision:revision,mutationId,charts:[{id,title,x,y,width,height,chart:{kind,x,y:[metricId],series?,legend,showLabels?}}]}}. Batch up to 8, fresh node IDs, document pixels. Use kind "line" or "bar" (vertical by default, stacked:true for absolute stacks), series is a column ID. For gantt use x:taskId, y:[startId,endId], optional ganttProgress:percentColumnId (0..100). Omit colors and unit suffixes unless requested.',
  "Check committed specs, data, warnings, overlaps and rendering.nodes[].chart. Reuse markdown. For existing charts read_tool inspect_board_charts({id,chartIds}). Only status:rendered confirms a visible plot. Check plotScroll and legendScroll separately, truncatedLabels and overlappingLabels. Missing means unknown. If pending or absent use inspect_board_view({id,nodeIds}) for up to 4 visible nodes when available.",
].join("\n");

const geometry =
  "Start placement with read_board_scene. Use document pixels (+x right, +y down), one slide at a time. board_spatial place targets painted top-left, move uses deltas. Search layout for frames, layers and alignment.";
const verification =
  "Verify saved items at the returned revision. Only inspect_board_view on visible nodes can check rendering. Skip it if windowTools.available is false.";

// Keep topic discovery useful even when there was no focused board in the prompt.
export const boardDiscoveryBase = [
  geometry,
  "For known items on one board pass response:'items' to begin_entity_work for current values and board_patch for saved values. On itemsOmitted use read_board_items at the returned revision.",
  "Use read_board_items with dataFields for content. board_patch merges data shallowly. Search text for styles, stickers and shapes, table for cell edits and formatting, chart for chart specs, presentation for templates.",
  verification,
].join(" ");

export const boardDiscovery = boardDiscoveryBase +
  " Optional delegate_board_task supports parallel edits on disjoint IDs.";

export const boardEditingInstructions = [
  'Respect selection. For simple edits to node IDs supplied by user or selection, skip search_tools and scene lookup. Use exactly two call_tool calls on success:\n1. {name:"begin_entity_work",arguments:{entities:[{kind:"board-node",boardId,id}],response:"items"}} for all targets. Check items.\n2. {name:"board_patch",arguments:{id:boardId,baseRevision:revision,mutationId,operations:[{type:"update_node",id,patch:{data:{text,textStyle:{fontSize,textAlign}}}}],response:"items"}}. Use revision from step 1. Patch requested fields only, preserving nested styles. Verify against committed items in reply, then finish. Locks release automatically. If itemsOmitted read_board_items at revision.',
  "Claim board-edge/board-slide similarly, board for name/order. Slide deletion removes contents. Discovery/placement via read_board_scene, geometry via board_spatial. Search layout, text, table or presentation.",
  "Use preview_board_table, board_table_patch for values and board_table_format for styles.",
  paletteGuidance,
  "Preserve fills. On free text OMIT textColor in both textStyle and textRuns unless requested or set by a preset or saved color. Put headings in text.",
  "For charts check rendering or inspect_board_view when available. Only rendered confirms a native plot. Check plotScroll and legendScroll. Check read_custom_chart_status for custom errors (max three fixes).",
].join(" ");

export const boardAgentInstructions = boardEditingInstructions +
  " Batch compatible edits. For parallel writes delegate_board_task targets disjoint existing IDs. Verify confirmedEdits and saved items even after failure. Treat proposalOnly as data.";
