import { z } from "zod";
import { problem } from "../project-store.js";
import { toolAnnotations, toolInputSchema } from "./tool-schema.js";
import {
  notebookEditingInstructions,
  notebookInstructions,
  sqlInstructions,
  markdownInstructions,
} from "./prompt.js";
import { boardDiscovery, boardDiscoveryBase, paletteGuidance } from "./board-context.js";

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
    "Find available Miracle actions by topic (English or Russian), or query 'all' for the catalog. Pass nextOffset as offset for more. Use an exact name with schema:true for its schema. Call the indicated gateway with {name,arguments}.",
  inputSchema: toolInputSchema(searchInput),
  annotations: toolAnnotations("read", false),
};
const gateways = [
  discovery,
  {
    name: "read_tool",
    description:
      "Run a read-only Miracle action by name. Discover names and arguments via search_tools.",
    inputSchema: toolInputSchema(callInput),
    annotations: toolAnnotations("read", true),
  },
  {
    name: "call_tool",
    description:
      "Run a Miracle action that can change state. Discover names and arguments via search_tools. A mutationId is a fresh UUID per mutation, reused only on identical retries.",
    inputSchema: toolInputSchema(callInput),
    annotations: toolAnnotations("destructive", true),
  },
];

// Provider clients cache tools/list. Keep it stable and independent of the last search,
// including when a parent and two workers are making calls concurrently.
export function exposedTools(available: readonly Entry[], claude: boolean) {
  const callback =
    claude && available.find((t) => t.name === "permission_prompt");
  const actions = available.some(
    (t) => t.name !== "permission_prompt" && !t.annotations.readOnlyHint,
  )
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
    (t) => t.name === request.name && t.name !== "permission_prompt",
  );
  if (!entry)
    throw problem(
      404,
      "Unknown or unavailable action. Use search_tools.",
      "TOOL_NOT_FOUND",
    );
  if (
    name === "call_tool" &&
    !available.some(
      (t) => t.name !== "permission_prompt" && !t.annotations.readOnlyHint,
    )
  )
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
  "\nParallel work: call delegate_review on a saved result or notebook as soon as evidence exists, while you work on the next step. Collect via board_task_status. Split independent chart/table or slide groups with delegate_board_task once their nodes exist. Reconcile results before drawing conclusions. Never parallelize dependent kernel cells or make competing writes.";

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
    "read_board_items",
    "board_patch",
    "board_spatial",
  ],
  chart: [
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
    "focus_window",
    "open_object",
    "show_panel",
    "start_walkthrough",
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
    "delegate_notebook_task",
    "delegate_board_task",
    "delegate_review",
    "board_task_status",
    "cancel_board_task",
  ],
  markdown: ["render_widget", "get_color_palette", "read_project_file", "write_project_file", "get_object_link", "begin_entity_work", "end_entity_work"],
  palette: ["get_color_palette"],
};
const aliases: [RegExp, keyof typeof groups | "all" | "guides" | "jupyter" | "research"][] = [
  [/^(?:all|все|всё|все действия|все инструменты)$/u, "all"],
  [/^(?:guides?|справка|справочники?|руководства?)$/u, "guides"],
  [/research|исслед|ресерч|end.to.end|workflow|анализ данных/u, "research"],
  [
    /\bui\b|window|\btabs?\b|focus|panel|walkthrough|terminal|\bchats?\b|agent profiles?|интерфейс|вкладк|окн|панел|профил[а-я]* агент|терминал|(?:^|\s)(?:окон|показ|чат(?:а|ов|ы|е)?)(?=\s|$)/u,
    "ui",
  ],
  [/тип и sql[- ]выражен|таблиц.*ячейк|ячейк.*таблиц|табличн[а-я]* ячейк|диапазон|заливк[а-я]* яче|форматир[а-я]* яче|порядок строк|перенос (строк|текста)|\b(cell range|cell styles?|row order|wrap text)\b/u, "table"],
  [/jupyter|notebook|kernel|ноутбук|юпитер|ядр|запуск яче|выполн[а-я]* яче|python.*ячейк|ячейк.*python/u, "jupyter"],
  [
    /\bsql\b|query|queries|schema|запрос|схем|соединен|источник|duckdb|\beda\b/u,
    "sql",
  ],
  [/\bimage|изображ|картин/u, "image"],
  [/widget|виджет|visualize|визуализац/u, "markdown"],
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
    /sparkline|histogram|heatmap|stacked|stackmode|percent100|axissettings|seriesstyles|seriescolors|markrules|\b(?:kpi|axis|axes|legend|surface)\b/u,
    "chart",
  ],
  [
    /спарклайн|гистограмм|легенд|накоплени|подложк|(?:^|\s)ос(?:ь|и|ей|ям|ях|ями)(?=\s|$)/u,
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
) {
  const { query, schema, offset = 0 } = searchInput.parse(input);
  const tools = available.filter((t) => t.name !== "permission_prompt");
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
  if (exact)
    return {
      ...describe(exact),
      description: exact.description,
      ...(schema && {
        inputSchema: exact.inputSchema,
        annotations: exact.annotations,
      }),
    };
  const parts = text.split(/[,\s]+/).filter(Boolean);
  // An absent exact action (e.g. delegate_review in economical mode)
  // must not return unrelated actions from a matching topic.
  const named = parts.length > 0 && parts.every(p => byName.has(p) || /^[a-z]+(?:_[a-z0-9]+)+$/u.test(p));
  const topic = !named
    ? aliases.find(([pattern]) => pattern.test(text))?.[1]
    : undefined;
  const helpers = byName.has("board_task_status");
  if (topic === "research" && !worker)
    return { workflow: helpers ? research + parallelResearch : research };
  let matches: Entry[];
  if (topic === "all") matches = tools;
  else if (topic === "guides") matches = tools.filter(t => t.name.endsWith("_guide"));
  else if (topic === "jupyter")
    matches = tools.filter(t => t.name.startsWith("jupyter_") || t.name === "delegate_notebook_task");
  else if (named) matches = parts.flatMap(name => byName.get(name) ?? []);
  else if (topic && topic !== "research")
    matches = groups[topic].flatMap(name => byName.get(name) ?? []);
  else {
    matches = tools.filter(t => parts.length > 0 && parts.every(p =>
      (t.name + " " + t.description.toLowerCase()).includes(p),
    ));
  }
  if (
    schema &&
    (!matches.length || worker || (parts.length === 1 && text.includes("_")))
  )
    throw problem(
      400,
      "For schema:true supply one exact action name available in this scope.",
    );
  const items = matches.slice(offset, offset + 20).map(describe);
  const guidance =
    !worker && !offset && topic
      ? (
          {
            sql: sqlInstructions,
            editor: sqlInstructions,
            board: helpers ? boardDiscovery : boardDiscoveryBase,
            presentation: "Read presentation_guide sections as needed: templates for presentation_template, layouts for editable slides, positioning for geometry, text for styled headings. List slides with read_board_scene({id}), then read each slideId separately. Use slideId on every slide node and edge. Verify saved bounds.",
            text: "Read presentation_guide with section text, sticky, shapes or typography, also for boards. Use get_text_styles for named presets and get_color_palette for colors. Read existing fields before board_patch; replace nested objects and textRuns in full. Ranges use UTF-16 offsets, end excluded.",
            layout: "Read presentation_guide section positioning. Use read_board_scene for painted bounds in document pixels (+x right, +y down); request includeContents:true with nodeIds before group/frame edits. board_spatial place uses painted top-left, move uses dx/dy. Check overlap and slide limits at the saved revision.",
            jupyter: (helpers ? notebookInstructions : notebookEditingInstructions) +
              " To browse a remote directory use jupyter_list_files and advance offset by entries.length until total. Project file actions only accept local project paths.",
            ui: "When window tools are available use list_open_windows on the initiating page. The optional column identifies one of up to four groups. Check visible and focused separately. Use the exact windowId with focus_window for an existing tab, including a chat or terminal. Use open_object for a closed document or show_panel to reveal a panel such as agents, without changing settings. Only navigate on request. Pass the steer messageId when provided.",
            project: "Browse a project directory with list_project_files. Follow nextOffset for listings and text. Save complete text with write_project_file using the latest revision as baseRevision or null for a new file. Use dedicated actions for managed documents. For remote paths search jupyter.",
            guides: "Omit section for each guide's index. Request a section by name. When json is returned, concatenate pages using nextOffset as offset until null, then parse the result.",
            markdown: markdownInstructions,
            chart:
              "Use get_color_palette for named colors and chart palettes. Read chart_guide controls for axes, formatting and series. See research for composed, percent stack and sparkline KPI examples. Check custom render status separately.",
            palette:
              paletteGuidance + " Series use chart palette HEX values.",
            table:
              "Get stable IDs via preview_board_table. Read table_guide section formatting for board_table_format (ranges, wrapping and row order), edit for board_table_patch (values, formulas, columns). Verify values and format:'styles' at the saved revision.",
            parallel: helpers
              ? "Launch up to two independent assignments before waiting. Use delegate_review for read-only checks. Board and notebook helpers share your reservations and edit assigned IDs unless proposalOnly:true. Assign disjoint IDs. Use inspect_entity_work to identify other chats. Collect board_task_status with waitMs:10000 until all settle, then verify work even on failure. For chat tabs search ui."
              : "Helpers are unavailable in this mode. Use inspect_entity_work to identify other chats. For chat tabs search ui.",
          } as Partial<Record<string, string>>
        )[topic]
      : undefined;
  return {
    ...(items.length && guidance ? { guidance } : {}),
    ...(schema && {
      hint: "Use schema:true with one exact action name for its schema.",
    }),
    items,
    ...(offset + items.length < matches.length && {
      nextOffset: offset + items.length,
    }),
    ...(!matches.length && {
      hint: worker
        ? "Search an assigned action by name."
        : "Try a topic or an exact action name. Use research for a multi-step study.",
    }),
  };
}
