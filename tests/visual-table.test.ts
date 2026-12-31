import { describe, expect, it } from "vitest";
import {
  createEmptyVisualTable,
  createResultVisualTable,
  canEditVisualTableCell,
  isVisualTableSourceCell,
  renameVisualTableColumn,
  resetVisualTableColumnNames,
  setVisualTableCell,
  visualTableCaption,
  visualTableColumnPlaceholder,
  visualTableSpecSchema,
  VISUAL_TABLE_VALUE_UNSUPPORTED,
} from "../src/shared/visual-table";
import type { ResultSet } from "../src/shared/types";
import {
  normalizeVisualFormulaQuotes,
  visualFormulaColumnReferences,
  visualFormulaLengthLimit,
} from "../src/shared/visual-table-formula";

const result: ResultSet = {
  id: "28cbf200-a1b9-4ed3-b6ea-d0db36935476",
  columns: [
    { id: "quantity", name: "Количество", type: "Int64" },
    { id: "price", name: "Цена", type: "Decimal(20,4)" },
  ],
  rowCount: 2,
  byteCount: 100,
  createdAt: "2026-11-13T00:00:00.000Z",
  source: {
    connectionId: "04dfc44d-ecc6-4ce2-8d83-8403bb40fb94",
    sql: "select * from sales",
  },
};

describe("visual table document", () => {
  it("normalizes only bracketed references and escapes quotes once", () => {
    const formula = `=concat('[Цена] ''[USD]''', [Цена "USD"]], нетто], "Текст [1]")`;
    const normalized = `=concat('[Цена] ''[USD]''', "Цена ""USD""], нетто", "Текст [1]")`;
    expect(normalizeVisualFormulaQuotes(formula)).toBe(normalized);
    expect(normalizeVisualFormulaQuotes(normalized)).toBe(normalized);
    expect(normalizeVisualFormulaQuotes("[Цена] + [Ито")).toBe('"Цена" + [Ито');
  });

  it("keeps a legacy formula valid if escaping quotes would exceed the limit", () => {
    const name = '[Цена "USD"]';
    const formula = "=".padEnd(visualFormulaLengthLimit - name.length) + name;
    expect(normalizeVisualFormulaQuotes(formula)).toBe(formula);
  });

  it("finds complete column references in an unfinished formula", () => {
    const table = createEmptyVisualTable();
    table.columns = [
      { id: "price", name: 'Цена "нетто"', type: "number" },
      { id: "tax", name: "Налог", type: "number" },
      { id: "sum", name: "SUM", type: "number" },
      { id: "result", name: "Итого] брутто", type: "number" },
    ];
    const formula = `=SUM("Цена ""нетто""", нАЛОГ, [Итого]] брутто], 'Налог') + @"Цена`;
    const references = visualFormulaColumnReferences(formula, table.columns);
    expect(
      references.map(({ columnId, start, end }) => [
        columnId,
        formula.slice(start, end),
      ]),
    ).toEqual([
      ["price", '"Цена ""нетто"""'],
      ["tax", "нАЛОГ"],
      ["result", "[Итого]] брутто]"],
    ]);
  });

  it("creates isolated editable empty rows and stores cell changes without mutating the original", () => {
    const table = createEmptyVisualTable();
    expect(table.headerRow).toBe(false);
    expect(table.columns.map(c => c.type)).toEqual(["text", "text", "text"]);
    expect(table.rows).toHaveLength(2);
    expect(new Set(table.rows!.map((row) => row.id)).size).toBe(2);
    expect(table.columns.map(c => visualTableCaption(table, c))).toEqual(["", "", ""]);
    const next = setVisualTableCell(
      table,
      table.rows![0].id,
      table.columns[1].id,
      "9007199254740993.01",
    );
    expect(next.edits[0].value).toBe("9007199254740993.01");
    expect(table.edits).toEqual([]);
    expect(visualTableSpecSchema.parse(next)).toEqual(next);
  });
  it("keeps automatic names for formulas and supports entering and clearing explicit captions", () => {
    const sheet = createEmptyVisualTable();
    const id = sheet.columns[1].id;
    sheet.columns[1].type = "number";
    sheet.columns[2].type = "number";
    sheet.columns[2].formula = '"Столбец 2" * 2';
    const captions = (table: typeof sheet) => table.columns.map(c => visualTableCaption(table, c));
    const named = renameVisualTableColumn(sheet, id, "Цена");
    expect(captions(named)).toEqual(["", "Цена", ""]);
    expect(named.columns[2].formula).toBe('"Цена" * 2');
    const cleared = renameVisualTableColumn(named, id, "");
    expect(captions(cleared)).toEqual(["", "", ""]);
    expect(cleared.columns[2].formula).toBe('"Столбец 2" * 2');
    expect(captions(renameVisualTableColumn(sheet, id, "Столбец 2"))[1]).toBe("Столбец 2");
    expect(captions({ ...sheet, headerRow: true })).toEqual(sheet.columns.map(c => c.name));
    const sql = createResultVisualTable({ ...result, columns: [{ id: "amount", name: "Столбец 1", type: "Int64" }] });
    expect(captions({ ...sql, headerRow: false })).toEqual(["Столбец 1"]);
  });
  it("resets explicit names to unique positional hints and keeps references bound to the same columns", () => {
    const sheet = createEmptyVisualTable();
    sheet.headerRow = true;
    sheet.columns = [
      { id: "a", type: "number", name: "Столбец 2" },
      { id: "b", type: "number", name: "Столбец 1" },
      { id: "c", type: "number", name: "Итог", formula: '"Столбец 2" - "Столбец 1"' },
    ];
    expect(visualTableColumnPlaceholder(sheet, sheet.columns[0])).toBe("Столбец 3");
    const one = renameVisualTableColumn(sheet, "a", "  ");
    expect(one.columns[0]).toMatchObject({ name: "Столбец 3", autoName: true });
    expect(one.columns[2].formula).toBe('"Столбец 3" - "Столбец 1"');
    const both = resetVisualTableColumnNames(sheet, new Set(["a", "b"]));
    expect(both.map(column => column.name)).toEqual(["Столбец 1", "Столбец 2", "Итог"]);
    expect(both[2].formula).toBe('"Столбец 1" - "Столбец 2"');
    expect(sheet.columns[0].name).toBe("Столбец 2");
    const explicit = renameVisualTableColumn({ ...sheet, columns: both }, "a", "Столбец 1");
    expect(renameVisualTableColumn(explicit, "a", "").columns).toEqual(both);
  });
  it("anchors SQL columns and edits to the immutable snapshot", () => {
    const table = createResultVisualTable(result);
    expect(table.sourceResultSetId).toBe(result.id);
    expect(table.columns.map(c => c.type)).toEqual(["number", "number"]);
    expect(table.rows).toBeUndefined();
    expect(table.columns.map((c) => c.sourceColumnId)).toEqual([
      "quantity",
      "price",
    ]);
    expect(() =>
      setVisualTableCell(
        table,
        "different-snapshot:0",
        table.columns[0].id,
        10,
      ),
    ).toThrow();
    const edited = setVisualTableCell(
      table,
      `${result.id}:0`,
      table.columns[0].id,
      10,
    );
    expect(edited.edits).toEqual([
      { rowId: `${result.id}:0`, columnId: table.columns[0].id, value: 10 },
    ]);
    expect(table.edits).toEqual([]);
    const legacy = {
      ...table,
      edits: [
        { rowId: `${result.id}:0`, columnId: table.columns[0].id, value: 10 },
      ],
    };
    expect(visualTableSpecSchema.parse(legacy).edits).toEqual(legacy.edits);
  });
  it("renames references without rewriting string literals or longer names", () => {
    const table = createEmptyVisualTable();
    table.columns = [
      { id: "a", name: "Цена", type: "number" },
      { id: "b", name: "ЦенаНовая", type: "number" },
      {
        id: "c",
        name: "Расчёт",
        type: "text",
        formula: `concat('Цена', [Цена], Цена, "Цена", ЦенаНовая, [ЦенаНовая])`,
      },
    ];
    table.rows = [];
    const next = renameVisualTableColumn(table, "a", 'Цена "нетто"');
    expect(next.columns[2].formula).toBe(
      `concat('Цена', "Цена ""нетто""", "Цена ""нетто""", "Цена ""нетто""", ЦенаНовая, [ЦенаНовая])`,
    );
    expect(table.columns[0].name).toBe("Цена");
  });
  it("rejects inconsistent identities, over-limit inputs and unsafe number values", () => {
    const table = createEmptyVisualTable();
    const bad = structuredClone(table);
    bad.columns[1].name = bad.columns[0].name;
    expect(visualTableSpecSchema.safeParse(bad).success).toBe(false);
    expect(
      visualTableSpecSchema.safeParse({
        ...table,
        rows: Array.from({ length: 1001 }, (_, i) => ({
          id: String(i),
          values: {},
        })),
      }).success,
    ).toBe(false);
    expect(() =>
      setVisualTableCell(
        table,
        table.rows![0].id,
        table.columns[0].id,
        Number.NaN,
      ),
    ).toThrow();
    expect(() =>
      setVisualTableCell(
        table,
        table.rows![0].id,
        table.columns[1].id,
        9007199254740992,
      ),
    ).toThrow();
    expect(
      visualTableSpecSchema.safeParse({
        ...createResultVisualTable(result),
        rows: [],
      }).success,
    ).toBe(true);
  });
  it("keeps manual rows distinct from snapshot row identities", () => {
    const table = {
      ...createResultVisualTable(result),
      rows: [{ id: "manual", values: { quantity: "7" } }],
    };
    const edited = setVisualTableCell(table, "manual", "quantity", "9");
    expect(edited.edits).toEqual([
      { rowId: "manual", columnId: "quantity", value: "9" },
    ]);
    expect(() =>
      setVisualTableCell(table, "missing", "quantity", "9"),
    ).toThrow();
    for (const rowId of [`${result.id}:0`, `${result.id}:99999`]) {
      expect(
        visualTableSpecSchema.safeParse({
          ...table,
          rows: [{ id: rowId, values: {} }],
        }).success,
      ).toBe(false);
    }
  });
  it("compares snapshot IDs literally, even before validating an imported table", () => {
    const table = createResultVisualTable(result);
    for (const id of ["report.1", "data[", "v2+"]) {
      table.sourceResultSetId = id;
      expect(isVisualTableSourceCell(table, id + ":0", "quantity")).toBe(true);
      expect(canEditVisualTableCell(table, id + ":01", "quantity")).toBe(false);
      expect(isVisualTableSourceCell(table, "reportA1:0", "quantity")).toBe(false);
    }
  });
  it("allows local overrides for valid cells and retains snapshot provenance", () => {
    const table = createResultVisualTable(result);
    table.rows = [{ id: "manual", values: {} }];
    table.columns.push({
      id: "calculated",
      name: "Расчёт",
      type: "number",
      formula: "Количество * Цена",
    });
    for (const [rowId, columnId, source, editable] of [
      [`${result.id}:0`, "quantity", true, true],
      [`${result.id}:0`, "calculated", false, true],
      ["manual", "quantity", false, true],
      ["manual", "calculated", false, true],
      ["missing", "quantity", false, false],
      ["manual", "missing", false, false],
      [`${result.id}:01`, "calculated", false, false],
    ] as const) {
      expect(isVisualTableSourceCell(table, rowId, columnId)).toBe(source);
      expect(canEditVisualTableCell(table, rowId, columnId)).toBe(editable);
    }
  });
});

import { evaluateVisualTable } from "../src/server/visual-table";
function manual() {
  const table = createEmptyVisualTable();
  table.columns = [
    { id: "qty", name: "Количество", type: "number", summary: "sum" },
    { id: "price", name: "Цена", type: "number", summary: "avg" },
    {
      id: "amount",
      name: "Сумма",
      type: "number",
      formula: "Количество * Цена",
      summary: "sum",
    },
    {
      id: "discount",
      name: "Скидка",
      type: "number",
      formula: "[Сумма] * 0.1",
    },
  ];
  table.rows = [
    { id: "one", values: { qty: "12", price: "250" } },
    { id: "two", values: { qty: "8", price: "600" } },
    { id: "three", values: { qty: null, price: "30" } },
  ];
  return table;
}
describe("DuckDB visual transformations", () => {
  it("calculates dependencies after local overrides and retains nulls", async () => {
    let table = setVisualTableCell(manual(), "one", "qty", "20");
    let output = await evaluateVisualTable({ table });
    expect(String(output.rows[0].values.amount)).toBe("5000");
    expect(String(output.summaries.amount)).toBe("9800");
    expect(output.rows[2].values.amount).toBeNull();
    table = setVisualTableCell(table, "one", "amount", "100");
    output = await evaluateVisualTable({ table });
    expect(String(output.rows[0].values.discount)).toBe("10.0");
    expect(String(output.summaries.amount)).toBe("4900");
  });
  it.each(["DateTime64(9)", "String"])(
    "sorts %s dates by the edited instant across page boundaries",
    async (type) => {
      const source = {
        result: {
          ...result,
          columns: [{ id: "when", name: "Когда", type }],
          rowCount: 5,
        },
        rows: [
          ["not a date"],
          [null],
          ["2025-12-31T23:59:59Z"],
          ["2026-01-01T00:00:00.000000002Z"],
          ["02.01.2026"],
        ],
      };
      const table = setVisualTableCell(
        createResultVisualTable(source.result),
        `${result.id}:2`,
        "when",
        "2026-01-01T03:00:00.000000001+03:00",
      );
      table.sort = {
        columnId: "when",
        direction: "asc",
        ...(type === "String" && { semanticType: "date" as const }),
      };
      const page = await evaluateVisualTable({
        table,
        source,
        offset: 1,
        limit: 4,
      });
      expect(page.rows.map((row) => row.id)).toEqual(
        [3, 4, 0, 1].map((i) => `${result.id}:${i}`),
      );
    },
  );
  it.each(["DateTime64(9)", "String"])(
    "applies secondary %s and tertiary numeric ordering before paging",
    async (type) => {
      const source = {
        result: {
          ...result,
          columns: [
            { id: "region", name: "Регион", type: "String" },
            { id: "when", name: "Когда", type },
            { id: "qty", name: "Число", type: "Int64" },
          ],
          rowCount: 8,
        },
        rows: [
          ["Б", "01.01.2026", "10"],
          ["А", "31.01.2026", "20"],
          ["А", "01.02.2026", "9"],
          ["А", null, "100"],
          ["А", "2026-02-01", "10"],
          ["А", "2026-02-01", "10"],
          ["А", "нет даты", "11"],
          ["А", null, "101"],
        ],
      };
      const table = createResultVisualTable(source.result);
      table.sort = {
        columnId: "region", direction: "asc",
        thenBy: [
          { columnId: "when", direction: "desc", ...(type === "String" && { semanticType: "date" as const }) },
          { columnId: "qty", direction: "desc" },
        ],
      };
      const page = await evaluateVisualTable({ table, source, offset: 1, limit: 6 });
      expect(page.rows.map((row) => row.id)).toEqual(
        [5, 2, 1, 6, 7, 3].map((i) => `${result.id}:${i}`),
      );
    },
  );
  it("computes displayed bar ranges over all filtered rows after edits", async () => {
    const table = setVisualTableCell(manual(), "one", "qty", "20");
    table.rows!.push({ id: "excluded", values: { qty: "100", price: "1" } });
    table.filters = [{ columnId: "qty", op: "lt", value: "50" }];
    const page = await evaluateVisualTable({
      table,
      offset: 1,
      limit: 1,
      rangeColumns: ["qty", "amount"],
    });
    expect(page.rows).toHaveLength(1);
    expect(page.ranges).toEqual({
      qty: { min: "8", max: "20" },
      amount: { min: "4800", max: "5000" },
    });
  });
  it("keeps decimal and large integer source values exact in calculations and totals", async () => {
    const table = createResultVisualTable(result);
    table.columns.push({
      id: "amount",
      name: "Итого",
      type: "number",
      formula: "Количество + Цена",
      summary: "sum",
    });
    const output = await evaluateVisualTable({
      table,
      source: {
        result,
        rows: [
          ["9007199254740993", "0.01"],
          ["2", "0.02"],
        ],
      },
    });
    expect(output.rows[0].values.quantity).toBe("9007199254740993");
    expect(output.rows[0].values.amount).toBe("9007199254740993.01");
    expect(output.summaries.amount).toBe("9007199254740995.03");
  });
  it("computes totals over all filtered rows before pagination and keeps row IDs stable", async () => {
    const table = manual();
    table.filters = [{ columnId: "price", op: "gte", value: "200" }];
    table.sort = { columnId: "amount", direction: "desc" };
    const output = await evaluateVisualTable({ table, offset: 1, limit: 1 });
    expect(output.totalRowCount).toBe(2);
    expect(output.rows.map((r) => r.id)).toEqual(["one"]);
    expect(String(output.summaries.amount)).toBe("7800");
  });
  it("keeps equal sorted values in snapshot order across page boundaries", async () => {
    const snapshot = { ...result, rowCount: 14 };
    const table = createResultVisualTable(snapshot);
    table.sort = { columnId: table.columns[0].id, direction: "asc" };
    const output = await evaluateVisualTable({
      table,
      source: {
        result: snapshot,
        rows: Array.from({ length: 14 }, (_, i) => [1, i]),
      },
      offset: 9,
      limit: 3,
    });
    expect(output.rows.map((row) => row.id)).toEqual(
      [9, 10, 11].map((i) => `${snapshot.id}:${i}`),
    );
  });
  it("evaluates window aggregates and parameterizes quoted scalar strings", async () => {
    const table = manual();
    table.columns.push({
      id: "all",
      name: "Все",
      type: "number",
      formula: "SUM([Сумма])",
    });
    table.columns.push({
      id: "label",
      name: "Текст",
      type: "text",
      formula: "concat('D''Angelo', ' ; DROP TABLE source;')",
    });
    const output = await evaluateVisualTable({ table });
    expect(String(output.rows[0].values.all)).toBe("7800");
    expect(output.rows[0].values.label).toBe("D'Angelo ; DROP TABLE source;");
    expect(output.sql).not.toContain("DROP TABLE");
    expect(output.parameters).toContain(" ; DROP TABLE source;");
  });
  it("rejects stale or incomplete snapshots, bad pages and unsafe input numbers", async () => {
    const table = createResultVisualTable(result);
    await expect(
      evaluateVisualTable({
        table,
        source: {
          result: { ...result, id: "a48b7423-b326-4792-80fd-d766ec983812" },
          rows: [
            [1, 2],
            [3, 4],
          ],
        },
      }),
    ).rejects.toThrow(/сним/);
    await expect(
      evaluateVisualTable({ table, source: { result, rows: [[1, 2]] } }),
    ).rejects.toThrow(/непол/);
    await expect(
      evaluateVisualTable({
        table,
        source: {
          result: { ...result, columns: [...result.columns].reverse() },
          rows: [
            [1, 2],
            [3, 4],
          ],
        },
      }),
    ).rejects.toThrow(/схем/);
    await expect(
      evaluateVisualTable({ table: manual(), limit: 2001 }),
    ).rejects.toThrow();
    await expect(
      evaluateVisualTable({
        table,
        source: {
          result,
          rows: [
            [9007199254740992, 2],
            [3, 4],
          ],
        },
      }),
    ).rejects.toMatchObject({
      code: VISUAL_TABLE_VALUE_UNSUPPORTED,
      message: expect.stringMatching(/точност/),
    });
  });
  it.each([
    "read_csv('/etc/passwd')",
    "1; SELECT 2",
    "(SELECT 1)",
    "Количество + unknown",
    "SUM(SUM(Количество))",
  ])("rejects unsafe or invalid expression %s", async (formula) => {
    const table = manual();
    table.columns[2].formula = formula;
    await expect(evaluateVisualTable({ table })).rejects.toThrow();
  });
  it("rejects cycles and decimal values outside the supported precision instead of truncating", async () => {
    const table = manual();
    table.columns[2].formula = "[Скидка] * 10";
    await expect(evaluateVisualTable({ table })).rejects.toThrow(/Цикл/);
    table.columns[2].formula = "Количество * Цена";
    table.rows![0].values.price = "0.000000000000000000000000000000000000001";
    await expect(evaluateVisualTable({ table })).rejects.toThrow(/точност/);
  });
});

describe("visual table precision and isolation boundaries", () => {
  it("does not silently narrow precise decimals through approximate average or division", async () => {
    const table = manual();
    table.rows = [
      { id: "one", values: { qty: "0.1234567890123456789", price: "1" } },
    ];
    table.columns[0].summary = "avg";
    await expect(evaluateVisualTable({ table })).rejects.toThrow(/точност/);
    table.columns[0].summary = "none";
    table.columns[2].formula = "Количество / 3";
    await expect(evaluateVisualTable({ table })).rejects.toThrow(/точност/);
  });
  it("rejects source type reinterpretation and edits outside existing snapshot rows", async () => {
    const table = createResultVisualTable(result);
    table.columns[0].type = "text";
    await expect(
      evaluateVisualTable({
        table,
        source: {
          result,
          rows: [
            [1, 2],
            [3, 4],
          ],
        },
      }),
    ).rejects.toThrow(/тип/i);
    table.columns[0].type = "number";
    table.edits.push({
      rowId: `${result.id}:2`,
      columnId: table.columns[0].id,
      value: "3",
    });
    await expect(
      evaluateVisualTable({
        table,
        source: {
          result,
          rows: [
            [1, 2],
            [3, 4],
          ],
        },
      }),
    ).rejects.toThrow(/строк/);
  });
  it("retains numeric source order across the :9 to :10 row-ID boundary", async () => {
    const source = {
      result: { ...result, rowCount: 12 },
      rows: Array.from({ length: 12 }, (_, i) => [String(i), "1"]),
    };
    const table = createResultVisualTable(source.result);
    const output = await evaluateVisualTable({
      table,
      source,
      offset: 9,
      limit: 3,
    });
    expect(output.rows.map((row) => row.id)).toEqual([
      `${result.id}:9`,
      `${result.id}:10`,
      `${result.id}:11`,
    ]);
  });
  it("calculates, filters and sorts manual rows together with snapshot rows", async () => {
    let table = createResultVisualTable(result);
    table.rows = [{ id: "manual", values: { quantity: "5", price: "10" } }];
    table.columns.push({
      id: "amount",
      name: "Сумма",
      type: "number",
      formula: "Количество * Цена",
      summary: "sum",
    });
    table.edits = [
      { rowId: `${result.id}:0`, columnId: "quantity", value: "4" },
    ];
    table = setVisualTableCell(table, "manual", "quantity", "6");
    table = setVisualTableCell(table, `${result.id}:1`, "amount", "25");
    const source = {
      result,
      rows: [
        [1, 10],
        [2, 10],
      ],
    };
    const all = await evaluateVisualTable({ table, source });
    expect(all.rows.map((row) => row.id)).toEqual([
      `${result.id}:0`,
      `${result.id}:1`,
      "manual",
    ]);
    expect(all.rows.map((row) => Number(row.values.amount))).toEqual([
      40, 25, 60,
    ]);
    expect(Number(all.summaries.amount)).toBe(125);
    expect(all.sourceRowCount).toBe(3);
    const filtered = await evaluateVisualTable({
      table: {
        ...table,
        filters: [{ columnId: "amount", op: "gt", value: "30" }],
        sort: { columnId: "amount", direction: "desc" },
      },
      source,
      offset: 1,
      limit: 1,
    });
    expect(filtered.rows.map((row) => row.id)).toEqual([`${result.id}:0`]);
    expect(filtered.totalRowCount).toBe(2);
    expect(Number(filtered.summaries.amount)).toBe(100);
  });
  it("preserves NULL in migrated snapshot inequality filters", async () => {
    const table = createResultVisualTable(result);
    const source = {
      result,
      rows: [
        [null, "1"],
        [3, "2"],
      ],
    };
    table.filters = [
      { columnId: "quantity", op: "neq", value: "3", includeNull: true },
    ];
    expect(
      (await evaluateVisualTable({ table, source })).rows.map((row) => row.id),
    ).toEqual([`${result.id}:0`]);
    delete table.filters[0].includeNull;
    expect((await evaluateVisualTable({ table, source })).rows).toHaveLength(0);
  });
  it("pages through manual rows beyond a full 50000-row snapshot", async () => {
    const source = {
      result: { ...result, rowCount: 50000 },
      rows: Array.from({ length: 50000 }, (_, i) => [String(i), "1"]),
    };
    const table = createResultVisualTable(source.result);
    table.rows = Array.from({ length: 1000 }, (_, i) => ({
      id: `manual-${i}`,
      values: { quantity: String(i), price: "2" },
    }));
    const output = await evaluateVisualTable({
      table,
      source,
      offset: 50500,
      limit: 500,
    });
    expect(output.totalRowCount).toBe(51000);
    expect(output.rows).toHaveLength(500);
    expect(output.rows[0].id).toBe("manual-500");
    expect(output.rows.at(-1)?.id).toBe("manual-999");
    await expect(
      evaluateVisualTable({ table, source, offset: 51001 }),
    ).rejects.toThrow(/диапазон/);
  });
  it("evaluates added rows when the SQL snapshot is empty", async () => {
    const source = { result: { ...result, rowCount: 0 }, rows: [] };
    const table = createResultVisualTable(source.result);
    table.rows = [{ id: "manual", values: { quantity: "7", price: "2.5" } }];
    table.columns.push({
      id: "amount",
      name: "Сумма",
      type: "number",
      formula: "Количество * Цена",
    });
    const output = await evaluateVisualTable({ table, source });
    expect(output.rows).toHaveLength(1);
    expect(output.rows[0].id).toBe("manual");
    expect(Number(output.rows[0].values.amount)).toBe(17.5);
  });
  it("handles quotes in names and keeps concurrent evaluations isolated", async () => {
    const left = manual();
    left.columns[0].name = 'Кол"ичество';
    left.columns[2].formula = '[Кол"ичество] * Цена';
    const right = setVisualTableCell(manual(), "one", "qty", "1");
    const [a, b] = await Promise.all([
      evaluateVisualTable({ table: left }),
      evaluateVisualTable({ table: right }),
    ]);
    expect(String(a.rows[0].values.amount)).toBe("3000");
    expect(String(b.rows[0].values.amount)).toBe("250");
  });
});

describe("visual table nullable and named expressions", () => {
  it("does not rename unquoted NULL/TRUE literals when a column has that name", () => {
    const table = manual();
    table.columns[0].name = "NULL";
    table.columns[2].formula = "coalesce([NULL], NULL)";
    expect(
      renameVisualTableColumn(table, "qty", "Количество").columns[2].formula,
    ).toBe('coalesce("Количество", NULL)');
  });
  it("supports boolean source columns, text NULL formulas and fractional computed overrides", async () => {
    const table = manual();
    table.columns.push({
      id: "label",
      name: "Заметка",
      type: "text",
      formula: "NULL",
    });
    table.columns.push({
      id: "flag",
      name: "Активен",
      type: "boolean",
      formula: "Количество > 10",
    });
    const edited = setVisualTableCell(
      table,
      "one",
      "amount",
      "0.1234567890123456789",
    );
    const output = await evaluateVisualTable({ table: edited });
    expect(output.rows[0].values.label).toBeNull();
    expect(output.rows[0].values.flag).toBe(true);
    expect(output.rows[0].values.discount).toBe("0.01234567890123456789");
    const boolResult = {
      ...result,
      rowCount: 2,
      columns: [{ id: "active", name: "Активен", type: "Bool" }],
    };
    const boolTable = createResultVisualTable(boolResult);
    const boolOutput = await evaluateVisualTable({
      table: boolTable,
      source: { result: boolResult, rows: [[true], [false]] },
    });
    expect(boolOutput.rows.map((row) => row.values.active)).toEqual([
      true,
      false,
    ]);
  });
});

describe("visual table bounded output", () => {
  it("treats missing prototype-shaped column IDs as NULL and rejects oversized computed cells", async () => {
    const table = createEmptyVisualTable();
    table.columns = [{ id: "toString", name: "Текст", type: "text" }];
    table.rows = [{ id: "one", values: {} }];
    expect(
      (await evaluateVisualTable({ table })).rows[0].values.toString,
    ).toBeNull();
    table.rows[0].values.toString = "a".repeat(5001);
    table.columns.push({
      id: "large",
      name: "Большой",
      type: "text",
      formula: "concat([Текст], [Текст])",
    });
    await expect(evaluateVisualTable({ table })).rejects.toThrow(/10 000/);
  });
});

it("rejects an override that DuckDB CASE would narrow to fit a calculated decimal", async () => {
  const table = manual();
  table.rows = [
    {
      id: "one",
      values: { qty: "99999999999999999999999999999999999999", price: "1" },
    },
  ];
  table.columns = table.columns.filter((c) => c.id !== "discount");
  table.columns[1].summary = "none";
  const edited = setVisualTableCell(table, "one", "amount", "0.00001");
  await expect(evaluateVisualTable({ table: edited })).rejects.toThrow(
    /точност/,
  );
});

it("supports explicit decimal ROUND precision and rejects fractional precision", async () => {
  const table = manual();
  table.rows = [{ id: "one", values: { qty: "1.2345", price: "1" } }];
  table.columns[2].formula = "round(Количество, 2)";
  expect((await evaluateVisualTable({ table })).rows[0].values.amount).toBe(
    "1.23",
  );
  table.columns[2].formula = "round(Количество, 2.5)";
  await expect(evaluateVisualTable({ table })).rejects.toThrow(/цел/);
});

describe("lossless decimal common types", () => {
  const huge = "99999999999999999999999999999999999999";
  it.each([
    `if(true, 0.00001, ${huge})`,
    `coalesce(0.00001, ${huge})`,
    `least(0.00001, ${huge})`,
    `greatest(0.00001, ${huge})`,
    `nullif(0.00001, ${huge})`,
  ])("rejects common-type coercion that narrows %s", async (formula) => {
    const table = manual();
    table.columns = table.columns.slice(0, 3);
    table.columns[2].summary = "none";
    table.rows = [{ id: "one", values: { qty: "1", price: "1" } }];
    table.columns[2].formula = formula;
    await expect(evaluateVisualTable({ table })).rejects.toThrow(/точност/);
  });
  it("keeps ordinary nullable and mixed-scale expressions exact", async () => {
    const table = manual();
    table.columns[2].formula =
      "if(Количество > 10, coalesce(NULL, 0.00001), greatest(0.01, 0.001))";
    const output = await evaluateVisualTable({ table });
    expect(output.rows[0].values.amount).toBe("0.00001");
    expect(output.rows[1].values.amount).toBe("0.01000");
  });
  it("rejects numeric comparisons and filters that discard fractional precision", async () => {
    const table = manual();
    table.rows = [
      { id: "one", values: { qty: "0", price: "1" } },
      { id: "two", values: { qty: huge, price: "1" } },
    ];
    table.columns = table.columns.slice(0, 2);
    table.columns[1].summary = "none";
    table.columns.push({
      id: "compare",
      name: "Равно",
      type: "boolean",
      formula: "Количество = 0.00001",
    });
    await expect(evaluateVisualTable({ table })).rejects.toThrow(/точност/);
    table.columns.pop();
    table.filters = [{ columnId: "qty", op: "eq", value: "0.00001" }];
    await expect(evaluateVisualTable({ table })).rejects.toThrow(/точност/);
  });
});

it.each([
  "0.1234567890123456789 + (0 / 2)",
  "0.1234567890123456789 * sqrt(1)",
  "(0 / 2) - 0.1234567890123456789",
])("rejects transitive floating point promotion of %s", async (formula) => {
  const table = manual();
  table.columns[2].formula = formula;
  await expect(evaluateVisualTable({ table })).rejects.toThrow(/точност/);
});

it.each([
  ["0.00000001 / 2", 0.000000005],
  ["if(true, 0.00000001, 1 / 2)", 0.00000001],
])(
  "accepts equivalent small decimal/float representations for %s",
  async (formula, expected) => {
    const table = manual();
    table.columns = table.columns.slice(0, 3);
    table.columns[2].formula = String(formula);
    table.columns[2].summary = "none";
    expect((await evaluateVisualTable({ table })).rows[0].values.amount).toBe(
      expected,
    );
  },
);

it.each([
  "coalesce(NULL, NULL)",
  "if(true, NULL, NULL)",
  "greatest(NULL, NULL)",
  "nullif(NULL, NULL)",
  "coalesce(coalesce(NULL, NULL), NULL)",
])("allows all-NULL common types for %s", async (formula) => {
  const table = createEmptyVisualTable();
  table.columns = [{ id: "nil", name: "Пусто", type: "text", formula }];
  table.rows = [{ id: "one", values: {} }];
  expect((await evaluateVisualTable({ table })).rows[0].values.nil).toBeNull();
});

it("rejects guard expansion before building or running oversized SQL", async () => {
  const table = createEmptyVisualTable();
  const formula = "coalesce(".repeat(50) + "1" + ", 1)".repeat(50);
  table.columns = Array.from({ length: 50 }, (_, index) => ({
    id: `c${index}`,
    name: `Число${index}`,
    type: "number" as const,
    formula,
  }));
  table.rows = [{ id: "one", values: {} }];
  await expect(evaluateVisualTable({ table })).rejects.toThrow(
    /сложн|размер.*SQL/i,
  );
}, 10000);

it("keeps a NULL-only formula column usable by downstream COALESCE", async () => {
  const table = createEmptyVisualTable();
  table.columns = [
    { id: "nil", name: "Пусто", type: "text", formula: "NULL" },
    {
      id: "next",
      name: "Далее",
      type: "text",
      formula: "coalesce([Пусто], NULL)",
    },
  ];
  table.rows = [{ id: "one", values: {} }];
  expect((await evaluateVisualTable({ table })).rows[0].values.next).toBeNull();
});

it("allows a small decimal override on a floating-point formula", async () => {
  const table = manual();
  table.columns = table.columns.slice(0, 3);
  table.columns[2].formula = "Количество / 2";
  table.columns[2].summary = "none";
  const edited = setVisualTableCell(table, "one", "amount", "0.00000001");
  expect(
    (await evaluateVisualTable({ table: edited })).rows[0].values.amount,
  ).toBe(0.00000001);
});
