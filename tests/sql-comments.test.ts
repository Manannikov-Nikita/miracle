import { describe, expect, it } from "vitest";
import {
  sqlCommentEdits,
  sqlCommentShortcut,
} from "../src/client/sql-comments";
import type { SqlCommentStyle } from "../src/client/sql-editor-preferences";

function toggle(
  sql: string,
  style: SqlCommentStyle,
  start = 0,
  end = sql.length,
) {
  const edits = sqlCommentEdits(sql, [{ start, end }], style, "duckdb");
  return edits
    .reverse()
    .reduce(
      (source, edit) =>
        source.slice(0, edit.start) + edit.text + source.slice(edit.end),
      sql,
    );
}

describe("SQL comment shortcuts", () => {
  const slash = {
    code: "Slash",
    key: "/",
    ctrlKey: false,
    metaKey: true,
    altKey: false,
    isComposing: false,
  };
  it("uses the chosen style for slash and question mark in different layouts", () => {
    expect(sqlCommentShortcut(slash, "block")).toBe("block");
    expect(sqlCommentShortcut({ ...slash, key: "?" }, "block")).toBe("block");
    expect(
      sqlCommentShortcut({ ...slash, key: "?", code: "Digit7" }, "line"),
    ).toBe("line");
    expect(
      sqlCommentShortcut({ ...slash, key: "ю", altKey: true }, "block"),
    ).toBe("line");
    expect(
      sqlCommentShortcut(
        { ...slash, metaKey: false, ctrlKey: true, altKey: true },
        "line",
      ),
    ).toBe("block");
    expect(
      sqlCommentShortcut({ ...slash, isComposing: true }, "block"),
    ).toBeUndefined();
    expect(
      sqlCommentShortcut({ ...slash, metaKey: false }, "block"),
    ).toBeUndefined();
    expect(
      sqlCommentShortcut({ ...slash, key: "f", code: "KeyF" }, "block"),
    ).toBeUndefined();
  });

  it("toggles the current line without a selection and preserves indentation", () => {
    const sql = "select id\n    from sales  \nwhere qty > 0";
    const changed = toggle(sql, "block", 17, 17);
    expect(changed).toBe("select id\n    /* from sales */  \nwhere qty > 0");
    expect(toggle(changed, "block", 20, 20)).toBe(sql);
  });

  it("wraps an expression or several lines with a single pair", () => {
    expect(toggle("select sum(qty) as n", "block", 7, 15)).toBe(
      "select /* sum(qty) */ as n",
    );
    const sql = "    a,\r\n    b,\r\n    c";
    const changed = toggle(sql, "block", 0, sql.indexOf("    c"));
    expect(changed).toBe("    /* a,\r\n    b, */\r\n    c");
    expect(toggle(changed, "block", 0, changed.indexOf("    c"))).toBe(sql);
    expect(
      toggle(changed, "block", changed.indexOf("b"), changed.indexOf("b")),
    ).toBe(sql);
  });

  it("adds line prefixes to non-empty lines and excludes column one of the next row", () => {
    const sql = "  a,\n\n\tb,\nc";
    const changed = toggle(sql, "line", 0, sql.indexOf("c"));
    expect(changed).toBe("  -- a,\n\n\t-- b,\nc");
    expect(toggle(changed, "line", 0, changed.indexOf("c"))).toBe(sql);
    expect(toggle("--a\n  -- b", "line")).toBe("a\n  b");
  });

  it("does not mistake delimiters inside literals for real comments", () => {
    const sql = "SELECT '/* keep */' AS txt";
    const changed = toggle(sql, "block", 12, 12);
    expect(changed).toBe("-- " + sql);
    expect(toggle(changed, "block", 15, 15)).toBe(sql);
  });

  it("deduplicates carets on the same line and preserves separate blocks", () => {
    const sql = "select a\nfrom sales";
    const carets = [1, 3, 12].map((start) => ({ start, end: start }));
    const edits = sqlCommentEdits(sql, carets, "block", "trino");
    expect(edits.map((e) => e.start)).toEqual([0, 8, 9, sql.length]);
  });
});
