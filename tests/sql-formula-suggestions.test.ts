import { describe, expect, it } from "vitest";
import {
  getSqlFormulaSuggestionEdit,
  getSqlFormulaSuggestions,
} from "../src/client/board/sql-formula-suggestions";
import {
  parseVisualTableFormula,
  visualTableAggregateFunctions,
  visualTableScalarFunctions,
} from "../src/shared/visual-table-formula";
import type { VisualTableColumn } from "../src/shared/visual-table";

const columns: VisualTableColumn[] = [
  { id: "revenue", name: "Выручка за день", type: "number" },
  { id: "region", name: "Регион [город]", type: "text" },
  {
    id: "total",
    name: "Итого",
    type: "number",
    formula: "SUM([Выручка за день])",
  },
];

const cursorIn = (formula: string) =>
  [formula.replace("|", ""), formula.indexOf("|")] as const;

function suggestions(formula: string) {
  return getSqlFormulaSuggestions(...cursorIn(formula), columns);
}

function insert(formula: string, label: string) {
  const [value, cursor] = cursorIn(formula);
  const item = suggestions(formula).items.find((item) => item.label === label);
  expect(item).toBeDefined();
  const edit = getSqlFormulaSuggestionEdit(value, cursor, item!);
  expect(edit).toBeDefined();
  const updated =
    value.slice(0, edit!.start) + edit!.text + value.slice(edit!.end);
  return updated.slice(0, edit!.cursor) + "|" + updated.slice(edit!.cursor);
}

describe("SQL formula suggestions", () => {
  it("offers the supported functions with examples understood by the formula parser", () => {
    const functions = suggestions("|").items.filter(
      (item) => item.kind === "function",
    );
    expect(new Set(functions.map((item) => item.label.toLowerCase()))).toEqual(
      new Set([
        ...visualTableScalarFunctions,
        ...visualTableAggregateFunctions,
      ]),
    );
    for (const fn of functions)
      expect(() => parseVisualTableFormula(fn.example, columns)).not.toThrow();
    expect(functions.find((item) => item.label === "SUM")).toMatchObject({
      aggregate: true,
      description: expect.stringMatching(/всем строкам/),
      inputs: expect.stringContaining("числовой столбец"),
      example: 'SUM("Выручка за день")',
    });
  });

  it("uses the available columns and excludes the column being edited", () => {
    const { items } = getSqlFormulaSuggestions("=", 1, columns, "revenue");
    expect(items.filter((item) => item.kind === "column")).toEqual([
      {
        kind: "column",
        id: "region",
        label: "Регион [город]",
        columnType: "text",
      },
      {
        kind: "column",
        id: "total",
        label: "Итого",
        columnType: "number",
        formula: "SUM([Выручка за день])",
      },
    ]);
  });

  it("matches case-insensitively and inserts a function with the caret inside", () => {
    expect(suggestions("su|").items.map((item) => item.label)).toEqual(["SUM"]);
    expect(insert("=[Выручка за день] / su| + 1", "SUM")).toBe(
      "=[Выручка за день] / SUM(|) + 1",
    );
  });

  it("reuses existing parentheses and leaves the argument and following expression intact", () => {
    expect(insert("=SU|m ([Выручка за день]) + 1", "SUM")).toBe(
      "=SUM (|[Выручка за день]) + 1",
    );
    expect(suggestions("ре|() + 1").items).toEqual([]);
  });

  it("inserts double-quoted names even when completing legacy bracket notation", () => {
    expect(insert("=1 + [регион [го|] - 2", "Регион [город]")).toBe(
      '=1 + "Регион [город]"| - 2',
    );
    expect(insert("=выР|", "Выручка за день")).toBe('="Выручка за день"|');
    expect(insert('="за де|"', "Выручка за день")).toBe('="Выручка за день"|');
    expect(insert("=[Регион [город]]|", "Регион [город]")).toBe(
      '="Регион [город]"|',
    );
  });

  it("doubles embedded quotes and leaves the caret after the complete name", () => {
    const column: VisualTableColumn = {
      id: "net",
      name: 'Цена "нетто"',
      type: "number",
    };
    const [formula, cursor] = cursorIn('="Цена ""не|" / 2');
    const { items } = getSqlFormulaSuggestions(formula, cursor, [column]);
    const edit = getSqlFormulaSuggestionEdit(formula, cursor, items[0]);
    const reference = '"Цена ""нетто"""';
    expect(edit).toEqual({
      start: 1,
      end: formula.indexOf(" /"),
      text: reference,
      cursor: 1 + reference.length,
    });
    expect(parseVisualTableFormula(reference, [column])).toEqual({
      kind: "column",
      id: column.id,
    });
  });

  it.each([
    "CONCAT('su|m', '')",
    "CONCAT('comma, then ''su|m",
    "=12|.5 + 2",
    "=NU|LL",
    "=TRUE|",
    "=[Выручка за день]| ",
    '="Выручка за день"| ',
    "=su|[Выручка за день]",
    "=|[Выручка за день]",
    "=1 |",
  ])("leaves literals and adjacent expressions alone in %s", (formula) => {
    expect(suggestions(formula).items).toEqual([]);
  });

  it("shows expression suggestions after commas and operators inside calls", () => {
    const afterComma = suggestions("ROUND(ABS(1), |");
    expect(afterComma.items.length).toBeGreaterThan(0);
    expect(afterComma.enclosingFunction?.label).toBe("ROUND");
    const insideGroup = suggestions("COALESCE((1 + |), 0)");
    expect(insideGroup.items.length).toBeGreaterThan(0);
    expect(insideGroup.enclosingFunction?.label).toBe("COALESCE");
  });

  it("ranks matching argument types first while preserving table order within each type group", () => {
    const textFirst = [columns[1], columns[2], columns[0]];
    const sum = getSqlFormulaSuggestions(...cursorIn("SUM(|)"), textFirst);
    expect(sum.items.slice(0, 3).map((item) => item.id)).toEqual([
      "total",
      "revenue",
      "region",
    ]);

    const lower = suggestions("LOWER(|)");
    expect(lower.items.slice(0, 3).map((item) => item.id)).toEqual([
      "region",
      "revenue",
      "total",
    ]);
  });

  it("omits invalid nested aggregates while offering row functions and columns", () => {
    const { items, enclosingFunction } = suggestions("SUM(ABS(|))");
    expect(enclosingFunction?.label).toBe("ABS");
    expect(items.some((item) => item.kind === "column")).toBe(true);
    expect(
      items.some((item) => item.kind === "function" && !item.aggregate),
    ).toBe(true);
    expect(
      items.some((item) => item.kind === "function" && item.aggregate),
    ).toBe(false);
  });
});
