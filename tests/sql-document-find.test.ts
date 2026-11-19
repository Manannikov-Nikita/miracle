import { expect, it } from "vitest";
import {
  findRelevantRanges,
  prepareSearchQuery,
} from "../src/shared/search-relevance";
import { findSearchRanges } from "../src/shared/workspace-search";

function matches(text: string, query: string) {
  return [...findRelevantRanges(text, prepareSearchQuery(query))].map(
    ({ start, end }) => text.slice(start, end),
  );
}

it("finds literal SQL fragments, multiline phrases and all word matches", () => {
  expect(matches("customer_id, id, USER_ID", "_id")).toEqual([
    "_id",
    "_ID",
    "id",
  ]);
  expect(matches("SELECT\nFROM foo; SELECT\nFROM bar", "select\nfrom")).toEqual(
    ["SELECT\nFROM", "SELECT\nFROM"],
  );
  expect(
    matches("Выручку по годам, а затем годовая выручка", "выручка год"),
  ).toEqual(["Выручку по годам", "годовая выручка"]);
  expect(matches("расчёт, расчет", "расчет")).toEqual(["расчет", "расчёт"]);
  expect(matches("select 'x'", "missing")).toEqual([]);
});

it("lists literal identifier substrings before lower coverage words, preserving source order within a rank", () => {
  expect(
    matches("SELECT 1 AS order_id, 42 AS product_id, b.PRODUCT_ID", "DUCT_ID"),
  ).toEqual(["duct_id", "DUCT_ID", "id"]);
  const gap = " ".repeat(161);
  expect(
    matches(["one", "two", "two plus one", "one two"].join(gap), "one two"),
  ).toEqual(["one two", "two plus one", "one", "two"]);
});

it("maps every folded match back to its original UTF-16 offsets", () => {
  const text = "İ 😀 Cafe\u0301 + I\u0307 CAFÉ";
  expect(matches(text, "café")).toEqual(["Cafe\u0301", "CAFÉ"]);
  expect(
    [...findSearchRanges(text, "i\u0307")].map(({ start, end }) =>
      text.slice(start, end),
    ),
  ).toEqual(["İ", "I\u0307"]);
});

it("enumerates frequent matches in a megabyte of SQL without rescanning each suffix", () => {
  const text = "SELECT id;\n".repeat(90000);
  let count = 0;
  let last = 0;
  for (const match of findRelevantRanges(text, prepareSearchQuery("ID"))) {
    count++;
    last = match.end;
  }
  expect(count).toBe(90000);
  expect(last).toBe(text.length - 2);
});
