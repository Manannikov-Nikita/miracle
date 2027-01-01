import { describe, expect, it } from "vitest";
import { boardDocumentSchema } from "../src/server/validation";
import { createEmptyVisualTable, visualTableSpecSchema } from "../src/shared/visual-table";

const document = (table: unknown) => ({
  schemaVersion: 1,
  edges: [],
  nodes: [
    {
      id: "n",
      type: "artifact",
      position: { x: 0, y: 0 },
      data: { kind: "note", title: "Table contract", table },
    },
  ],
});
const valid = {
  version: 1,
  sourceSchema: '[["0","amount","Decimal(18,2)"]]',
  columns: {
    "0": {
      format: "currency",
      currency: "RUB",
      decimals: 2,
      display: "color-scale",
      colorScale: { min: "#BEEFFF", max: "#ea9292" },
      thresholds: [{ value: "9007199254740993", color: "green" }],
      mappings: [{ value: null, text: "Нет данных" }],
      summary: "sum",
    },
  },
  pivot: { row: "0", column: "1", value: "2", aggregate: "avg" },
  filters: [{ column: "0", op: "gte", value: "0.1" }],
  frozenColumns: 1,
  wrap: true,
};
describe("saved table settings contract", () => {
  it("keeps sort priority across board saves and rejects duplicate keys", () => {
    const first = { column: "0", direction: "desc" };
    const second = { column: "1", direction: "asc" };
    for (const sort of [first, { ...first, thenBy: [second] }]) {
      const saved = boardDocumentSchema.parse(document({ ...valid, sort }));
      expect(saved.nodes[0].data.table?.sort).toEqual(sort);
    }
    const sort = { ...first, thenBy: [second, first] };
    expect(boardDocumentSchema.safeParse(document({ ...valid, sort })).success).toBe(false);
  });

  it("checks all sort keys of editable tables against their columns", () => {
    const table = createEmptyVisualTable();
    const [a, b] = table.columns;
    const parse = (columnId: string) => visualTableSpecSchema.safeParse({
      ...table,
      sort: { columnId: a.id, direction: "asc", thenBy: [{ columnId, direction: "desc" }] },
    });
    expect(parse(b.id).success).toBe(true);
    expect(parse(a.id).success).toBe(false);
    expect(parse("gone").success).toBe(false);
  });

  it("retains built-in and local fonts on independent table surfaces", () => {
    const appearance = { headerFontFamily: "helveticaNeue", rowFontFamily: "local:Книга 2.0" };
    const styled = { ...valid, appearance };
    expect(boardDocumentSchema.parse(document(styled)).nodes[0].data.table).toEqual(styled);
  });

  it("round-trips optional header, row and grid styles independently", () => {
    const appearance = {
      headerBackground: "#1d3148",
      headerColor: "#FFFFFF",
      headerAlign: "center",
      headerFontFamily: "display",
      headerFontSize: 48,
      rowBackground: "#ffffff",
      rowColor: "#172134",
      rowAlign: "right",
      rowFontFamily: "mono",
      rowFontSize: 8,
      striped: true,
      alternateBackground: "#eaf3fa",
      verticalLines: false,
      horizontalLines: true,
    };
    const styled = { ...valid, appearance };
    expect(
      boardDocumentSchema.parse(document(styled)).nodes[0].data.table,
    ).toEqual(styled);
  });
  it.each([
    {
      kind: "melt",
      columns: ["1", "2"],
      keyName: "Month",
      valueName: "Amount",
    },
    { kind: "pivot", rows: ["0", "3"], column: "1", value: "2" },
    { kind: "pivot", rows: ["0"], column: "1", value: "2", includeValueName: true },
    { kind: "pivot", rows: [], column: "1", value: "2" },
  ])("retains reshape settings without aggregation %#", (reshape) => {
    const table = { ...valid, pivot: undefined, reshape };
    expect(
      boardDocumentSchema.parse(document(table)).nodes[0].data.table,
    ).toEqual(table);
  });
  it.each([
    { kind: "melt", columns: [] },
    { kind: "melt", columns: ["1", "1"] },
    { kind: "melt", columns: ["1"], keyName: " " },
    { kind: "melt", columns: ["1"], valueName: "x".repeat(201) },
    { kind: "melt", columns: ["1"], keyName: "Same", valueName: "Same" },
    { kind: "melt", columns: ["1"], keyName: "Значение" },
    { kind: "melt", columns: ["1"], aggregate: "sum" },
    { kind: "pivot", rows: ["0", "0"], column: "1", value: "2" },
    { kind: "pivot", rows: ["0"], column: "0", value: "2" },
    { kind: "pivot", rows: [], column: "1", value: "1" },
    { kind: "pivot", rows: [], column: "1", value: "2", aggregate: "sum" },
    {
      kind: "pivot",
      rows: Array.from({ length: 2001 }, (_, i) => String(i)),
      column: "x",
      value: "y",
    },
  ])("rejects invalid reshape settings %#", (reshape) => {
    expect(
      boardDocumentSchema.safeParse(
        document({ ...valid, pivot: undefined, reshape }),
      ).success,
    ).toBe(false);
  });
  it("rejects mixing aggregate pivot and reshape", () => {
    expect(
      boardDocumentSchema.safeParse(
        document({ ...valid, reshape: { kind: "melt", columns: ["1"] } }),
      ).success,
    ).toBe(false);
  });
  it("retains formatting, transformation and exact decimal strings", () => {
    expect(
      boardDocumentSchema.parse(document(valid)).nodes[0].data.table,
    ).toEqual(valid);
  });
  it("round-trips named colors for mappings and thresholds, and six-digit hex colors for thresholds", () => {
    const names = ["green", "yellow", "red", "blue", "purple"];
    const column = {
      thresholds: [...names, "#000000", "#aB2f91", "#FFFFFF"].map((color, i) => ({ value: String(i), color })),
      mappings: names.map((color, i) => ({ value: String(i), text: color, color })),
    };
    const table = { ...valid, columns: { "0": column } };
    expect(boardDocumentSchema.parse(document(table)).nodes[0].data.table).toEqual(table);
  });
  it("preserves all threshold operators without adding one to legacy rules", () => {
    const thresholds = [
      { value: "10", color: "red" },
      ...["gt", "lt", "eq", "gte", "lte", "neq"].map(op => ({ op, value: "1.250", color: "#12aBcF" })),
    ];
    const table = { ...valid, columns: { "0": { thresholds } } };
    const saved = boardDocumentSchema.parse(document(table)).nodes[0].data.table;
    expect(saved?.columns?.["0"]?.thresholds).toStrictEqual(thresholds);
  });
  it.each(["orange", "#abc", "#11223344", "12ABef", "#12GG56", "#123456 ", "var(--warning)", "url(x)"])(
    "rejects an invalid threshold color %j",
    color => {
      const table = { ...valid, columns: { "0": { thresholds: [{ value: "10", color }] } } };
      expect(boardDocumentSchema.safeParse(document(table)).success).toBe(false);
    },
  );
  it.each([
    { ...valid, version: 2 },
    { ...valid, appearance: { headerColor: "var(--text)" } },
    { ...valid, appearance: { rowAlign: "justify" } },
    { ...valid, appearance: { headerFontFamily: "unknown" } },
    { ...valid, appearance: { headerFontFamily: "local:Bad\u202eName" } },
    { ...valid, appearance: { rowFontFamily: "local:A, B" } },
    { ...valid, appearance: { rowFontSize: 7 } },
    { ...valid, appearance: { headerFontSize: 49 } },
    { ...valid, appearance: { striped: "false" } },
    { ...valid, frozenColumns: 30 },
    { ...valid, columns: { "0": { decimals: -1 } } },
    { ...valid, columns: { "0": { format: "execute" } } },
    { ...valid, columns: { "0": { width: 1000000 } } },
    { ...valid, columns: { "0": { colorScale: { min: "#111111" } } } },
    {
      ...valid,
      columns: { "0": { colorScale: { min: "url(x)", max: "#112233" } } },
    },
    {
      ...valid,
      columns: { "0": { thresholds: [{ value: "bad", color: "red" }] } },
    },
    { ...valid, columns: { "0": { thresholds: [{ value: "1", op: "contains", color: "red" }] } } },
    {
      ...valid,
      columns: {
        "0": { mappings: [{ value: null, text: "x", color: "url(x)" }] },
      },
    },
    { ...valid, columns: { "0": { mappings: [{ value: "1", text: "x", color: "#12aBcF" }] } } },
    {
      ...valid,
      filters: Array.from({ length: 21 }, () => ({
        column: "0",
        op: "eq",
        value: "1",
      })),
    },
  ])("rejects invalid or unbounded settings %#", (table) => {
    expect(boardDocumentSchema.safeParse(document(table)).success).toBe(false);
  });
});
