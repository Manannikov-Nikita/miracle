import { describe, expect, it } from "vitest";
import {
  parseTableClipboardText, plainTableClipboardText, readTableClipboard, writeTableClipboard,
} from "../src/client/board/table-clipboard-text";
import { copyTableSelection } from "../src/client/board/table-selection-copy";
import { VISUAL_TABLE_LIMITS } from "../src/shared/visual-table";

describe("parseTableClipboardText", () => {
  it.each(["\r\n", "\n", "\r"])("reads line endings and skips just the final terminator %#", newline => {
    const text = [" а \t б", "1\t2", "", ""].join(newline);
    expect(parseTableClipboardText(text)).toEqual([[" а ", " б"], ["1", "2"], ["", ""]]);
    expect(parseTableClipboardText(text, true)).toEqual([[" а ", " б"], ["1", "2"], ["", ""], ["", ""]]);
  });

  it("preserves empty cells, trailing tabs and the width of the longest row", () => {
    expect(parseTableClipboardText("")).toEqual([[""]]);
    expect(parseTableClipboardText("\t")).toEqual([["", ""]]);
    expect(parseTableClipboardText("\tпервый\nа\t\tв\rпоследний\t\t\t")).toEqual([
      ["", "первый", "", ""], ["а", "", "в", ""], ["последний", "", "", ""],
    ]);
    expect(parseTableClipboardText("1\t2\t\r\n")).toEqual([["1", "2", ""]]);
  });

  it("recognizes tabs and line breaks only outside quotes and decodes escaped quotes", () => {
    expect(parseTableClipboardText('""\t"а\tб"\r\n" он сказал ""да"" "\t"1\r2\n3\r\n4"')).toEqual([
      ["", "а\tб"], [' он сказал "да" ', "1\r2\n3\r\n4"],
    ]);
    expect(parseTableClipboardText('""""')).toEqual([['"']]);
  });

  it("round-trips an internal, single-column range ending in a blank row", () => {
    const rows = [
      { id: "a", values: { text: '1\t"2"\n3' } },
      { id: "b", values: { text: null } },
    ];
    const copied = copyTableSelection(
      { version: 1, columns: [{ id: "text", type: "text", name: "Текст" }], rows, edits: [] },
      { kind: "range", rowIds: ["a", "b"], columnIds: ["text"] },
      rows,
    );
    expect(parseTableClipboardText(copied!, true)).toEqual([['1\t"2"\n3'], [""]]);
    expect(parseTableClipboardText(copied!)).toEqual([['1\t"2"\n3'], [""]]);
  });

  it("distinguishes one literal cell from a range without changing the plain text", () => {
    const clipboard = new Map<string, string>();
    const data = {
      get types() { return Array.from(clipboard.keys()); },
      getData: (type: string) => clipboard.get(type) ?? "",
      setData: (type: string, value: string) => { clipboard.set(type, value); },
    } as DataTransfer;
    const text = 'a\tb\n"c"\td';
    writeTableClipboard(data, text, true);
    expect(data.getData("text/plain")).toBe(text);
    expect(readTableClipboard(data)).toEqual([[text]]);
    writeTableClipboard(data, text, false);
    expect(readTableClipboard(data)).toEqual([["a", "b"], ["c", "d"]]);
    clipboard.clear();
    for (const cell of [text, '"Москва"', 'строка 1\n"строка 2"']) {
      data.setData("text/plain", plainTableClipboardText(cell, true));
      expect(readTableClipboard(data)).toEqual([[cell]]);
    }
    clipboard.clear();
    clipboard.set("image/png", "image");
    expect(readTableClipboard(data)).toBeUndefined();
  });

  it("keeps literal quotes in plain text and rejects broken quoting in tabular input", () => {
    for (const text of ['"что-то', '"Да", сказала она', '5" экран', " a,b;c "])
      expect(parseTableClipboardText(text)).toEqual([[text]]);
    expect(() => parseTableClipboardText('а\t"б\nв')).toThrow(/кавычки/);
    expect(() => parseTableClipboardText('"а"б\tв')).toThrow(/кавычки/);
  });

  it("rejects oversized UTF-8 input before parsing fields", () => {
    const { specBytes } = VISUAL_TABLE_LIMITS;
    expect(() => parseTableClipboardText("\t".repeat(specBytes + 1))).toThrow(/МиБ/);
    expect(() => parseTableClipboardText("я".repeat(specBytes / 2 + 1))).toThrow(/МиБ/);
  });

  it("checks decoded cell length, width and row count without silently truncating data", () => {
    const { cellLength, columns, edits } = VISUAL_TABLE_LIMITS;
    expect(parseTableClipboardText('"'.repeat(2 * cellLength + 2))).toEqual([['"'.repeat(cellLength)]]);
    expect(() => parseTableClipboardText("а".repeat(cellLength + 1))).toThrow(/символов/);
    expect(parseTableClipboardText("\t".repeat(columns - 1))[0]).toHaveLength(columns);
    expect(() => parseTableClipboardText("\t".repeat(columns))).toThrow(/столбцов/);
    expect(() => parseTableClipboardText("\n".repeat(edits + 1))).toThrow(/строк/);
  });
});
