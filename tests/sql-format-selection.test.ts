import { expect, it } from "vitest";
import { formattedSqlOffsets } from "../src/client/sql-format-selection";
import { formatSql } from "../src/shared/sql-format";

it("keeps backward selections and additional cursors on the same SQL tokens", () => {
  const before = "select day, sum(amount) revenue from orders where day > 7";
  const after = formatSql(before, "trino", {
    keywordCase: "upper", useAs: true, identifierQuotes: "quote",
  });
  expect(after).not.toBe(before);
  const points = [["revenue", 4], ["amount", 1], ["orders", 3], ["day", 2]] as const;
  const offsets = (sql: string) => points.map(([word, offset]) => sql.indexOf(word) + offset);
  expect(formattedSqlOffsets(before, after, offsets(before))).toEqual(offsets(after));
});

it("keeps positions across empty lines, non-Latin text, comments and repeated names", () => {
  const before = "select номер, номер -- номер\r\nfrom sales";
  const after = "SELECT\r\n  номер,\r\n  номер -- номер\r\nFROM\r\n  sales";
  const offsets = (s: string) => [0, s.indexOf("номер --"), s.lastIndexOf("номер") + 3, s.length];
  expect(formattedSqlOffsets(before, after, offsets(before))).toEqual(offsets(after));
});

it("follows identifiers immediately after a comma across wrapping changes", () => {
  const before = "select a,b from t";
  const after = "SELECT a,\n       b\nFROM t";
  expect(formattedSqlOffsets(before, after, [8, 9])).toEqual([8, after.indexOf("b")]);
});
