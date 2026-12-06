import { describe, expect, it } from "vitest";
import {
  asCellType,
  mergedCell,
  refreshedCellKeys,
  newCell,
} from "../src/shared/notebook-cells";
import type { JupyterCell } from "../src/shared/jupyter";

const markdown: JupyterCell = {
  id: "saved",
  cell_type: "markdown",
  metadata: { tags: ["notes"] },
  source: "![plot](attachment:figure.png)",
  attachments: { "figure.png": { "image/png": "cG5n" } },
};
describe("Jupyter cell commands", () => {
  it("roundtrips attachments across code and Markdown without invalid nbformat fields", () => {
    const code = asCellType(markdown, "code");
    expect(code).not.toHaveProperty("attachments");
    expect(code).toMatchObject({
      source: markdown.source,
      execution_count: null,
      outputs: [],
    });
    const restored = asCellType(JSON.parse(JSON.stringify(code)), "markdown");
    expect(restored).toEqual(markdown);
    expect(markdown).not.toHaveProperty("outputs");
  });
  it("preserves combined metadata and asset references, refusing two conflicting attachment names", () => {
    const code = asCellType(markdown, "code");
    const more: JupyterCell = {
      cell_type: "markdown",
      source: "tail",
      metadata: { tags: ["more"], custom: 1 },
      attachments: { "second.png": { "image/png": "QQ==" } },
    };
    const merged = asCellType(mergedCell(code, more)!, "markdown");
    expect(merged).toMatchObject({
      source: markdown.source + "\ntail",
      attachments: {
        ...(markdown.attachments as object),
        ...(more.attachments as object),
      },
      metadata: { tags: ["notes", "more"], custom: 1 },
    });
    expect(
      mergedCell(markdown, {
        ...more,
        attachments: { "figure.png": { "image/png": "QQ==" } },
      }),
    ).toBeNull();
  });
  it("copies old and current notebook formats with independent metadata", () => {
    const legacy = newCell(4, markdown),
      current = newCell(5, markdown);
    expect(legacy).not.toHaveProperty("id");
    expect(current.id).not.toBe(markdown.id);
    expect(legacy.metadata).not.toBe(markdown.metadata);
  });
  it("preserves editor keys across remote refresh, changed source, and legacy reordering", () => {
    const a = markdown,
      b = { ...markdown, id: undefined, source: "b" },
      c = { ...markdown, id: undefined, source: "c" };
    expect(
      refreshedCellKeys(
        [a, b, c],
        ["a", "b", "c"],
        [c, { ...b, source: "updated" }, { ...a, source: "new" }],
      ),
    ).toEqual(["c", "b", "a"]);
    expect(refreshedCellKeys([b, b], ["b1", "b2"], [b, b])).toEqual([
      "b1",
      "b2",
    ]);
  });
});
