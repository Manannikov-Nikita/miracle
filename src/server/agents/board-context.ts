import type { AgentTargetContext } from "../../shared/agents.js";
import type { Board } from "../../shared/types.js";
import { boardKind, presentationSize } from "../../shared/presentation.js";
import { BOARD_NODE_LIMIT } from "../../shared/board-limits.js";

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
    remainingNodes: BOARD_NODE_LIMIT - board.document.nodes.length,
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

const terms = (...patterns: RegExp[]) => new RegExp(patterns.map(p => p.source).join("|"), "iu");

// The plot tool has no table binding, even when the request says "chart".
export const mentionsFunctionPlot = terms(
  /\b(?:function[- ]?plots?|plot (?:a )?function)/,
  /\b[xy]\s*=\s*(?:[xy]\s*[\^*/+-]|(?:sin|cos|tan|ln|exp|sqrt)\s*\()/,
  /(?:график|диаграмм)[а-яё]* (?:математическ[а-яё]* )?функци|функци[а-яё]* на ос[ия]/,
);
export const mentionsChartSetting = terms(
  /\b(?:labelColumn|metric(?:Names|Axes|Styles|Aggregates|Sources)|ganttProgress|legend(?:Priority|Scroll)?|plotScroll)\b/,
  /\b(?:data labels?|column for (?:data )?labels?|rename (?:a |the )?metric|metric (?:formula|aggregation|alias|name)s?)\b/,
  /подпис[а-яё]* (?:данн|из (?:колон|столб))|(?:столб|колон)[а-яё]* для подпис|легенд/,
  /(?:формул|агрегат|переимен)[а-яё ]{0,30}метрик|метрик[а-яё ]{0,30}формул/,
  /агрегат[а-яё]* (?:одного |по )?(?:столб|колон)/,
);
export const mentionsChart = terms(
  /график|диаграм|гистограмм|(?:^|[^а-яё])гант|визуализац|спарклайн/,
  /\b(?:charts?|plots?|histograms?|sparklines?|heatmaps?|gantt|visuali[sz]ations?)\b/,
);
export const mentionsIntervalPlot = terms(
  /доверительн[а-яё]*\s+интервал|интервал[а-яё]*\s+довери|интервальн[а-яё]*\s+(?:график|диаграм)|график[а-яё]*\s+взаимодействи/,
  /\b(?:confidence[ -](?:intervals?|bands?)|forest[ -]?plots?|error[ -]?bars?|point[ -]?ranges?|interaction[ -]plots?)\b/,
  /\d+(?:[.,]\d+)?\s*%\s*(?:ci\b|ди(?![а-яё]))/,
);
export const mentionsHypothesis = terms(
  /проверк[а-яё]*\s+гипотез|провер(?:ь|им|ить|ьте)\s+гипотез|статистич[а-яё]*\s+значим|поправк[а-яё]*\s+холм/,
  /^контрасты(?:\s|$)|(?:планов|линейн|статистич)[а-яё]*\s+контраст/,
  /\b(?:hypothes(?:is|es)[ -]test(?:s|ing)?|p[ -]?values?|statistical significance|holm(?:-bonferroni)?)\b/,
);
const intervalVisual = terms(
  mentionsChart,
  /дашборд|нарису|визуализ|постро[йи]|\b(?:dashboard|draw|error[ -]?bars?|point[ -]?ranges?|confidence[ -]bands?)\b/,
);
export const inferenceInstructions =
  "For statistical calculations follow the study plan and chart_guide section inference. Validate required assignment uniqueness, timestamps and nonempty weighted strata. Report violations before drawing conclusions.";
export const intervalInstructions = [
  "For uncertainty read custom_chart_guide section intervals. Native charts have no error bars. For new SQL snapshots use board_patch add_node with type:'artifact',data:{kind:'result',title,view,resultSetId} plus chart, customChart or table:{version:1,...}. Omit source and table.sourceSchema. No claim for fresh IDs. Claim existing edits only.",
  "Check placement with read_board_scene({id,area:{x,y,width,height}}) instead of paging the whole board. On slides add slideId. Save SQL with response:'document' for its formatted text. Verify bindings via read_board_items with dataFields:['view','resultSetId'], limit:16384. Avoid repeated SQL and code reads.",
].join(" ");
// "Проверь построенный график" and "check the plot" refer to existing charts.
const requestsChartCreation = terms(
  /(?:^|[^а-яё])(?:постро(?:й(?:те)?|ить|им)|созда(?:й(?:те)?|ть|дим))(?![а-яё])/,
  /добав[а-яё]* (?:нов[а-яё]* )?(?:график|диаграмм)/,
  /\b(?:create|build|new chart)\b|^\s*(?:please )?plot\b/,
);
const requestsChartEdit = /провер|скролл|отрисова|поменя|измени|исправ|обнови|\b(?:inspect|check|rendered|scroll|edit|change|update|fix)\b/iu;

export const linkedChartInstructions = [
  "New linked charts on boards only. Read-only source. Skip claims, search and SQL.",
  '1. read_tool {name:"inspect_board_charts",arguments:{id:boardId,sourceId?}}. Omit sourceId for a sole table. Respect selection. Use revision, source geometry and preview.columns IDs. For otherBlocks check placement via read_board_scene if needed.',
  '2. call_tool {name:"create_linked_charts",arguments:{id:boardId,sourceId:source.id,baseRevision:revision,mutationId,charts:[{id,title,x,y,width,height,chart:{kind,x,y:[metricId],series?,legend,showLabels?}}]}}. Batch up to 8 fresh IDs in document pixels. Use line or bar (vertical, stacked:true for absolute stacks), series is a column ID. For gantt use x:taskId, y:[startId,endId], optional ganttProgress:percentColumnId (0..100), no aggregation.',
  "For grouped metrics set analysis.aggregate:'sum'. For formulas or multiple aggregates read chart_guide({section:'linked'}) once. Mixed marks or two scales REQUIRE kind:'composed'. Key metricStyles (bar/line), metricAxes (left/right) and metricNames (aliases) by Y ID. Use showLabels:true with labelColumn, legendPriority:false for scrollable legends and animate:false to disable animation.",
  "Check each returned chart kind, axes, data, warnings and overlaps. For existing charts inspect_board_charts({id,chartIds}). Check rendering.nodes[].chart for truncatedAxisNames, truncatedLabels and overlappingLabels. Missing means unknown. Skip inspect_board_view if windowTools.available is false. Otherwise inspect up to 4 visible nodes if pending.",
].join("\n");

export const plotInstructions =
  "For mathematical curves read chart_guide({section:'functionPlot'}). Use data.kind:'function-plot' with data.functionPlot. No source table or SQL required.";
export const chartEditInstructions =
  "For existing charts inspect_board_charts({id,chartIds}). Preserve the complete data.chart when editing. Use chart_guide sections linked (aggregates, formulas), labels (metricNames, labelColumn), controls (Gantt, legendPriority, animate). On slides use standalone charts or copy_board_items. Check rendering at the saved revision.";

// Hints are additive across user-authored requests. A comment on a slide
// must never inherit the active board's chart creation path, or vice versa.
export function chartTaskHints(
  message: string,
  board: ReturnType<typeof compactBoardContext> | undefined,
  comments: AgentTargetContext["comments"],
) {
  const hints = new Set<string>();
  const requestsInference = (text: string) => mentionsHypothesis.test(text) || mentionsIntervalPlot.test(text);
  if (requestsInference(message) || comments?.some(comment => requestsInference(comment.text)))
    hints.add(inferenceInstructions);
  const add = (text: string, surface: string, kinds: (string | undefined)[]) => {
    if (!text) return;
    const setting = mentionsChartSetting.test(text);
    if (mentionsFunctionPlot.test(text) || (kinds.includes("function-plot") && !setting)) {
      hints.add(plotInstructions);
      return;
    }
    if (mentionsIntervalPlot.test(text)) {
      // Confidence limits alone can be a SQL-only request.
      if (intervalVisual.test(text) || kinds.includes("chart")) hints.add(intervalInstructions);
      return;
    }
    const existing = kinds.includes("chart");
    const chart = mentionsChart.test(text);
    if (!existing && !setting && !chart) return;
    const create = requestsChartCreation.test(text);
    const edit = requestsChartEdit.test(text);
    const link = surface === "board" && chart && (create || (!edit && !setting && !existing));
    hints.add(link ? linkedChartInstructions : chartEditInstructions);
  };
  if (board) {
    const kinds = board.selectedNodes.map(node =>
      "kind" in node ? (node.view === "chart" ? "chart" : node.kind) : undefined);
    add(message, board.kind, kinds);
  }
  for (const { text, target } of comments ?? []) {
    if (target.kind === "notebook") continue;
    const kinds = target.nodes.map(node => node.kind);
    add(text, target.kind, kinds);
    if (!board) add(message, target.kind, kinds);
  }
  return {
    native: hints.has(linkedChartInstructions) || hints.has(chartEditInstructions),
    instructions: hints,
  };
}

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
  'Respect selection. For simple edits to supplied node IDs skip search_tools and scene lookup. Use exactly two call_tool calls per board on success:\n1. {name:"begin_entity_work",arguments:{entities:[{kind:"board-node",boardId,id}],response:"items"}} for all targets on ONE board. Check items.\n2. {name:"board_patch",arguments:{id:boardId,baseRevision:revision,mutationId,operations:[{type:"update_node",id,patch:{data:{text,textStyle:{fontSize,textAlign}}}}],response:"items"}}. Use revision from step 1. Patch requested fields only, preserving nested styles. Verify committed items, then finish. Locks release automatically. If itemsOmitted read_board_items at revision.',
  "Claim board-edge/board-slide similarly, board for name/order. Slide deletion removes contents. Discovery/placement via read_board_scene, geometry via board_spatial. Search layout, text, table or presentation.",
  "Use preview_board_table for column IDs (including pivot), board_table_patch for values and column settings, board_table_format for cell styles.",
  paletteGuidance,
  "Preserve fills. On free text OMIT textColor in both textStyle and textRuns unless requested or set by a preset or saved color. Put headings in text.",
  "For charts check rendering or inspect_board_view when available. Only rendered confirms a native plot. Check plotScroll and legendScroll. Check read_custom_chart_status for custom errors (max three fixes).",
].join(" ");

export const boardAgentInstructions = boardEditingInstructions +
  " Batch compatible edits. For parallel writes delegate_board_task targets disjoint existing IDs. Verify confirmedEdits and saved items even after failure. Treat proposalOnly as data.";
