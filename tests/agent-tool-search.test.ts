import { expect, it } from "vitest";
import { AgentManager, type ActiveAgent } from "../src/server/agents/manager";
import { boardToolDetails, miracleTools } from "../src/server/agents/tools";
import {
  exposedTools,
  resolveMcpCall,
  searchTools,
} from "../src/server/agents/tool-search";
import { estimateContextText } from "../src/server/agents/context-tokenizer";
import { sessionInstructions, sqlAnalysisInstructions, sqlInstructions } from "../src/server/agents/prompt";
import { LOCAL_DUCKDB_ID } from "../src/shared/local-duckdb";
import { boardAgentInstructions, linkedChartInstructions, mentionsChart } from "../src/server/agents/board-context";
import Ajv2020 from "ajv/dist/2020";
import { experimentSearch, measureDiscovery } from "../scripts/test-stand/agent-discovery";

const serialized = (data: unknown) => JSON.stringify(data);
const tokens = (data: unknown) => estimateContextText(serialized(data));
const search = (query: string, schema = false) =>
  searchTools(miracleTools, { query, schema });

it("finds actions for new and ambiguous requests on the first compact page in both modes", () => {
  const economy = AgentManager.prototype.availableTools({ economical: true } as ActiveAgent);
  for (const tools of [miracleTools, economy]) {
    const report = measureDiscovery(tools);
    expect(report.misses).toEqual([]);
    expect(report.maxTokens).toBeLessThan(900);
  }
  expect(search("график функции")).toMatchObject({ guidance: expect.stringContaining("functionPlot") });
  expect(serialized(search("график функции"))).not.toContain("create_linked_charts");
  expect(search("подписи данных")).toMatchObject({ guidance: expect.stringContaining("labelColumn") });
});

it("routes uncertainty plots and hypothesis tests without hijacking SQL intervals", () => {
  const economy = AgentManager.prototype.availableTools({ economical: true } as ActiveAgent);
  for (const tools of [miracleTools, economy]) {
    const report = measureDiscovery(tools, experimentSearch);
    expect(report).toMatchObject({ hits: 17, total: 17, misses: [] });
    expect(report.maxTokens).toBeLessThan(900);
  }
  expect(search("forest plot")).toMatchObject({ guidance: expect.stringContaining("section intervals") });
  expect(serialized(search("SQL интервалы в днях"))).not.toContain("section intervals");
});

it("keeps the bootstrap independent of the catalog, with bounded topical reads", () => {
  const exposed = exposedTools(miracleTools, false);
  expect(exposed.map((t) => t.name)).toEqual([
    "search_tools",
    "read_tool",
    "call_tool",
  ]);
  expect(tokens(exposed)).toBeLessThan(600);
  expect(tokens(exposed)).toBeLessThan(tokens(miracleTools) * 0.05);
  expect(tokens(exposedTools(miracleTools, true))).toBeLessThan(700);
  expect(tokens(boardAgentInstructions)).toBeLessThan(360);
  expect(boardAgentInstructions).toContain(
    "OMIT textColor in both textStyle and textRuns",
  );
  expect(boardAgentInstructions).toContain("get_color_palette");
  expect(boardAgentInstructions).toContain("savedColors by name");
  expect(boardAgentInstructions).not.toContain("role:");
  for (const name of ["board", "доски", "дашборд", "canvas"]) {
    const board = search(name);
    expect(tokens(board)).toBeLessThan(850);
    expect(serialized(board)).toContain("read_board_items");
    expect(serialized(board)).not.toContain("inputSchema");
    expect(
      [
        serialized(exposed),
        sessionInstructions(),
        boardAgentInstructions,
        serialized(board),
      ].join(" "),
    ).not.toMatch(
      /jupyter_|notebook|materialize_result|save_query|run_query|list_connections|read_schema|editor|permission_prompt/i,
    );
  }
  expect(serialized(search("sql"))).not.toMatch(
    /jupyter_|board_patch|chart_guide/,
  );
  expect(serialized(search("jupyter"))).not.toMatch(
    /delegate_board_task|presentation_guide|run_query/,
  );
  expect(serialized(search("research"))).toContain("delegate_review");
  expect(exposedTools(miracleTools, false)).toEqual(exposed);
});

it("explains gateway calls without listing gateways as actions or dropping requested schemas", () => {
  for (const query of [
    "read_tool,call_tool", "search_tools", "как вызвать инструмент?", "How do I use read_tool?",
  ]) {
    const result = search(query, true);
    expect(result, query).toMatchObject({
      items: [],
      hint: expect.stringMatching(/search_tools.*read_tool\(\{name, arguments\}\).*call_tool\(\{name, arguments\}\)/),
    });
    expect(tokens(result)).toBeLessThan(80);
  }
  const names = ["list_connections", "read_schema", "run_query", "query_status", "read_result"];
  for (const query of [
    `read_tool,call_tool,${names.join(",")}`,
    `Схемы для read_tool и call_tool: ${names.join(", ")}`,
    `Search_tools, permission_prompt, unknown_tool, ${names.join(" ")}`,
  ]) {
    expect(search(query, true), query).toEqual({
      hint: expect.stringContaining("read_tool"),
      items: names.map(name => search(name, true)),
    });
  }
  expect(search("как использовать инструмент для текста")).toEqual(search("текст"));
  expect(search("how to use a tool for charts")).toEqual(search("chart"));
});

it("returns exact schemas together, preserving order and paging by count and size", () => {
  for (const names of [
    ["run_query", "query_status", "read_result", "list_connections", "read_schema",
      "list_queries", "read_query", "list_editors", "read_editor"],
    ["board_patch", "board_table_patch", "read_board_scene"],
  ]) {
    const query = ["read_tool", names[0], "missing_tool", "call_tool", ...names.slice(1)].join(", ");
    const first = search(query, true);
    if (!("items" in first)) throw Error(query);
    const count = names[0] === "run_query" ? 8 : 1;
    expect(first.nextOffset).toBe(count);
    expect(first).toHaveProperty("hint");
    expect(Buffer.byteLength(serialized(first))).toBeLessThanOrEqual(12 * 1024);
    const last = searchTools(miracleTools, { query, schema: true, offset: first.nextOffset });
    if (!("items" in last)) throw Error(query);
    expect(last.nextOffset).toBeUndefined();
    expect(last).not.toHaveProperty("hint");
    expect([...first.items, ...last.items]).toEqual(names.map(name => search(name, true)));
  }
});

it("respects scope and schema projections for every action in a batch", () => {
  const scoped = AgentManager.prototype.availableTools({ worker: { proposalOnly: true } } as ActiveAgent);
  const names = ["read_board_scene", "read_board_items"];
  expect(searchTools(scoped, { query: names.join(","), schema: true }, true)).toEqual({
    items: names.map(query => searchTools(scoped, { query, schema: true }, true)),
  });
  for (const name of ["board_patch", "run_query", "permission_prompt", "missing_tool"])
    expect(() => searchTools(scoped, { query: `read_board_items,${name}`, schema: true }, true)).toThrow();
  const board = boardToolDetails(miracleTools);
  const schemas = searchTools(board, { query: "begin_entity_work,get_object_link", schema: true });
  expect(serialized(schemas)).not.toMatch(/notebook|jupyter|editor|connectionId/i);
  for (const available of [miracleTools, board]) {
    for (const [query, modes] of [
      ["begin_entity_work", ["compact", "locks", "items"]],
      ["end_entity_work", ["compact", "locks"]],
      ["board_patch", ["compact", "document", "items"]],
    ] as const) {
      expect(searchTools(available, { query, schema: true })).toMatchObject({
        via: "call_tool",
        inputSchema: { properties: { response: { enum: modes } } },
      });
    }
  }
  const economical = AgentManager.prototype.availableTools({ economical: true } as ActiveAgent);
  expect(() => searchTools(economical, {
    query: "read_board_items,delegate_review", schema: true,
  })).toThrow();
});

it("avoids repeating an attached document's instructions and keeps unrelated guidance", () => {
  const targets = {
    boardId: "board", editorDocumentId: "editor", browserViewId: "view",
    jupyterNotebook: { connectionId: "connection", path: "analysis.ipynb" },
  };
  for (const query of ["sql", "board", "jupyter"]) {
    const original = search(query);
    const focused = searchTools(miracleTools, { query }, false, targets);
    if (!("items" in original) || !("items" in focused)) throw Error(query);
    expect(focused.items).toEqual(original.items);
    expect(tokens(focused)).toBeLessThan(tokens(original) - 80);
  }
  expect(searchTools(miracleTools, { query: "sql" }, false, { boardId: "board" }))
    .toMatchObject({ guidance: sqlInstructions });
  expect(sqlInstructions).toContain("previewRows:5");
  expect(serialized(searchTools(miracleTools, { query: "jupyter" }, false, targets)))
    .toContain("advance offset");
});

it("routes engine metadata searches to SQL and keeps the project ID specific to DuckDB", () => {
  for (const query of ["DuckDB", "research DuckDB SQL table schema", "исследуй колонки ClickHouse", "Trino", "JDBC", "PostgreSQL"]) {
    const result = search(query);
    if (!("items" in result)) throw Error(query);
    expect(result.items.map(item => item.name)).toEqual(expect.arrayContaining(["read_schema", "run_query"]));
    const hint = sqlAnalysisInstructions(query)!;
    expect(result).toHaveProperty("guidance", hint);
    expect(hint).toContain('kind:"columns"');
    expect(hint.includes(LOCAL_DUCKDB_ID)).toBe(query.includes("DuckDB"));
    expect(tokens(hint)).toBeLessThan(320);
    expect(searchTools(miracleTools, { query }, false, { editorDocumentId: "editor" }))
      .not.toHaveProperty("guidance");
  }
  expect(search("research DuckDB")).toHaveProperty("workflow");
  expect(searchTools(miracleTools, { query: "duckdb" }, true)).not.toHaveProperty("guidance");
});

it("only adds the standalone hint for SQL markers or a qualified table", () => {
  for (const message of ["SELECT region FROM sales", "В таблице mart.orders", "Use table retail.sales", "Составь SQL"])
    expect(sqlAnalysisInstructions(message)).toContain("list_connections");
  for (const message of ["Отформатируй таблицу", "Заголовок на доске", "myduckdb2", "sqlalchemy", "Запрос от клиента"])
    expect(sqlAnalysisInstructions(message)).toBeUndefined();
});

it("recognizes inflected table names without treating arbitrary suffixes as SQL markers", () => {
  for (const word of ["таблиц", "таблица", "таблицей", "таблицею", "таблицу", "таблицы", "ТАБЛИЦАМИ", "таблицах", "таблицам"])
    expect(sqlAnalysisInstructions(`Работа с ${word} "схема.заказы"`)).toContain("list_connections");
  expect(sqlAnalysisInstructions("Таблицирование данных.csv")).toBeUndefined();
});

it("keeps the chart workflow and ready-made links specific to chart requests", () => {
  for (const text of ["Построй графики", "Проверь диаграмму", "Plot sales", "linked charts"])
    expect(mentionsChart.test(text)).toBe(true);
  for (const text of ["Измени цвет статуса", "Поправь таблицу", "Update the labels"])
    expect(mentionsChart.test(text)).toBe(false);
  expect(sessionInstructions()).not.toContain("Reuse returned markdown");
  expect(sessionInstructions(true, true)).toContain("Reuse returned markdown");
  expect(linkedChartInstructions).toContain("inspect_board_charts");
  expect(linkedChartInstructions).toContain("create_linked_charts");
  expect(tokens(linkedChartInstructions)).toBeLessThan(400);
});

it("offers standalone charts on slides and still resolves an explicit board request", () => {
  const targets = { boardId: "deck", slideId: "slide" };
  for (const result of [
    searchTools(miracleTools, { query: "график" }, false, targets),
    search("диаграмма Ганта на слайде"),
  ]) {
    expect(result).toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ name: "copy_board_items" })]),
    });
    expect(serialized(result)).not.toContain("create_linked_charts");
  }
  const board = searchTools(miracleTools, { query: "график на доске" }, false, targets);
  expect(serialized(board)).toContain("create_linked_charts");
});

it("only suggests viewport checks for attached boards with a browser, keeping exact lookups for steers", () => {
  const board = { boardId: "deck", slideId: "slide" };
  for (const query of ["presentation", "chart", "table", "board", "text", "layout"]) {
    const option = expect.objectContaining({ name: "inspect_board_view" });
    const offline = searchTools(miracleTools, { query }, false, board);
    const live = searchTools(miracleTools, { query }, false, { ...board, browserViewId: "view" });
    expect(offline, query).toMatchObject({ items: expect.not.arrayContaining([option]) });
    expect(live, query).toMatchObject({ items: expect.arrayContaining([option]) });
  }
  const exact = { query: "inspect_board_view", schema: true };
  expect(searchTools(miracleTools, exact, false, board)).toEqual(search(exact.query, true));
});

it("discovers bounded linked chart schemas and restricts board reviewers to inspection", () => {
  const inspect = "inspect_board_charts", create = "create_linked_charts";
  const ajv = new Ajv2020({ strict: false, validateFormats: false });
  const tools = search("проверить графики");
  expect(tools).toMatchObject({
    items: expect.arrayContaining([expect.objectContaining({ name: inspect }), expect.objectContaining({ name: create })]),
  });
  for (const action of [inspect, create]) {
    const result = search(action, true);
    if (!("inputSchema" in result) || !result.inputSchema) throw Error(action);
    expect(result.via).toBe(action === inspect ? "read_tool" : "call_tool");
    const validate = ajv.compile(result.inputSchema);
    const batch = (n: number) => action === inspect
      ? { id: "board", chartIds: Array.from({ length: n }, (_, i) => "chart" + i) }
      : { id: "board", baseRevision: 1, mutationId: "uuid", sourceId: "table",
          charts: Array.from({ length: n }, (_, i) => ({
            id: "chart" + i, title: "Sales", x: 640 * i, y: 0, width: 640, height: 360,
            chart: { kind: "bar", x: "month", y: ["sales"], legend: true, stacked: true },
          })) };
    expect(validate(batch(8))).toBe(true);
    expect(validate(batch(9))).toBe(false);
    expect(validate(batch(0))).toBe(false);
  }
  const assigned = (worker: Partial<NonNullable<ActiveAgent["worker"]>>) =>
    AgentManager.prototype.availableTools({ worker } as ActiveAgent).map(t => t.name);
  const review = assigned({ review: { kind: "board", id: "board" } });
  expect(review).toContain(inspect);
  expect(review).not.toContain(create);
  expect(assigned({ proposalOnly: true })).not.toContain(create);
});

it("exposes bounded optional SQL waits and previews through the correct gateways", () => {
  const ajv = new Ajv2020({ strict: false, validateFormats: false });
  for (const name of ["run_query", "query_status"]) {
    const result = search(name, true);
    if (!("inputSchema" in result) || !result.inputSchema) throw Error(name);
    expect(result.via).toBe(name === "run_query" ? "call_tool" : "read_tool");
    const validate = ajv.compile(result.inputSchema);
    const required = name === "run_query"
      ? { connectionId: "a", mutationId: "b", sql: "SELECT 1" } : { id: "c" };
    expect(validate(required)).toBe(true);
    expect(validate({ ...required, waitMs: 10000, previewRows: 64 })).toBe(true);
    expect(validate({ ...required, waitMs: 0, previewRows: 1 })).toBe(true);
    expect(validate({ ...required, waitMs: 10001 })).toBe(false);
    expect(validate({ ...required, previewRows: 65 })).toBe(false);
  }
});

it("routes canvas vocabulary to compact guides, typed actions and the right gateway", () => {
  for (const [terms, actions] of [
    [["стикер", "текст", "шрифт", "textRuns", "углы фигуры", "обводка", "sticky notes",
      "скруглить угол", "полужирный", "подчеркни слово"],
      ["presentation_guide", "board_patch", "get_text_styles", "get_color_palette"]],
    [["слои", "позиционирование", "выравнивание", "фрейм", "разгруппировать", "layout", "move", "anchor position",
      "разместить стикер", "размещение", "перемещение групп", "подвинь фигуру"],
      ["presentation_guide", "read_board_scene", "board_spatial"]],
    [["шаблоны", "шаблон слайда", "templates"], ["presentation_template", "list_boards", "presentation_guide"]],
    [["диапазон", "ячейка", "cells", "ячейки таблицы", "ячейки в таблице", "таблица с ячейками", "перенос текста", "row order"],
      ["table_guide", "board_table_format", "board_table_patch", "preview_board_table"]],
  ]) {
    for (const query of terms) {
      const topic = search(query);
      expect(tokens(topic), query).toBeLessThan(850);
      expect(topic, query).toMatchObject({
        items: expect.arrayContaining(actions.map(name => expect.objectContaining({ name }))),
      });
    }
  }
  expect(search("presentation_template", true)).toMatchObject({
    via: "call_tool",
    required: expect.arrayContaining(["action", "sourceBoardId", "sourceRevision", "mutationId"]),
    optional: expect.arrayContaining(["name", "slideId", "baseRevision", "afterSlideId"]),
  });
  for (const query of ["ячейка ноутбука", "ячейки Python", "выполнить ячейку", "notebook cell"]) {
    expect(search(query), query).toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ name: "jupyter_edit_cell" })]),
    });
  }
  expect(search("контекст проекта")).toMatchObject({
    items: expect.arrayContaining([expect.objectContaining({ name: "project_context" })]),
  });
});

it("advertises the correct required inputs for each template action", () => {
  const tool = miracleTools.find(t => t.name === "presentation_template")!;
  const validate = new Ajv2020({ strict: false, validateFormats: false }).compile(tool.inputSchema);
  const sourceBoardId = "00000000-0000-4000-8000-000000000001";
  const mutationId = "00000000-0000-4000-8000-000000000002";
  const common = { sourceBoardId, sourceRevision: 1, mutationId };
  const target = { slideId: "first", id: sourceBoardId, baseRevision: 2, afterSlideId: "last" };
  for (const action of ["save", "create"]) {
    expect(validate({ ...common, action, name: "Report" })).toBe(true);
    expect(validate({ ...common, action })).toBe(false);
    expect(validate({ ...common, action, name: "Report", ...target })).toBe(false);
  }
  expect(validate({ ...common, action: "insert", ...target })).toBe(true);
  expect(validate({ ...common, action: "insert", name: "Report" })).toBe(false);
});

it("finds native chart controls by feature and from the presentation topic", () => {
  const native = expect.objectContaining({ name: "chart_guide", via: "read_tool" });
  for (const query of [
    "оси", "легенда", "подложка", "спарклайн", "гистограмма", "накопление",
    "sparkline KPI", "axisSettings", "percent100", "stackMode", "legend", "seriesColors",
  ]) {
    expect(search(query), query).toMatchObject({
      items: expect.arrayContaining([native]),
    });
  }
  expect(search("подложка слайда")).toMatchObject({
    items: expect.arrayContaining([native, expect.objectContaining({ name: "presentation_guide" })]),
  });
  expect(searchTools([], { query: "KPI" }, true)).toMatchObject({ items: [] });
});

it("discovers table column edits by control name and exposes the typed patch schema", () => {
  for (const query of [
    "Тип и SQL-выражение",
    "формат столбца",
    "ячейки таблицы",
    "вложенные строки",
    "nested rows",
    "nesting",
    "checkbox",
    "formula",
  ]) {
    const found = search(query);
    if (!("items" in found)) throw Error(query);
    expect(
      found.items.map(({ name }) => name),
      query,
    ).toEqual(
      expect.arrayContaining([
        "table_guide",
        "board_table_patch",
        "preview_board_table",
      ]),
    );
  }
  const tool = miracleTools.find((tool) => tool.name === "board_table_patch")!;
  const validate = new Ajv2020({
    strict: false,
    validateFormats: false,
  }).compile(tool.inputSchema);
  const request = {
    id: "00000000-0000-4000-8000-000000000001",
    nodeId: "sheet",
    baseRevision: 1,
    mutationId: "00000000-0000-4000-8000-000000000002",
    newColumns: [{ id: "ok", name: "Approved", type: "boolean" }],
    cells: [{ rowId: "r1", columnId: "ok", value: false }],
  };
  const accepts = (fields: object) =>
    validate({ ...request, columns: [{ id: "sales", ...fields }] });
  expect(accepts({ type: "number", formula: '"Count" * 2', decimals: 0 })).toBe(
    true,
  );
  expect(
    accepts({
      formula: null,
      decimals: null,
      width: null,
      align: null,
      nullText: null,
    }),
  ).toBe(true);
  expect(accepts({ decimals: 13 })).toBe(false);
  expect(accepts({ type: "date" })).toBe(false);
  expect(accepts({ dataType: "date" })).toBe(true);
  const nesting = { groupBy: ["date", "country"], column: "platform", root: "Итого" };
  const acceptsNesting = (value: unknown) =>
    validate({ ...request, nesting: value });
  expect(acceptsNesting(nesting)).toBe(true);
  expect(acceptsNesting({ ...nesting, root: null, multilevel: true })).toBe(true);
  expect(acceptsNesting(null)).toBe(true);
  expect(acceptsNesting({ ...nesting, multilevel: "true" })).toBe(false);
  expect(acceptsNesting({ ...nesting, root: "x".repeat(2001) })).toBe(false);
  expect(acceptsNesting({ ...nesting, groupBy: [""] })).toBe(false);
  expect(acceptsNesting({ ...nesting, extra: true })).toBe(false);
});

it("projects shared action schemas for a board without changing cross-document tools", () => {
  const board = boardToolDetails(miracleTools);
  for (const query of [
    "begin_entity_work",
    "inspect_entity_work",
    "end_entity_work",
    "get_object_link",
    "open_object",
  ]) {
    const details = searchTools(board, { query, schema: true });
    expect(serialized(details)).toContain("board");
    expect(serialized(details)).not.toMatch(
      /notebook|jupyter|editor|connectionId/i,
    );
    expect(serialized(search("all:" + query, true))).toMatch(/notebook/);
  }
  const topic = search("board", true);
  expect(serialized(topic)).not.toMatch(/inputSchema|presentation_guide/);
  expect(topic).toHaveProperty("hint");
});

it("finds every task by topic and exact name, preserving the real schema and annotations", () => {
  const names = new Set<string>();
  for (const query of [
    "board",
    "график",
    "таблицы",
    "презентация",
    "sql",
    "ноутбук",
    "источники",
    "project",
    "ui",
    "parallel",
    "image",
  ]) {
    for (const entry of catalog(miracleTools, query)) names.add(entry.name);
  }
  const ajv = new Ajv2020({ strict: false, validateFormats: false });
  for (const t of exposedTools(miracleTools, false)) {
    const validate = ajv.compile(t.inputSchema);
    expect(
      validate(
        t.name === "search_tools"
          ? { query: "board" }
          : { name: "read_board", arguments: { id: "a" } },
      ),
    ).toBe(true);
    expect(
      validate(
        t.name === "search_tools" ? {} : { name: "read_board", arguments: [] },
      ),
    ).toBe(false);
  }
  for (const t of miracleTools) {
    if (t.name === "permission_prompt") continue;
    expect(() => ajv.compile(t.inputSchema), t.name).not.toThrow();
    expect(names.has(t.name), t.name).toBe(true);
    const exact = search(t.name, true);
    expect(exact).toMatchObject({
      name: t.name,
      inputSchema: t.inputSchema,
      annotations: t.annotations,
    });
    expect(tokens(exact), t.name).toBeLessThan(4200);
    const via = t.annotations.readOnlyHint ? "read_tool" : "call_tool";
    expect(resolveMcpCall(miracleTools, via, { name: t.name })).toEqual({
      name: t.name,
      input: {},
    });
    if (via === "call_tool")
      expect(() =>
        resolveMcpCall(miracleTools, "read_tool", { name: t.name }),
      ).toThrow();
  }
});

function catalog(available: typeof miracleTools, query: string, worker = false) {
  const entries = [];
  for (;;) {
    const page = searchTools(available, { query, offset: entries.length }, worker);
    if (!("items" in page)) throw Error(query);
    expect(page.items.length).toBeLessThanOrEqual(20);
    entries.push(...page.items);
    if (page.nextOffset == null) return entries;
    expect(page.items.length).toBeGreaterThan(0);
    expect(page.nextOffset).toBe(entries.length);
  }
}

it("lists and resolves exactly the scoped actions and schemas in every assignment", () => {
  const modes = [
    {}, { economical: true }, { nativeReader: true },
    ...[false, true].flatMap(proposalOnly => [
      { worker: { proposalOnly } },
      { worker: { notebook: {}, proposalOnly } },
    ]),
    ...["result", "notebook", "board"].map(kind => ({ worker: { review: { kind } } })),
  ];
  for (const mode of modes) {
    const nativeReader = "nativeReader" in mode;
    const worker = "worker" in mode || nativeReader;
    const scoped = AgentManager.prototype.availableTools(mode as ActiveAgent, nativeReader);
    const actions = scoped.filter(({ name }) => name !== "permission_prompt");
    const names = actions.map(({ name }) => name);
    const entries = catalog(scoped, "all", worker);
    expect(entries.map(({ name }) => name), JSON.stringify(mode)).toEqual(names);
    expect(new Set(names).size).toBe(names.length);
    const gateways = ["search_tools", "read_tool"];
    if (actions.some(t => !t.annotations.readOnlyHint)) gateways.push("call_tool");
    if (nativeReader) {
      expect(gateways).not.toContain("call_tool");
      expect(names).not.toContain("prepare_pull_request");
      expect(names).toContain("inspect_board_charts");
    }
    for (const claude of [false, true]) {
      expect(exposedTools(scoped, claude).map(t => t.name)).toEqual(
        claude && scoped.some(t => t.name === "permission_prompt") ? [...gateways, "permission_prompt"] : gateways,
      );
    }
    for (const { name, via, ...args } of entries) {
      const tool = actions.find(t => t.name === name)!;
      expect(gateways).toContain(via);
      expect(searchTools(scoped, { query: name, schema: true }, worker)).toMatchObject({
        ...args, ...tool, via,
      });
      expect(resolveMcpCall(scoped, via, { name })).toEqual({ name, input: {} });
    }
    for (const { name } of miracleTools) {
      if (names.includes(name)) continue;
      expect(searchTools(scoped, { query: name }, worker), name).toMatchObject({ items: [] });
      expect(() => searchTools(scoped, { query: name, schema: true }, worker)).toThrow();
      expect(() => resolveMcpCall(scoped, "read_tool", { name })).toThrow();
      expect(() => resolveMcpCall(scoped, "call_tool", { name })).toThrow();
    }
  }
});

it("keeps unavailable helpers out of economical search guidance and workflows", () => {
  const tools = AgentManager.prototype.availableTools({ economical: true } as ActiveAgent);
  for (const query of ["board", "presentation", "jupyter", "research", "parallel"]) {
    expect(serialized(searchTools(tools, { query })), query)
      .not.toMatch(/delegate_|board_task_status|cancel_board_task|launch .*assignments/i);
  }
});

it("finds guides, folders, window actions and helpers by user-facing terms", () => {
  for (const [terms, expected] of [
    [["guides", "справочники"], miracleTools.filter(t => t.name.endsWith("_guide")).map(t => t.name)],
    [["folders", "directory", "папки"], ["list_project_files", "read_project_file", "write_project_file"]],
    [["agent panel", "окно агента", "вкладки SQL", "чат", "профиль агента", "терминал"], ["list_open_windows", "focus_window", "show_panel"]],
    [["показатели графика"], ["chart_guide"]],
    [["palette", "theme", "colour", "название цвета", "сохранённые цвета", "палитра проекта", "доска", "chart", "презентация", "table"], ["get_color_palette"]],
    [["workers", "помощники"], ["delegate_board_task", "delegate_notebook_task", "delegate_review", "board_task_status"]],
  ]) {
    for (const query of terms) {
      expect(catalog(miracleTools, query).map(t => t.name), query).toEqual(expect.arrayContaining(expected));
    }
  }
});

it("routes navigation and pane requests to the first UI page in English and Russian", () => {
  for (const [name, terms] of [
    ["list_open_windows", ["Список окон?", "Что сейчас открыто?", "активный документ", "what's on screen?", "active document"]],
    ["focus_window", ["Переключись на доску", "фокус", "перейди в редактор", "switch to the board", "go to editor"]],
    ["open_object", ["Открой SQL-файл", "покажи слайд 3", "open a notebook", "open presentation", "show slide"]],
    ["show_panel", ["история запросов", "настройки", "покажи источники", "справка", "query history", "help", "settings", "open search", "show connections"]],
    ["start_walkthrough", ["Покажи по шагам", "пошаговый показ", "guided tour", "walk me through"]],
    ["arrange_windows", ["разделить экран", "поменять раскладку", "Закрой вкладку", "доска и SQL рядом", "две доски рядом", "split", "resize panes", "restore layout", "board and editor side by side"]],
  ] as const) {
    for (const query of terms) {
      expect(search(query), query).toMatchObject({
        items: expect.arrayContaining([expect.objectContaining({ name })]),
      });
    }
  }
  const ui = search("окна");
  expect(ui).toMatchObject({ guidance: expect.stringMatching(/arrange_windows.*gridColumn/) });
  expect(tokens(ui)).toBeLessThan(450);
  expect(exposedTools(miracleTools, false).find(t => t.name === "call_tool")?.description)
    .toMatch(/only if .*mutationId/i);
});

it("keeps analysis and document editing distinct from window management", () => {
  for (const [query, name] of [
    ["покажи схему источника", "read_schema"],
    ["SQL window functions", "run_query"],
    ["show tables", "board_table_patch"],
    ["place two charts side by side on a board", "chart_guide"],
    ["настройки графика", "chart_guide"],
    ["разместить стикер рядом с графиком на доске", "chart_guide"],
    ["изменить размер фигуры", "board_spatial"],
    ["отредактировать ноутбук", "jupyter_read_notebook"],
    ["показатели графика", "chart_guide"],
    ["поместить фигуры рядом на доске", "board_patch"],
  ]) {
    const names = catalog(miracleTools, query).map(item => item.name);
    expect(names, query).toContain(name);
    expect(names, query).not.toContain("arrange_windows");
  }
});

it("isolates reviews and prevents recursion or permission callbacks via a gateway", () => {
  const subset = miracleTools.filter((t) =>
    ["read_result", "permission_prompt"].includes(t.name),
  );
  expect(exposedTools(subset, false).map((t) => t.name)).toEqual([
    "search_tools",
    "read_tool",
  ]);
  for (const name of [
    "call_tool",
    "permission_prompt",
    "run_query",
    "__proto__",
    "constructor",
  ]) {
    expect(() => resolveMcpCall(subset, "read_tool", { name })).toThrow();
    expect(() => resolveMcpCall(subset, "call_tool", { name })).toThrow();
    expect(() =>
      searchTools(subset, { query: name, schema: true }, true),
    ).toThrow();
  }
  for (const name of ["read_tool", "call_tool", "search_tools"]) {
    const catalogWithGateway = [...miracleTools, { ...subset[0], name }];
    for (const via of ["read_tool", "call_tool"])
      expect(() => resolveMcpCall(catalogWithGateway, via, { name })).toThrow();
  }
  const scoped = searchTools(subset, {
    query: "search_tools,read_tool,call_tool,permission_prompt,run_query,read_result", schema: true,
  }, true);
  expect(scoped).toEqual({
    hint: expect.stringContaining("read_tool"),
    items: [searchTools(subset, { query: "read_result", schema: true }, true)],
  });
  expect(serialized(scoped)).not.toMatch(/call_tool|permission_prompt|run_query/);
  expect(searchTools(subset, { query: "board" }, true)).toMatchObject({
    items: [],
  });
  expect(searchTools(subset, { query: "research" }, true)).not.toHaveProperty(
    "workflow",
  );
  expect(searchTools(subset, { query: "sql" }, true)).not.toHaveProperty(
    "guidance",
  );
});

it("leaves delegation optional and describes automatic result delivery", () => {
  const instructions = [sessionInstructions(), boardAgentInstructions, serialized(search("research")), serialized(search("parallel"))].join(" ");
  expect(instructions).not.toMatch(/start two|start scoped helpers early|as soon as evidence exists|board_task_status with waitMs/i);
  expect(instructions).toContain("Delegation is optional");
  expect(instructions).toContain("native read-only helpers");
  expect(instructions).toContain('fork_turns:"none"');
  expect(sessionInstructions(true)).not.toContain("fork_turns");
  expect(instructions).toContain("Miracle resumes you");
  expect(instructions).toContain("disjoint");
});
