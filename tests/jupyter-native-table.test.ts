import { describe, expect, it } from "vitest";
import {
  normalizeOutputs,
  notebookSnapshotNodes,
  convertLegacyNotebookTable,
} from "../src/shared/notebook-snapshot";
import { boardDocumentSchema } from "../src/shared/board-schema";
import { setVisualTableCell } from "../src/shared/visual-table";
import { evaluateVisualTable } from "../src/server/visual-table";
import type { StoredNotebookOutput } from "../src/shared/notebook-output";
import type { BoardNode } from "../src/shared/types";
const id = "a295ec12-e4c0-41f0-b666-20d462695b89";
const table = (html: string) =>
  normalizeOutputs([
    { output_type: "execute_result", data: { "text/html": html } },
  ])[0] as Extract<StoredNotebookOutput, { type: "table" }>;
const pandas = table(
  '<table><thead><tr><th></th><th colspan="2">Sales</th><th rowspan="2">SKU</th></tr><tr><th>region</th><th>Qty</th><th>Active</th></tr></thead><tbody><tr><th rowspan="2">East</th><td>12</td><td>True</td><td>001</td></tr><tr><td>NaN</td><td>False</td><td>017</td></tr></tbody></table>',
);
describe("native notebook tables", () => {
  it("writes standalone editable VisualTableSpec with indexed, typed rows and multi-level headers", () => {
    const [node] = notebookSnapshotNodes(id, "Stats", [pandas], {
      x: 10,
      y: 15,
    });
    const board = boardDocumentSchema.parse(
      JSON.parse(
        JSON.stringify({ schemaVersion: 1, nodes: [node], edges: [] }),
      ),
    );
    expect(board.nodes[0]).toMatchObject({
      id,
      position: { x: 10, y: 15 },
      data: {
        kind: "table",
        title: "",
        visualTable: { version: 1, edits: [] },
      },
    });
    const spec = board.nodes[0].data.visualTable!;
    expect(spec.columns.map((c) => [c.name, c.type])).toEqual([
      ["region", "text"],
      ["Sales / Qty", "number"],
      ["Sales / Active", "boolean"],
      ["SKU", "text"],
    ]);
    expect(
      spec.rows!.map((row) => spec.columns.map((c) => row.values[c.id])),
    ).toEqual([
      ["East", 12, true, "001"],
      ["East", null, false, "017"],
    ]);
  });
  it("recalculates ordinary board edits and sorts after reloading without a Jupyter connection", async () => {
    const nodes = notebookSnapshotNodes(id, "Продажи", [pandas], { x: 0, y: 0 });
    const board = boardDocumentSchema.parse(
      JSON.parse(JSON.stringify({ schemaVersion: 1, nodes, edges: [] })),
    );
    const spec = board.nodes[0].data.visualTable!;
    const qty = spec.columns.find((c) => c.name === "Sales / Qty")!.id;
    const sku = spec.columns.find((c) => c.name === "SKU")!.id;
    const edited = setVisualTableCell(spec, spec.rows![1].id, qty, 20);
    const result = await evaluateVisualTable({
      table: { ...edited, sort: { columnId: qty, direction: "desc" } },
    });
    expect(result.rows.map((r) => [r.values[sku], Number(r.values[qty])])).toEqual([
      ["017", 20],
      ["001", 12],
    ]);
  });
  it("converts only the chosen legacy node in place, preserving its layout and headings", () => {
    const old: BoardNode = {
      id,
      type: "artifact",
      position: { x: 12, y: -9 },
      width: 555,
      height: 210,
      data: {
        kind: "notebook-output",
        title: "Legacy",
        subtitle: "Note",
        outputs: [pandas],
      },
    };
    const updated = convertLegacyNotebookTable(old);
    expect(updated).toMatchObject({
      id,
      position: old.position,
      width: 555,
      height: 210,
      data: { kind: "table", title: "Legacy", subtitle: "Note" },
    });
    expect(updated.data).not.toHaveProperty("outputs");
    expect(old.data.kind).toBe("notebook-output");
  });
  it("uses explicit Pandas schema for numeric-looking text and nulls", () => {
    const [item] = normalizeOutputs([
      {
        output_type: "display_data",
        data: {
          "application/vnd.dataresource+json": {
            schema: {
              fields: [
                { name: "code", type: "string" },
                { name: "n", type: "integer" },
              ],
            },
            data: [
              { code: "12", n: null },
              { code: null, n: 42 },
            ],
          },
        },
      },
    ]);
    const [node] = notebookSnapshotNodes(
      id,
      "typed",
      [item as StoredNotebookOutput],
      { x: 0, y: 0 },
    );
    const spec = node.data.visualTable!;
    expect(spec.columns.map((c) => c.type)).toEqual(["text", "number"]);
    expect(spec.rows?.map((r) => r.values)).toEqual([
      { c1: "12", c2: null },
      { c1: null, c2: 42 },
    ]);
  });
  it("marks truncated HTML and leaves exact decimals and duplicate headers usable", () => {
    const preview = table(
      "<table><thead><tr><th></th><th>A</th><th>a</th></tr></thead><tbody><tr><th>0</th><td>1234567890123456789</td><td>23</td></tr><tr><th>...</th><td>...</td><td>...</td></tr><tr><th>999</th><td>2</td><td>24</td></tr></tbody></table><p>1000 rows × 2 columns</p>",
    );
    const [node] = notebookSnapshotNodes(id, "Preview", [preview], {
      x: 0,
      y: 0,
    });
    expect(node.data.title).toBe("");
    expect(node.data.subtitle).toContain("Показан фрагмент");
    expect(node.data.visualTable?.rows).toHaveLength(2);
    expect(node.data.visualTable?.columns.map((c) => c.name)).toEqual([
      "Индекс",
      "A",
      "a (2)",
    ]);
    expect(node.data.visualTable?.rows?.[0].values.c2).toBe(
      "1234567890123456789",
    );
  });
});
