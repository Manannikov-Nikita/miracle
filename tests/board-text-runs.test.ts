import { describe, expect, it } from "vitest";
import {
  applyTextRunStyle,
  normalizeTextRuns,
  textSegments,
  type TextRunPatch,
  updateTextRuns,
} from "../src/shared/text-runs";

describe("text block runs", () => {
  it("uses one spacing for the marker, mixed runs and break without leaking to the next line", () => {
    const text = "1. abc\n2. def";
    const runs = [{ start: 3, end: 7, bold: true, lineHeight: 2 as const }];
    const parts = textSegments(text, runs);
    expect(parts.map(part => [part.text, part.lineHeight])).toEqual([
      ["1. ", 2], ["abc\n", 2], ["2. def", undefined],
    ]);
    const next = updateTextRuns(text, "1. abc\nx2. def", runs, { start: 7, end: 7 });
    expect(next.find(run => run.end > 7)?.lineHeight).toBeUndefined();
  });
  const overrides = {
    fontFamily: "caveat",
    fontSize: 24,
    textColor: "#334455",
    bold: false,
    italic: false,
    underline: false,
    strikethrough: false,
  } as const;

  it.each(Object.keys(overrides) as (keyof typeof overrides)[])(
    "keeps %s distinct, clears only that override and merges matching runs",
    (key) => {
      const before = [{ start: 0, end: 4, ...overrides }];
      const reset: TextRunPatch = { [key]: null };
      const { [key]: value, ...rest } = overrides;
      const split = applyTextRunStyle("abcd", before, 3, 1, reset);
      expect(split).toStrictEqual([
        { start: 0, end: 1, ...overrides },
        { start: 1, end: 3, ...rest },
        { start: 3, end: 4, ...overrides },
      ]);
      expect(
        applyTextRunStyle("abcd", split, 1, 3, { [key]: value }),
      ).toStrictEqual(before);
      expect(
        applyTextRunStyle(
          "abcd",
          [{ start: 0, end: 4, [key]: value }],
          0,
          4,
          reset,
        ),
      ).toEqual([]);
    },
  );

  it("preserves each inline override when typing and resets a selection across runs", () => {
    const styled = applyTextRunStyle("a🎉c", undefined, 0, 4, overrides);
    const typed = updateTextRuns("a🎉c", "a🎉bc", styled, { start: 3, end: 3 });
    expect(typed).toStrictEqual([{ start: 0, end: 5, ...overrides }]);
    const changed = applyTextRunStyle("a🎉bc", typed, 2, 3, {
      italic: true,
      underline: true,
      strikethrough: true,
    });
    expect(textSegments("a🎉bc", changed)[1]).toStrictEqual({
      start: 1,
      end: 3,
      text: "🎉",
      ...overrides,
      italic: true,
      underline: true,
      strikethrough: true,
    });
    expect(
      applyTextRunStyle("a🎉bc", changed, 1, 4, {
        fontFamily: null,
        fontSize: null,
        textColor: null,
        bold: null,
        italic: null,
        underline: null,
        strikethrough: null,
      }),
    ).toStrictEqual([
      { start: 0, end: 1, ...overrides },
      { start: 4, end: 5, ...overrides },
    ]);
  });

  it("sets only one property across pairs of existing styles and plain text", () => {
    expect(
      applyTextRunStyle(
        "abcdef",
        [
          { start: 0, end: 2, textColor: "#224466" },
          { start: 3, end: 6, fontSize: 64, bold: true },
        ],
        1,
        5,
        { bold: false },
      ),
    ).toEqual([
      { start: 0, end: 1, textColor: "#224466" },
      { start: 1, end: 2, textColor: "#224466", bold: false },
      { start: 2, end: 3, bold: false },
      { start: 3, end: 5, fontSize: 64, bold: false },
      { start: 5, end: 6, fontSize: 64, bold: true },
    ]);
  });

  it("removes selected overrides and joins equal neighbors", () => {
    expect(
      applyTextRunStyle(
        "abcdef",
        [
          { start: 0, end: 2, fontSize: 32 },
          { start: 2, end: 4, fontSize: 32, textColor: "#224466" },
          { start: 4, end: 6, fontSize: 32, textColor: "#aaccff" },
        ],
        2,
        5,
        { textColor: null },
      ),
    ).toEqual([
      { start: 0, end: 5, fontSize: 32 },
      { start: 5, end: 6, fontSize: 32, textColor: "#aaccff" },
    ]);
  });

  it("renders uncovered text and splits around line breaks and emoji at Unicode boundaries", () => {
    const text = "а✨\n🎉я";
    const runs = normalizeTextRuns([{ start: 4, end: 5, bold: false }], text);
    expect(textSegments(text, runs)).toEqual([
      { text: "а✨\n", start: 0, end: 3 },
      { text: "🎉", start: 3, end: 5, bold: false },
      { text: "я", start: 5, end: 6 },
    ]);
  });

  it("uses the native edit range when repeated characters are indistinguishable", () => {
    const runs = [{ start: 2, end: 4, fontSize: 48 }];
    expect(updateTextRuns("aaaa", "aaaaa", runs, { start: 0, end: 0 })).toEqual(
      [{ start: 3, end: 5, fontSize: 48 }],
    );
  });

  it("inherits the replaced text's style on paste while preserving the tail", () => {
    const runs = [
      { start: 2, end: 4, fontSize: 48 },
      { start: 4, end: 5, bold: true },
    ];
    expect(
      updateTextRuns("abCD!", "ab🎉\nЯ!", runs, { start: 2, end: 4 }),
    ).toEqual([
      { start: 2, end: 6, fontSize: 48 },
      { start: 6, end: 7, bold: true },
    ]);
  });

  it("keeps both sides of a deletion aligned and merges the resulting neighbors", () => {
    const runs = [
      { start: 0, end: 2, bold: true },
      { start: 4, end: 6, bold: true },
    ];
    expect(updateTextRuns("abcdef", "abef", runs)).toEqual([
      { start: 0, end: 4, bold: true },
    ]);
  });

  it("leaves new plain text unformatted when a full replacement arrives without an edit range", () => {
    const runs = [{ start: 0, end: 2, textColor: "#aaccff" }];
    expect(updateTextRuns("🎉", "🔍", runs)).toEqual([]);
  });
});
