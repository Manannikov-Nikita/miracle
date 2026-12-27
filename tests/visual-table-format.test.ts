import { describe, expect, it } from "vitest";
import {
  createEmptyVisualTable,
  createResultVisualTable,
  visualTableCalculationKey,
  visualTableSpecSchema,
} from "../src/shared/visual-table";
import {
  commonRangeStyle,
  createTableFormatLookup,
  hasTableFormatting,
  patchTableFormatting,
  tableFormatLimit,
  type TableCellRange,
} from "../src/shared/visual-table-format";

describe("visual table formatting", () => {
  const sheet = createEmptyVisualTable();
  const column = { kind: "column", columnId: sheet.columns[0].id } as const;
  const row = { kind: "row", rowId: sheet.rows![0].id } as const;
  const cell = { kind: "cell", columnId: column.columnId, rowId: row.rowId } as const;
  const headerCell = { kind: "headerCell", columnId: column.columnId } as const;
  const range: TableCellRange = {
    kind: "range",
    rowIds: [sheet.rows![1].id, row.rowId],
    columnIds: [sheet.columns[2].id, column.columnId],
  };

  it("bounds range expansion before writing and still allows sparse resets across a large selection", () => {
    const large: TableCellRange = {
      kind: "range",
      rowIds: [row.rowId, ...Array.from({ length: tableFormatLimit / 100 }, (_, i) => `row-${i}`)],
      columnIds: [column.columnId, ...Array.from({ length: 99 }, (_, i) => `column-${i}`)],
    };
    const grid = patchTableFormatting(sheet, cell, { bold: true, italic: true });
    expect(() => patchTableFormatting(grid, large, { bold: false })).toThrow(/Слишком много правил/);
    expect(grid.formatting).toHaveLength(1);
    const reset = patchTableFormatting(grid, large, { bold: undefined });
    expect(reset.formatting).toEqual([{ target: cell, style: { italic: true } }]);
    expect(patchTableFormatting(reset, large, null)).toEqual(sheet);
  });

  it("writes one override per selected cell, skipping hidden columns and other rows", () => {
    const hidden = { ...cell, columnId: sheet.columns[1].id };
    const outside = { ...cell, rowId: sheet.rows![2].id };
    let grid = patchTableFormatting(sheet, hidden, { bold: false });
    grid = patchTableFormatting(grid, outside, { italic: true });
    grid = patchTableFormatting(grid, headerCell, { underline: true });
    expect(hasTableFormatting(grid.formatting, range)).toBe(false);
    grid = patchTableFormatting(grid, cell, { italic: true, background: "#112233" });
    expect(hasTableFormatting(grid.formatting, range)).toBe(true);
    grid = patchTableFormatting(grid, range, { bold: true });
    grid = patchTableFormatting(grid, range, { textAlign: "right", background: undefined });
    const saved = visualTableSpecSchema.parse(JSON.parse(JSON.stringify(grid)));
    const lookup = createTableFormatLookup(saved.formatting);
    expect(saved.formatting).toHaveLength(7);
    for (const rowId of range.rowIds) {
      for (const columnId of range.columnIds) {
        expect(lookup({ kind: "cell", rowId, columnId })).toEqual({
          bold: true, textAlign: "right",
          ...(rowId === cell.rowId && columnId === cell.columnId && { italic: true }),
        });
      }
    }
    expect(lookup(hidden)).toEqual({ bold: false });
    expect(lookup(outside)).toEqual({ italic: true });
    expect(lookup(headerCell)).toEqual({ underline: true });
    expect(visualTableCalculationKey(saved)).toBe(visualTableCalculationKey(sheet));
    const reset = patchTableFormatting(saved, range, null);
    expect(reset.formatting).toHaveLength(3);
    expect(hasTableFormatting(reset.formatting, range)).toBe(false);
    expect(lookup(cell).bold).toBe(true);
  });

  it("uses only common effective properties and keeps inherited values live", () => {
    let grid = patchTableFormatting(sheet, row, { bold: true, fontSize: 18 });
    grid = patchTableFormatting(grid, { kind: "row", rowId: range.rowIds[0] }, { fontSize: 18 });
    const lookup = createTableFormatLookup(grid.formatting);
    const common = commonRangeStyle(range, lookup);
    expect(common).toEqual({ fontSize: 18 });
    expect(lookup(cell)).toEqual({ bold: true, fontSize: 18 });
    expect(hasTableFormatting(grid.formatting, range)).toBe(false);
    grid = patchTableFormatting(grid, range, { bold: !common.bold });
    expect(commonRangeStyle(range, createTableFormatLookup(grid.formatting)))
      .toEqual({ bold: true, fontSize: 18 });
    grid = patchTableFormatting(grid, row, { fontSize: 24 });
    expect(createTableFormatLookup(grid.formatting)(cell)).toEqual({ bold: true, fontSize: 24 });
    grid = patchTableFormatting(grid, range, { bold: false });
    expect(commonRangeStyle(range, createTableFormatLookup(grid.formatting))).toEqual({ bold: false });
    grid = patchTableFormatting(grid, range, null);
    expect(createTableFormatLookup(grid.formatting)(cell)).toEqual({ bold: true, fontSize: 24 });
  });

  it("resolves each property by write order and keeps cell overrides across JSON", () => {
    let grid = patchTableFormatting(sheet, cell, { bold: false, italic: true });
    grid = patchTableFormatting(grid, row, { bold: true, fontSize: 24 });
    grid = patchTableFormatting(grid, column, { fontSize: 12, underline: true });
    grid = patchTableFormatting(grid, row, { textAlign: "right", underline: false });
    const saved = visualTableSpecSchema.parse(JSON.parse(JSON.stringify(grid)));
    const lookup = createTableFormatLookup(saved.formatting);
    expect(lookup(cell)).toEqual({
      bold: false, italic: true, fontSize: 12, underline: false, textAlign: "right",
    });
    expect(lookup(row)).toEqual({
      bold: true, fontSize: 24, textAlign: "right", underline: false,
    });
    expect(lookup(column)).toEqual({ fontSize: 12, underline: true });
    expect(visualTableCalculationKey(saved)).toBe(visualTableCalculationKey(sheet));
    expect(sheet.formatting).toBeUndefined();
  });

  it("styles the header and resets a single property or the entire local style", () => {
    let grid = patchTableFormatting(sheet, column, { background: "#ffffff" });
    grid = patchTableFormatting(grid, { kind: "header" }, { background: "#abcdef" });
    grid = patchTableFormatting(grid, headerCell, { background: "#aa0000", bold: true });
    grid = patchTableFormatting(grid, headerCell, { background: undefined });
    expect(createTableFormatLookup(grid.formatting)(headerCell)).toEqual({
      background: "#abcdef", bold: true,
    });
    grid = patchTableFormatting(grid, headerCell, null);
    expect(hasTableFormatting(grid.formatting, headerCell)).toBe(false);
    expect(createTableFormatLookup(grid.formatting)(headerCell)).toEqual({ background: "#abcdef" });
    expect(createTableFormatLookup(grid.formatting)(cell)).toEqual({ background: "#ffffff" });
  });

  it("keeps stable IDs across reordering and prunes deleted rows and columns", () => {
    let grid = patchTableFormatting(sheet, cell, { textColor: "#012345" });
    grid = patchTableFormatting(grid, column, { fontSize: 18 });
    grid = visualTableSpecSchema.parse({ ...grid, rows: [...grid.rows!].reverse() });
    expect(createTableFormatLookup(grid.formatting)(cell).textColor).toBe("#012345");
    grid = visualTableSpecSchema.parse({ ...grid, rows: grid.rows!.slice(0, -1) });
    expect(hasTableFormatting(grid.formatting, cell)).toBe(false);
    expect(hasTableFormatting(grid.formatting, column)).toBe(true);
    grid = visualTableSpecSchema.parse({ ...grid, columns: grid.columns.slice(1) });
    expect(grid.formatting).toBeUndefined();
  });

  it("never applies a style by position to a different SQL snapshot", () => {
    const source = createResultVisualTable({
      id: crypto.randomUUID(),
      columns: [{ id: "n", name: "N", type: "Int32" }],
    });
    const target = { kind: "row", rowId: source.sourceResultSetId + ":0" } as const;
    const grid = visualTableSpecSchema.parse(patchTableFormatting(source, target, { bold: true }));
    expect(hasTableFormatting(grid.formatting, target)).toBe(true);
    const next = visualTableSpecSchema.parse({ ...grid, sourceResultSetId: crypto.randomUUID() });
    expect(next.formatting).toBeUndefined();
  });

  it("compares inherited typography across a range and saves shared text styles", () => {
    const defaults = { fontFamily: "sans", fontSize: 12, textAlign: undefined, verticalAlign: "middle" } as const;
    let grid = patchTableFormatting(sheet, cell, { fontSize: 12, fontFamily: "sans", textAlign: "right" });
    expect(commonRangeStyle(range, createTableFormatLookup(grid.formatting), defaults)).toStrictEqual({
      fontFamily: "sans", fontSize: 12, verticalAlign: "middle",
    });
    const huge = { fontSize: 96, fontFamily: "mono", verticalAlign: "bottom" } as const;
    grid = patchTableFormatting(grid, range, huge);
    const saved = visualTableSpecSchema.parse(JSON.parse(JSON.stringify(grid)));
    expect(commonRangeStyle(range, createTableFormatLookup(saved.formatting), defaults)).toStrictEqual(huge);
    const reset = patchTableFormatting(saved, cell, null);
    expect(commonRangeStyle(range, createTableFormatLookup(reset.formatting), defaults)).toStrictEqual({ textAlign: undefined });
  });

  it("rejects malformed or out-of-range styles", () => {
    for (const style of [
      { background: "red" }, { fontSize: 145 }, { fontFamily: "unknown" }, { verticalAlign: "left" },
      { bold: 1 }, { fill: "#fff" }, {},
    ]) {
      expect(visualTableSpecSchema.safeParse({
        ...sheet, formatting: [{ target: row, style }],
      }).success).toBe(false);
    }
  });
});
