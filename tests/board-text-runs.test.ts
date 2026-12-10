import { describe, expect, it } from "vitest";
import {
  applyTextRunStyle,
  normalizeTextRuns,
  textSegments,
  updateTextRuns,
} from "../src/shared/text-runs";

describe("text block runs", () => {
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
