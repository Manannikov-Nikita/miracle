import { describe, expect, it } from "vitest";
import { tableEdgeResize } from "../src/client/board/table-edge-resize";
import { resolveChart } from "../src/shared/linked-charts";
import { createTableSpec } from "../src/shared/tableModel";
import type { BoardNode, ResultSet, TableSpec } from "../src/shared/types";
import { createEmptyVisualTable } from "../src/shared/visual-table";

const result: ResultSet = {
  id: "00000000-0000-4000-8000-000000000001",
  columns: ["a", "b", "c"].map(id => ({ id, name: id, type: "String" })),
  rowCount: 3,
  byteCount: 300,
  createdAt: "2026-12-30T12:00:00Z",
  source: { sql: "select a, b, c", connectionId: "connection" },
};
const node: BoardNode = {
  id: "sql", type: "artifact", position: { x: 0, y: 0 },
  data: {
    kind: "result", title: "", resultSetId: result.id, source: result.source,
    table: { ...createTableSpec(result.columns), columns: { b: { hidden: true, width: 120 } } },
  },
};
const displayed = [{ id: "c", width: 190 }, { id: "a", width: 210 }];

describe("table side resize", () => {
  it("uses the displayed order and preserves hidden SQL columns on a previously unsaved grid", () => {
    const edge = tableEdgeResize(node, 402, "left", displayed, result)!;
    expect(edge.minimumWidth).toBe(260);
    expect(edge.maximumWidth).toBe(2212);
    const resized = edge.apply(node.data, 472);
    expect(resized.visualTableEnabled).toBe(true);
    expect(resized.visualTable?.columns).toMatchObject([
      { id: "a", width: 210 }, { id: "b", width: 120 }, { id: "c", width: 260 },
    ]);
    expect(resized.table).toBe(node.data.table);
    expect(edge.apply(node.data, 402)).toBe(node.data);
  });

  it("keeps a snapshot on its own renderer and respects the snapshot width limit", () => {
    const edge = tableEdgeResize(node, 402, "right", displayed, result, false)!;
    expect(edge.maximumWidth).toBe(992);
    const resized = edge.apply(node.data, edge.maximumWidth);
    expect(resized.visualTable).toBeUndefined();
    expect(resized.table?.columns).toEqual({
      a: { width: 800 }, b: { hidden: true, width: 120 }, c: { width: 190 },
    });
  });

  it("widens date in a pivoted SQL snapshot without switching data sources during the drag", () => {
    const snapshot: ResultSet = {
      ...result,
      columns: [
        { id: "0", name: "date", type: "DateTime('UTC')" },
        { id: "1", name: "cat", type: "String" },
        { id: "2", name: "dau", type: "UInt64" },
      ],
    };
    const cart = 'reshape:pivot:["string","cart"]';
    const table: TableSpec = {
      ...createTableSpec(snapshot.columns),
      reshape: { kind: "pivot", rows: ["0"], column: "1", value: "2", includeValueName: true },
      columns: {
        "0": { format: "date" },
        [cart]: { width: 180, align: "right" },
      },
    };
    const card: BoardNode = { ...node, data: { ...node.data, view: "table", table } };
    const edge = tableEdgeResize(card, 282, { columnId: "0" }, [
      { id: "0", width: 100 }, { id: cart, width: 180 },
    ], snapshot)!;
    for (const delta of [15, 70]) {
      const resized = edge.apply(card.data, 282 + delta);
      expect(resized.visualTable).toBeUndefined();
      expect(resized.visualTableEnabled).toBeUndefined();
      expect(resized.table).toEqual({
        ...table,
        columns: { ...table.columns, "0": { format: "date", width: 100 + delta } },
      });
    }
    expect(edge.apply(card.data, 282)).toBe(card.data);
  });

  it("keeps linked view widths local and preserves their owner on slides", () => {
    const grid = createEmptyVisualTable();
    const owner: BoardNode = { ...node, data: { kind: "table", title: "", visualTable: grid } };
    const link: BoardNode = {
      ...node, id: "link", slideId: "slide",
      data: { kind: "table", title: "", linkedTableId: owner.id, view: "table" },
    };
    const columns = grid.columns.map(({ id }) => ({ id, width: 160 }));
    const edge = tableEdgeResize(resolveChart(link, owner), 480, "right", columns)!;
    const data = edge.apply(link.data, 548);
    expect(data.visualTable).toBeUndefined();
    expect(data.table).toBeUndefined();
    expect(resolveChart({ ...link, data }, owner).data.visualTable?.columns.map(c => c.width))
      .toEqual([160, 160, 228]);
    expect(grid.columns.map(c => c.width)).toEqual([undefined, undefined, undefined]);
  });

  it("moves the right border with an internal divider without redistributing painted widths", () => {
    const grid = createEmptyVisualTable();
    const table: BoardNode = { ...node, width: 602, data: { kind: "table", title: "", visualTable: grid } };
    const columns = grid.columns.map(({ id }, i) => ({ id, width: [120, 310, 170][i] }));
    const edge = tableEdgeResize(table, 602, { columnId: columns[1].id }, columns)!;
    const widths = (width: number) => edge.apply(table.data, width).visualTable?.columns.map(c => c.width);
    expect(widths(702)).toEqual([120, 410, 170]);
    expect(widths(522)).toEqual([120, 230, 170]);
    expect(widths(edge.minimumWidth)).toEqual([120, 48, 170]);
    expect(edge.apply(table.data, 602)).toBe(table.data);
  });

  it("can finish narrowing the last column of an already compact card", () => {
    const grid = createEmptyVisualTable();
    const table: BoardNode = { ...node, width: 280, data: { kind: "table", title: "", visualTable: grid } };
    const columns = grid.columns.map(({ id }, i) => ({ id, width: [60, 60, 158][i] }));
    const edge = tableEdgeResize(table, 280, "right", columns)!;
    expect(edge.minimumWidth).toBe(170);
    expect(edge.apply(table.data, 170).visualTable?.columns.map(c => c.width)).toEqual([60, 60, 48]);
  });

  it("shrinks from the same painted proportions on every corner move and keeps hidden columns", () => {
    const corner = tableEdgeResize(node, 402, "corner", displayed, result)!;
    expect(corner.minimumWidth).toBe(98);
    const widths = (width: number) => corner.apply(node.data, width).visualTable?.columns.map(c => c.width);
    expect(widths(250)).toEqual([129, 120, 119]);
    expect(widths(98)).toEqual([48, 120, 48]);
    expect(widths(250)).toEqual([129, 120, 119]);
    expect(corner.apply(node.data, 402)).toBe(node.data);
    expect(corner.apply(node.data, 501)).toBe(node.data);
  });
});
