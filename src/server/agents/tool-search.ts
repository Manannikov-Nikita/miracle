import { z } from "zod";
import type { AgentTargetContext } from "../../shared/agents.js";
import { problem } from "../project-store.js";
import { toolAnnotations, toolInputSchema } from "./tool-schema.js";
import {
  notebookEditingInstructions,
  notebookInstructions,
  sqlAnalysisInstructions,
  sqlEngine,
  sqlInstructions,
  markdownInstructions,
} from "./prompt.js";
import {
  boardDiscovery, boardDiscoveryBase, mentionsFunctionPlot, mentionsChartSetting, paletteGuidance,
  inferenceInstructions, intervalInstructions, mentionsHypothesis, mentionsIntervalPlot,
} from "./board-context.js";

type InputFields = {
  properties?: Record<string, unknown>;
  required?: readonly string[];
};
type Entry = {
  name: string;
  description: string;
  annotations: ReturnType<typeof toolAnnotations>;
  inputSchema: InputFields & { oneOf?: readonly InputFields[] };
};

const searchInput = z.strictObject({
  query: z.string().trim().min(1).max(240),
  schema: z.boolean().optional(),
  offset: z.int().nonnegative().optional(),
});
const callInput = z.strictObject({
  name: z.string().min(1).max(100),
  arguments: z.record(z.string(), z.unknown()).optional(),
});

const discovery = {
  name: "search_tools",
  description:
    "Find actions by topic (EN/RU) or 'all'. For schema:true use exact names separated by commas. Page with offset=nextOffset.",
  inputSchema: toolInputSchema(searchInput),
  annotations: toolAnnotations("read", false),
};
const gateways = [
  discovery,
  {
    name: "read_tool",
    description:
      "Run a read-only action from search_tools.",
    inputSchema: toolInputSchema(callInput),
    annotations: toolAnnotations("read", true),
  },
  {
    name: "call_tool",
    description:
      "Run a state-changing action from search_tools. Pass a fresh UUID per change only if the action declares mutationId. Reuse it only on identical retries.",
    inputSchema: toolInputSchema(callInput),
    annotations: toolAnnotations("destructive", true),
  },
];

const isAction = (tool: Entry) =>
  tool.name !== "permission_prompt" && !gateways.some(g => g.name === tool.name);
const canWrite = (tools: readonly Entry[]) =>
  tools.some(t => isAction(t) && !t.annotations.readOnlyHint);

function gatewayHint(writable: boolean) {
  return "Find actions with search_tools({query, schema:true}). " +
    "Use read_tool({name, arguments}) for reads" +
    (writable ? ", call_tool({name, arguments}) for writes" : "") +
    ". Pass an action name, never a gateway.";
}

// Provider clients cache tools/list. Keep it stable and independent of the last search,
// including when a parent and two workers are making calls concurrently.
export function exposedTools(available: readonly Entry[], claude: boolean) {
  const callback =
    claude && available.find((t) => t.name === "permission_prompt");
  const actions = canWrite(available)
    ? gateways
    : gateways.filter((t) => t.name !== "call_tool");
  const external = available.some((t) => t.annotations.openWorldHint);
  const catalog = external
    ? actions
    : actions.map((t) => ({
        ...t,
        annotations: { ...t.annotations, openWorldHint: false },
      }));
  return callback ? [...catalog, callback] : catalog;
}

export function resolveMcpCall(
  available: readonly Entry[],
  name: string,
  input: unknown,
) {
  // Native names remain valid for in-flight and resumed provider sessions.
  if (name !== "read_tool" && name !== "call_tool") return { name, input };
  const request = callInput.parse(input);
  const entry = available.find(
    (t) => t.name === request.name && isAction(t),
  );
  if (!entry)
    throw problem(
      404,
      "Unknown or unavailable action. Use search_tools.",
      "TOOL_NOT_FOUND",
    );
  if (name === "call_tool" && !canWrite(available))
    throw problem(
      403,
      "Read-only assignment. Use read_tool.",
      "AGENT_WORK_SCOPE",
    );
  if (name === "read_tool" && !entry.annotations.readOnlyHint)
    throw problem(
      400,
      "This action changes state. Use call_tool.",
      "TOOL_REQUIRES_WRITE",
    );
  return { name: entry.name, input: request.arguments ?? {} };
}

const research = [
  "Follow the requested scope. Search each topic only when needed. For an end-to-end study:",
  "1. sql — inspect schema, grain, coverage, nulls and duplicates. Save reproducible queries. Aggregate at source. Verify denominators and dates before comparisons. Keep query IDs, resultSetIds, SQL and source connection IDs.",
  "2. jupyter — for joins or deeper analysis, compare like populations and units. Prefer a small aggregate snapshot with consent or a known shared file. Document the question, method, data quality, checks against SQL, findings and limitations in Markdown alongside runnable cells. Run code in order from a clean state (jupyter_restart_kernel first if reusing the chat kernel). Check saved outputs and stop on error.",
  "3. board — build an audit trail: question → data and method → labelled native chart and table → conclusion with caveats. Use the actual resultSetId and matching source, or jupyter_pin_output. Link saved queries and exact cells with get_object_link in Markdown blocks. Use short human-readable column labels and axis titles in the user language. Hide unused columns. Resize the table card directly. Visible columns share extra width proportionally. Size rows to fit or use tableFillHeight:true. Keep theme-aware card backgrounds unless asked to customize them. Check preview_board_table values and geometry. If visible in the requesting browser, use inspect_board_view to check clipping and overflow.",
  "4. presentation — select only decision-critical findings. One evidence-backed takeaway per slide. Use copy_board_items to transfer verified charts without reconstructing the data. Show units, period, uncertainty and a concrete recommendation. Link the source board from a Markdown block. Add concise speaker notes. Verify every slide, then return clickable links to the artifacts.",
].join("\n");
const parallelResearch =
  "\nOptional independent analysis: use native read-only helpers when available. For a check restricted to one saved result, board or notebook use delegate_review. Keep dependent kernel cells sequential.";

const groups = {
  board: [
    "list_boards",
    "inspect_board_view",
    "read_board",
    "read_board_scene",
    "read_board_items",
    "get_color_palette",
    "board_spatial",
    "board_patch",
    "create_board",
    "board_table_patch",
    "board_table_format",
    "preview_board_table",
    "copy_board_items",
    "inspect_entity_work",
    "begin_entity_work",
    "end_entity_work",
    "delegate_board_task",
    "board_task_status",
    "cancel_board_task",
    "chart_guide",
    "table_guide",
    "add_board_image",
  ],
  text: [
    "presentation_guide", "get_text_styles", "get_color_palette",
    "read_board_items", "read_board_scene", "board_patch", "board_spatial",
    "inspect_board_view",
  ],
  layout: [
    "read_board_scene", "board_spatial", "presentation_guide",
    "read_board_items", "board_patch", "inspect_board_view", "copy_board_items",
  ],
  image: [
    "add_board_image",
    "presentation_guide",
    "read_board_items",
    "board_patch",
    "board_spatial",
  ],
  drawing: ["presentation_guide", "read_board_items", "board_patch", "board_spatial", "get_color_palette"],
  functionPlot: ["chart_guide", "board_patch", "read_board_items", "read_board_scene", "get_color_palette"],
  intervals: [
    "custom_chart_guide", "read_custom_chart_status", "chart_guide", "board_patch", "read_board_scene",
    "read_board_items", "inspect_board_view", "get_color_palette", "preview_board_table", "read_result",
  ],
  inference: [
    "read_schema", "run_query", "save_query", "read_result", "chart_guide", "custom_chart_guide",
    "list_connections", "query_status", "read_project_file",
  ],
  chart: [
    "inspect_board_charts",
    "create_linked_charts",
    "render_widget",
    "inspect_board_view",
    "get_color_palette",
    "chart_guide",
    "custom_chart_guide",
    "read_custom_chart_status",
    "preview_board_table",
    "read_board_items",
    "board_patch",
    "board_spatial",
  ],
  table: [
    "inspect_board_view",
    "get_color_palette",
    "table_guide",
    "board_table_patch",
    "board_table_format",
    "get_text_styles",
    "preview_board_table",
    "read_board_items",
    "board_patch",
    "board_spatial",
  ],
  presentation: [
    "inspect_board_view",
    "get_color_palette",
    "presentation_guide",
    "presentation_template",
    "get_text_styles",
    "chart_guide",
    "copy_board_items",
    "list_boards",
    "create_board",
    "read_board_scene",
    "read_board_items",
    "board_patch",
    "board_spatial",
    "delegate_board_task",
    "board_task_status",
  ],
  sql: [
    "list_connections",
    "read_schema",
    "run_query",
    "query_status",
    "read_result",
    "save_query",
    "materialize_result",
    "export_query_file",
    "cancel_query",
    "list_queries",
    "read_query",
    "list_editors",
    "read_editor",
    "create_editor",
    "edit_editor",
  ],
  editor: [
    "list_editors",
    "read_editor",
    "create_editor",
    "edit_editor",
    "list_queries",
    "read_query",
    "save_query",
  ],
  ui: [
    "list_open_windows",
    "arrange_windows",
    "focus_window",
    "open_object",
    "show_panel",
    "start_walkthrough",
    "search_project",
    "get_object_link",
  ],
  project: [
    "list_project_files",
    "read_project_file",
    "write_project_file",
    "prepare_pull_request",
    "project_context",
    "search_project",
    "get_object_link",
    "open_object",
    "inspect_entity_work",
    "begin_entity_work",
    "end_entity_work",
    "read_diagnostic",
  ],
  parallel: [
    "inspect_entity_work",
    "list_worker_models",
    "delegate_notebook_task",
    "delegate_board_task",
    "delegate_review",
    "board_task_status",
    "cancel_board_task",
  ],
  markdown: ["render_widget", "get_color_palette", "read_project_file", "write_project_file", "get_object_link", "begin_entity_work", "end_entity_work"],
  palette: ["get_color_palette"],
};
// Match navigation against whole words, including Cyrillic. Leave bare document
// types and in-document actions to their own analysis and editing topics.
const workspaceTerms = [
  /\b(?:ui|windows?(?! functions?)|tabs?|panes?|focus|panels?|terminal|chats?|agent profiles?)\b/u,
  /(?:^| )(?:интерфейс|вкладк[а-я]*|окн[а-я]*|окон|фокус[а-я]*|панел[а-я]*|профил[а-я]* агент[а-я]*|терминал[а-я]*|чат(?:а|ов|ы|е)?)(?: |$)/u,
  /^(?:help|справка|settings|настройки)$|(?:^| )(?:история запросов|query history)(?: |$)/u,
  /(?:^| )(?:guided tour|walkthrough|walk me through|показ|покажи[а-я]* по шагам)(?: |$)/u,
  /^(?:what(?: is| s)?(?: currently)? (?:open|visible|on (?:the )?screen)|что (?:сейчас )?(?:открыто|видно|на экране))$/u,
  /\b(?:active|current|visible) documents?\b|(?:^| )(?:активн|текущ|видим)[а-я]* документ/u,
  /^(?:split|side by side)$|split (?:screen|view)|(?:restore|workspace) layout|(?:раздел|разб)[а-я]* экран|раскладк[а-я]*/u,
  /\b(?:open|show|reveal|close|switch to|go to|navigate to) (?:the |a |an )?(?:boards?|presentations?|slides?|(?:sql )?(?:files?|editors?)|(?:jupyter )?notebooks?|documents?|saved quer(?:y|ies)|settings|connections|sources|search|help)\b/u,
  /(?:^| )(?:открой(?:те)?|открыть|покажи(?:те)?|показать|закрой(?:те)?|закрыть|переключ[а-я]*|перей[а-я]*) (?:мне |для меня )?(?:на |в |к )?(?:доск|презентаци|слайд|(?:sql )?(?:файл|редактор)|ноутбук|документ|сохран[а-яё]* запрос|настройк|подключени|источник|поиск|справк)/u,
];
function asksForWorkspace(parts: string[]) {
  const words = parts.join(" ");
  if (workspaceTerms.some(pattern => pattern.test(words))) return true;
  // Distinguish placing documents together from placing shapes on one board.
  if (!/(?:^| )(?:рядом|слева|справа|side by side|left|right|split|alongside)(?: |$)/u.test(words)) return false;
  const document = /^(?:доск[а-я]*|презентаци[а-я]*|файл[а-я]*|редактор[а-я]*|ноутбук[а-я]*|документ[а-я]*|boards?|presentations?|files?|editors?|notebooks?|documents?|sql)$/u;
  return parts.filter(word => document.test(word)).length >= 2 ||
    parts.some((word, i) => document.test(word) && /^(?:two|две|два|2)$/u.test(parts[i - 1]));
}

const aliases: [RegExp, keyof typeof groups | "all" | "guides" | "jupyter" | "research"][] = [
  [/^(?:all|все|всё|все действия|все инструменты)$/u, "all"],
  [/^(?:guides?|справочники?|руководства?)$/u, "guides"],
  [/research|исслед|ресерч|end.to.end|workflow|анализ данных/u, "research"],
  [/тип и sql[- ]выражен|таблиц.*ячейк|ячейк.*таблиц|табличн[а-я]* ячейк|диапазон|заливк[а-я]* яче|форматир[а-я]* яче|порядок строк|перенос (строк|текста)|\b(cell range|cell styles?|row order|wrap text)\b/u, "table"],
  [/jupyter|notebook|kernel|ноутбук|юпитер|ядр|запуск яче|выполн[а-я]* яче|python.*ячейк|ячейк.*python/u, "jupyter"],
  [mentionsFunctionPlot, "functionPlot"],
  [mentionsIntervalPlot, "intervals"],
  [mentionsHypothesis, "inference"],
  [/^scrollable$|(?:скролл|прокрутк|scroll).*(?:sql|результат)|(?:sql|результат).*(?:скролл|прокрутк|scroll)|тип[а-я]* (?:столб|колон).*(?:sql таблиц|результат)/u, "table"],
  [/условн[а-я]* форматир|цветов[а-я]* порог|порог[а-я]* (?:цвет|столб|колон)|conditional formatting|colou?r thresholds?|\b(?:pivot|reshape|colorscale)\b|сводн[а-я]* таблиц|(?:ширин[а-я]* (?:столб|колон)|column width).*(?:sql|результат)/u, "table"],
  [/inspect_board_charts|create_linked_charts|(?:проверк|проверить|создать|добавить|связанн).*?(?:график|диаграм)|\blinked charts?\b/u, "chart"],
  [sqlEngine, "sql"],
  [
    /\bsql\b|query|queries|schema|запрос|схем|соединен|источник|\beda\b/u,
    "sql",
  ],
  [/\b(?:images?|photos?|pictures?)\b|изображ|картин|фото/u, "image"],
  [/\b(?:freehand|drawing|brush strokes?|pencil)\b|рисунок|рисунк|карандаш|штрих|мазок/u, "drawing"],
  [/widget|виджет|visualize|визуализац/u, "markdown"],
  [mentionsChartSetting, "chart"],
  [/chart|diagram|график|диаграм/u, "chart"],
  [/table|таблиц|формул|ячейк|вложенн[а-я]* строк|nested rows|\b(nesting|cells?)\b/u, "table"],
  [/templates?|шаблон[а-я]* (слайд|презент)|^шаблон[а-я]*$/u, "presentation"],
  [/\b(layout|align\w*|distribut\w*|spatial|position\w*|snap|grid|layers?|z-order|group\w*|ungroup|resize|scale|move|place|frames?|bounds|connectors?|overlap\w*)\b/u, "layout"],
  [/позиционир|координат|выравнив|выровн|располож|размест|размещ|распредел|перемест|перемещ|подвин|сдвин|масштаб|изменить размер/u, "layout"],
  [/группиров|сгрупп|разгрупп|фрейм|сетк|порядок налож|перекрыт|коннектор|связи|(?:^|\s)сло(?:й|я|и|ёв|ев|ями|ях)(?=\s|$)/u, "layout"],
  [/\b(text|font\w*|typography|sticky|stickers?|notes?|shapes?|rectangles?|arrows?|strokes?|corners?|headings?|textstyle|textruns|bold|italic)\b/u, "text"],
  [/стикер|шрифт|типограф|надпис|(?:^|[^а-яё])текст|заголов|фигур|прямоугольник|скругл|обводк|стрелк|начертани|курсив|жирн|подч[её]рк|зач[её]рк/u, "text"],
  [/present|slide|презент|слайд/u, "presentation"],
  [
    /sparkline|histogram|heatmap|gantt|stacked|stackmode|percent100|axissettings|seriesstyles|seriescolors|markrules|\b(?:kpi|axis|axes|legend|surface)\b/u,
    "chart",
  ],
  [
    /спарклайн|гистограмм|(?:^|[^а-яё])гант|легенд|накоплени|подложк|(?:^|\s)ос(?:ь|и|ей|ям|ях|ями)(?=\s|$)/u,
    "chart",
  ],
  [/formula|checkbox|boolean|column|чекбокс|столб(?:ец|ц)|колонк/u, "table"],
  [/colou?r|palette|theme|цвет|палитр|(?:^|\s)тем(?:а|ы|е|у|ой)(?=\s|$)/u, "palette"],
  [/worker|parallel|delegate|agent|\breview\b|параллел|делег|агент|помощник/u, "parallel"],
  [/board|canvas|dashboard|доск|дашборд|холст|блок/u, "board"],
  [/editor|редактор/u, "editor"],
  [/markdown|маркдаун/u, "markdown"],
  [/project|file|folder|director(?:y|ies)|link|search|проект|файл|папк|каталог|директори|ссылк|поиск|git|коммит|pull.request|\bpr\b/u, "project"],
];

export function searchTools(
  available: readonly Entry[],
  input: unknown,
  worker = false,
  targets: AgentTargetContext = {},
) {
  const { query, schema, offset = 0 } = searchInput.parse(input);
  const tools = available.filter(isAction);
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  const text = query.toLowerCase().replace(/^(?:select|all):\s*/, "");
  const exact = byName.get(text);
  const describe = (t: Entry) => {
    // For actions with several modes, list their common inputs and expose the
    // variant-specific requirements in the exact schema.
    const variants = t.inputSchema.oneOf ?? [t.inputSchema];
    const required = (variants[0]?.required ?? []).filter(key =>
      variants.every(variant => variant.required?.includes(key)));
    const keys = new Set(variants.flatMap(variant => Object.keys(variant.properties ?? {})));
    return {
      name: t.name,
      via: t.annotations.readOnlyHint ? "read_tool" : "call_tool",
      required,
      optional: [...keys].filter(key => !required.includes(key)),
    };
  };
  const details = (t: Entry) => ({
    ...describe(t),
    description: t.description,
    ...(schema && { inputSchema: t.inputSchema, annotations: t.annotations }),
  });
  if (exact) return details(exact);
  const parts = text.match(/[\p{L}\p{N}_]+/gu) ?? [];
  const names = parts.filter(p => byName.has(p) || /^[a-z]+(?:_[a-z0-9]+)+$/u.test(p));
  const gateway = gateways.some(g => names.includes(g.name) &&
    (g.name !== "call_tool" || canWrite(tools))) ||
    /^(?:how (?:to|do i) (?:use|call|invoke) (?:a )?tools?|как (?:вызвать|использовать) инструменты?)[?.!]?$/u.test(text);
  const help = gateway && !offset ? { hint: gatewayHint(canWrite(tools)) } : {};
  // An absent exact action (e.g. delegate_review in economical mode)
  // must not return unrelated actions from a matching topic.
  const named = gateway || (names.length > 0 && names.length === parts.length);
  let topic = !named
    ? aliases.find(([pattern]) => pattern.test(text))?.[1]
    : undefined;
  const chatWidget = topic === "markdown" && /widget|виджет/u.test(text);
  if (!named && topic !== "research" && !chatWidget && asksForWorkspace(parts))
    topic = "ui";
  // A scoped metadata lookup can include the word "research" without
  // needing the full cross-document research workflow.
  if (topic === "research" && sqlEngine.test(text) && /schema|columns?|схем|столбц|колонк/u.test(text))
    topic = "sql";
  const helpers = byName.has("board_task_status");
  const noCanvasView = !targets.browserViewId && (targets.boardId ||
    targets.comments?.some(comment => comment.target.kind !== "notebook"));
  const onSlide = /\b(?:slides?|presentations?)\b|слайд|презентаци/u.test(text) ||
    (!!targets.slideId && !/\bboards?\b|доск[аеуи]/u.test(text));
  if (topic === "research" && !worker)
    return { workflow: helpers ? research + parallelResearch : research };
  let matches: Entry[];
  if (topic === "all") matches = tools;
  else if (topic === "guides") matches = tools.filter(t => t.name.endsWith("_guide"));
  else if (topic === "jupyter")
    matches = tools.filter(t => t.name.startsWith("jupyter_") || t.name === "delegate_notebook_task");
  else if (named) matches = names.flatMap(name => byName.get(name) ?? []);
  else if (topic && topic !== "research") {
    const actions = topic === "chart" && onSlide
      ? groups.chart.flatMap(name => name === "create_linked_charts" ? ["copy_board_items", "read_board_scene"] : name)
      : groups[topic];
    // Hide uncallable viewport checks in topical suggestions only. Exact
    // lookups remain available for a later message with its own browser view.
    matches = actions.flatMap(name =>
      noCanvasView && name === "inspect_board_view" ? [] : byName.get(name) ?? []);
  }
  else {
    matches = tools.filter(t => parts.length > 0 && parts.every(p =>
      (t.name + " " + t.description.toLowerCase()).includes(p),
    ));
  }
  // Only scoped actions consume offsets. Gateway help and unavailable names
  // never take the place of a requested schema.
  if (schema && named && (gateway || matches.length === names.length)) {
    // Keep a large schema intact, but never combine several large schemas in one page.
    const items = [];
    let bytes = Buffer.byteLength(JSON.stringify({ ...help, items: [], nextOffset: matches.length }));
    for (const action of matches.slice(offset, offset + 8)) {
      const item = details(action);
      bytes += Buffer.byteLength(JSON.stringify(item)) + 1;
      if (items.length && bytes > 12 * 1024) break;
      items.push(item);
    }
    const nextOffset = offset + items.length;
    return { ...help, items, ...(nextOffset < matches.length && { nextOffset }) };
  }
  if (
    schema &&
    (!matches.length || worker || named || text.includes(",") ||
      (parts.length === 1 && text.includes("_")))
  )
    throw problem(
      400,
      "Use only exact action names available in this scope.",
    );
  const items = matches.slice(offset, offset + 20).map(describe);
  // The turn prompt already includes instructions for its attached documents.
  const sql = targets.editorDocumentId ? undefined : sqlInstructions;
  const notebook = targets.jupyterNotebook || targets.jupyterNotebooks?.length
    ? ""
    : (helpers ? notebookInstructions : notebookEditingInstructions) + " ";
  const guidance =
    !worker && !offset && topic
      ? (
          {
            sql: sql && sqlEngine.test(text) ? sqlAnalysisInstructions(text) : sql,
            editor: sql,
            board: targets.boardId
              ? "board_patch merges data shallowly. Search table for cell formatting or chart for chart specs."
              : helpers ? boardDiscovery : boardDiscoveryBase,
            presentation: "Read presentation_guide sections as needed: templates for presentation_template, layouts for editable slides, positioning for geometry, text for styled headings. List slides with read_board_scene({id}), then read each slideId separately. Use slideId on every slide node and edge. Verify saved bounds.",
            text: "Read presentation_guide with section text, sticky, shapes or typography, also for boards. Use get_text_styles for named presets and get_color_palette for colors. Read existing fields before board_patch; replace nested objects and textRuns in full. Ranges use UTF-16 offsets, end excluded.",
            layout: "Read presentation_guide section positioning. Use read_board_scene for painted bounds in document pixels (+x right, +y down); request includeContents:true with nodeIds before group/frame edits. board_spatial place uses painted top-left, move uses dx/dy. Check overlap and slide limits at the saved revision.",
            image: "Read presentation_guide section images. Import a project file with add_board_image. For edits preserve the stored image metadata and replace data.image in full. Rotation belongs to data.rotation.",
            drawing: "Read presentation_guide section drawing. Use one drawing artifact per stroke with local samples. Move or resize with board_spatial.",
            functionPlot: "Read chart_guide section functionPlot. Use board_patch with a function-plot artifact for mathematical curves on a board or slide. No table or SQL required.",
            intervals: intervalInstructions,
            inference: inferenceInstructions,
            jupyter: notebook +
              "To browse a remote directory use jupyter_list_files and advance offset by entries.length until total. Project file actions only accept local project paths.",
            ui: "Navigate only on request. Get windowIds on the initiating page via list_open_windows or closed targets via search_project. Tile in one arrange_windows({windows:[{column:1,windowId:a},{column:2,windowId:b}]}) with optional row, line or focus. Also supports move, resize, close and restore. Verify directly from the returned windows (gridColumn, row, visible, focused, selectedLine for SQL) and confirmed targets. Use focus_window for one tab, open_object for a document, show_panel for panels or start_walkthrough for guided steps. Pass the steer messageId when provided.",
            project: "Browse a project directory with list_project_files. Follow nextOffset for listings and text. Save complete text with write_project_file using the latest revision as baseRevision or null for a new file. Use dedicated actions for managed documents. For remote paths search jupyter.",
            guides: "Omit section for each guide's index. Request a section by name. When json is returned, concatenate pages using nextOffset as offset until null, then parse the result.",
            markdown: markdownInstructions,
            chart:
              (onSlide ? "On slides use copy_board_items or add a standalone chart with slideId."
                : "For new charts on boards use inspect_board_charts({id,sourceId?}) then create_linked_charts.") +
              " Preserve the complete chart on edits. Read chart_guide linked for aggregates and formulas, labels for labelColumn and metricNames, controls for axes, Gantt and legend. Verify via inspect_board_charts({id,chartIds}). Check rendering.nodes[].chart status, plotScroll and legendScroll. Missing means unknown. Check custom status separately.",
            palette:
              paletteGuidance + " Series use chart palette HEX values.",
            table:
              "Get stable IDs via preview_board_table, also after pivot. Read table_guide columns for thresholds and color scales, edit for board_table_patch (values, formulas, columns, scrollable), formatting for board_table_format (ranges, wrapping and row order). Verify at the saved revision.",
            parallel: helpers
              ? "Native helpers are for reading only. For parallel changes, managed helpers share reservations and edit assigned disjoint IDs unless proposalOnly:true. Limit: two concurrent jobs per project. For a scoped check use delegate_review. Finish your own work and end your response. Miracle resumes you with results automatically. Do not poll. Verify saved changes even on failure. For chat tabs search ui."
              : "Helpers are unavailable in this mode. Use inspect_entity_work to identify other chats. For chat tabs search ui.",
          } as Partial<Record<string, string>>
        )[topic]
      : undefined;
  return {
    ...help,
    ...(items.length && guidance ? { guidance } : {}),
    ...(schema && {
      hint: "Use schema:true with exact action names separated by commas.",
    }),
    items,
    ...(offset + items.length < matches.length && {
      nextOffset: offset + items.length,
    }),
    ...(!matches.length && !gateway && {
      hint: worker
        ? "Search an assigned action by name."
        : "Try a topic or an exact action name. Use research for a multi-step study.",
    }),
  };
}
