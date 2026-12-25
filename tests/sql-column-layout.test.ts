import { afterEach, expect, it, vi } from "vitest";
import {
  placeSqlDocument,
  readSqlColumnLayout,
  remapSqlDocument,
  sqlDocumentColumn,
} from "../src/client/components/sql-column-layout";

afterEach(() => vi.unstubAllGlobals());

function restore(value: unknown, columns = 4) {
  vi.stubGlobal("localStorage", { getItem: () => JSON.stringify(value) });
  return readSqlColumnLayout("workspace", "legacy", columns);
}

it("migrates the two-column layout without losing inactive secondary tabs", () => {
  const layout = restore({
    secondary: ["second", "draft"],
    selected: ["first", "second"],
  });
  expect(layout.selected).toEqual(["first", "second", "", ""]);
  expect(sqlDocumentColumn(layout, "draft")).toBe(1);
  expect(sqlDocumentColumn(layout, "new")).toBe(0);
  expect(restore(layout)).toEqual(layout);
  expect(restore({ selected: [12], secondary: [] }).selected).toEqual([
    "legacy",
    "",
    "",
    "",
  ]);
});

it("moves, remaps and removes one document without disturbing the other groups", () => {
  let layout = restore(null);
  layout = placeSqlDocument(layout, "saved", 1);
  layout = placeSqlDocument(layout, "other", 2);
  layout = placeSqlDocument(layout, "draft", 3);
  layout = remapSqlDocument(layout, "draft", "fork");
  expect(restore(layout).selected).toEqual([
    "legacy",
    "saved",
    "other",
    "fork",
  ]);
  expect(sqlDocumentColumn(layout, "fork")).toBe(3);
  expect(sqlDocumentColumn(layout, "draft")).toBe(0);
  layout = placeSqlDocument(layout, "fork", 2);
  expect(layout.selected).toEqual(["legacy", "saved", "fork", ""]);
  expect(sqlDocumentColumn(layout, "other")).toBe(2);
  layout = remapSqlDocument(layout, "fork", "");
  expect(restore(layout).selected).toEqual(["legacy", "saved", "", ""]);
  expect(sqlDocumentColumn(layout, "fork")).toBe(0);
});

it("does not strand a restored document in a missing or invalid group", () => {
  const saved = {
    owners: { draft: 3, invalid: 42, nested: "1" },
    selected: ["legacy", "", "", "draft"],
  };
  const layout = restore(saved, 2);
  expect(layout.selected).toEqual(["legacy", "", "", ""]);
  for (const id of ["draft", "invalid", "nested", "constructor"])
    expect(sqlDocumentColumn(layout, id)).toBe(0);
});
