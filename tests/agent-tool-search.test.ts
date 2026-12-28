import { expect, it } from "vitest";
import { AgentManager, type ActiveAgent } from "../src/server/agents/manager";
import { boardToolDetails, miracleTools } from "../src/server/agents/tools";
import {
  exposedTools,
  resolveMcpCall,
  searchTools,
} from "../src/server/agents/tool-search";
import { estimateContextText } from "../src/server/agents/context-tokenizer";
import { sessionInstructions } from "../src/server/agents/prompt";
import { boardAgentInstructions } from "../src/server/agents/board-context";
import Ajv2020 from "ajv/dist/2020";

const serialized = (data: unknown) => JSON.stringify(data);
const tokens = (data: unknown) => estimateContextText(serialized(data));
const search = (query: string, schema = false) =>
  searchTools(miracleTools, { query, schema });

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
        sessionInstructions,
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
    {}, { economical: true },
    ...[false, true].flatMap(proposalOnly => [
      { worker: { proposalOnly } },
      { worker: { notebook: {}, proposalOnly } },
    ]),
    ...["result", "notebook", "board"].map(kind => ({ worker: { review: { kind } } })),
  ];
  for (const mode of modes) {
    const worker = "worker" in mode;
    const scoped = AgentManager.prototype.availableTools(mode as ActiveAgent);
    const actions = scoped.filter(({ name }) => name !== "permission_prompt");
    const names = actions.map(({ name }) => name);
    const entries = catalog(scoped, "all", worker);
    expect(entries.map(({ name }) => name), JSON.stringify(mode)).toEqual(names);
    expect(new Set(names).size).toBe(names.length);
    const gateways = ["search_tools", "read_tool"];
    if (actions.some(t => !t.annotations.readOnlyHint)) gateways.push("call_tool");
    for (const claude of [false, true]) {
      expect(exposedTools(scoped, claude).map(t => t.name)).toEqual(
        claude ? [...gateways, "permission_prompt"] : gateways,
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

it("isolates reviews and prevents recursion or permission callbacks via a gateway", () => {
  const subset = miracleTools.filter((t) =>
    ["read_result", "permission_prompt"].includes(t.name),
  );
  expect(exposedTools(subset, false).map((t) => t.name)).toEqual([
    "search_tools",
    "read_tool",
  ]);
  for (const name of [
    "read_tool",
    "call_tool",
    "search_tools",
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
