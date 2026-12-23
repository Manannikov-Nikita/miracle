import { expect, it } from "vitest";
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
  expect(boardAgentInstructions).toContain(
    "OMIT textColor in both textStyle and textRuns",
  );
  for (const name of ["board", "доски", "дашборд", "canvas"]) {
    const board = search(name);
    expect(tokens(board)).toBeLessThan(1100);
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
    const page = search(query);
    if (!("items" in page)) throw Error(query);
    for (const entry of page.items) names.add(entry.name);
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
