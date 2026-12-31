import { expect, it } from "vitest";
import { BOARD_TEXT_LIMIT } from "../src/shared/text-style";
import { editTextList, formattedListText, indentTextList, selectedListKind, textListMarkers, toggleTextList } from "../src/client/board/text-list";

const caret = (start: number) => ({ start, end: start });
const numbered = "1. Один\n2. Два\n3. Три";

it("numbers siblings across sublists and leaves year-like text alone", () => {
  const text = "1. А\n\t1. Б\n\t\t• В\n\t2. Г\n2. Д\n2026. Е\n3. Ж";
  expect([...textListMarkers(text).values()].map(m => [m.depth, m.number])).toEqual([
    [0, 1], [1, 1], [2, 0], [1, 2], [0, 2],
  ]);
  expect(selectedListKind(text, caret(text.indexOf("Д")))).toBe("number");
});

it("preserves a separately restarted numbered list and unaffected marker whitespace", () => {
  const text = "1. А\n2. Б\n3.\u00a0В\n1. Г\n2. Д";
  const edit = indentTextList(text, undefined, caret(text.indexOf("Б")), 1)!;
  expect(edit.patch.text).toBe("1. А\n\t1.1 Б\n2.\u00a0В\n1. Г\n2. Д");
});

it("restores the next sibling's number when the first parent returns from a deeper level", () => {
  const text = "1. А\n\t1.1 Б\n\t1.2 В\n2. Г";
  const nested = indentTextList(text, undefined, caret(4), 1)!;
  expect(nested.patch.text).toBe("\t1. А\n\t\t1.1 Б\n\t\t1.2 В\n1. Г");
  const back = indentTextList(nested.patch.text, undefined, nested.selection, -1)!;
  expect(back.patch.text).toBe(text);
});

it("moves the subtree, restarts each child list and restores the original on outdent", () => {
  const text = "1. А\n\t1.1 Б\n2. В\n\t2.1 Г\n3. Д\n\t3.1 Е";
  const offset = text.indexOf("В");
  const edit = indentTextList(text, undefined, caret(offset), 1)!;
  expect(edit.patch.text).toBe("1. А\n\t1.1 Б\n\t1.2 В\n\t\t1.2.1 Г\n2. Д\n\t2.1 Е");
  const back = indentTextList(edit.patch.text, undefined, edit.selection, -1)!;
  expect(back.patch.text).toBe(text);
  expect(back.selection).toEqual(caret(offset));
});

it("continues at the current depth, then exits one level at a time", () => {
  const text = "1. Один\n\t1.1 Два\n2. Три";
  const enter = editTextList(text, undefined, caret(text.indexOf("\n2.")), "enter")!;
  expect(enter.patch.text).toBe("1. Один\n\t1.1 Два\n\t1.2 \n2. Три");
  const exit = editTextList(enter.patch.text, undefined, enter.selection, "enter")!;
  expect(exit.patch.text).toBe("1. Один\n\t1.1 Два\n2. \n3. Три");
  expect(exit.selection).toEqual(caret(exit.patch.text.indexOf("\n3.")));
});

it("keeps depth when toggling list kind and outdents on Backspace", () => {
  const text = "• А\n\t◦ Б\n\t◦ В\n• Г";
  const edit = toggleTextList(text, undefined, { start: text.indexOf("Б"), end: text.indexOf("В") + 1 }, "number")!;
  expect(edit.patch.text).toBe("• А\n\t1. Б\n\t2. В\n• Г");
  const back = editTextList(text, undefined, caret(text.indexOf("Б")), "backspace")!;
  expect(back.patch.text).toBe("• А\n• Б\n\t◦ В\n• Г");
  expect(back.selection).toEqual(caret(back.patch.text.indexOf("Б")));
});

it("keeps the last paragraph outside a backwards selection at the 10 to 9 boundary", () => {
  const text = Array.from({ length: 10 }, (_, index) => `${index+1}. Item`).join("\n");
  const selection = { start: text.indexOf("Item", text.indexOf("9.")), end: text.indexOf("10."), backwards: true };
  const edit = indentTextList(text, undefined, selection, 1)!;
  expect(edit.patch.text.endsWith("\n\t8.1 Item\n9. Item")).toBe(true);
  expect(edit.patch.text.slice(edit.selection.start, edit.selection.end)).toBe("Item\n");
  expect(edit.selection.backwards).toBe(true);
});

it("upgrades old tab-indented lists without changing the saved styles or decimal text", () => {
  const text = "1. А\n\t1. Б\n\t2.\u00a0В\n\t\t1. 😀\n2. Г\n\t1. Д\n• Е\n\t• Ж\n\t\t• З\n1.5 млн";
  const expected = "1. А\n\t1.1 Б\n\t1.2\u00a0В\n\t\t1.2.1 😀\n2. Г\n\t2.1 Д\n• Е\n\t◦ Ж\n\t\t▪ З\n1.5 млн";
  const style = (value: string) => [{ start: value.indexOf("😀"), end: value.indexOf("😀") + 2, italic: true }];
  const input = style(text);
  const result = formattedListText(text, input);
  expect(result).toEqual({ text: expected, textRuns: style(expected) });
  expect(input).toEqual(style(text));
  expect(formattedListText(result.text, result.textRuns)).toEqual(result);
});

it("rebuilds the whole numbering chain when a parent switches list type", () => {
  const text = "1. А\n\t1.1 Б\n\t1.2 В\n\t\t1.2.1 Г\n2. Д\n\t2.1 Е";
  const mixed = toggleTextList(text, undefined, caret(4), "bullet")!;
  expect(mixed.patch.text).toBe("• А\n\t1. Б\n\t2. В\n\t\t2.1 Г\n1. Д\n\t1.1 Е");
  expect(toggleTextList(mixed.patch.text, undefined, mixed.selection, "number")?.patch.text).toBe(text);
});

it("keeps literal decimal and version labels outside nested lists", () => {
  for (const text of ["1.1 Текст", "1.2.1 Релиз", "1. А\n\t1.5 млн", "1. А\n\t3.1 версия", "\t1.1 версия"]) {
    expect(textListMarkers(text).has(text.lastIndexOf("\n") + 1)).toBe(false);
    expect(formattedListText(text).text).toBe(text);
  }
});

it("renumbers descendants after deleting a previous sibling", () => {
  const text = "1. План\n\t1.1 Один\n\t1.2 Два\n\t\t1.2.1 Три\n2. Итог";
  const selection = { start: text.indexOf("\t1.1"), end: text.indexOf("\t1.2") };
  const result = editTextList(text, undefined, selection, "backspace")!;
  expect(result.patch.text).toBe("1. План\n\t1.1 Два\n\t\t1.1.1 Три\n2. Итог");
});

it("splits an item and renumbers later rows without changing the next paragraph or its style", () => {
  const text = numbered + "\nИтоги\n1. Ещё";
  const start = text.indexOf("Три");
  const edit = editTextList(text, [{ start, end: start + 3, italic: true }], caret(5), "enter")!;
  expect(edit.patch.text).toBe("1. Од\n2. ин\n3. Два\n4. Три\nИтоги\n1. Ещё");
  expect(edit.selection).toEqual(caret(9));
  expect(edit.patch.textRuns).toEqual([{ start: start + 4, end: start + 7, italic: true }]);
});

it("removes a whole item and closes the gap in the sequence", () => {
  const edit = editTextList(numbered, undefined, { start: 8, end: 15 }, "backspace")!;
  expect(edit.patch.text).toBe("1. Один\n2. Три");
  expect(edit.selection).toEqual(caret(8));
});

it.each([["delete", 7], ["backspace", 8]] as const)(
  "joins items on %s at the line break", (action, pos) => {
    const edit = editTextList(numbered, undefined, caret(pos), action)!;
    expect(edit.patch.text).toBe("1. ОдинДва\n2. Три");
    expect(edit.selection).toEqual(caret(7));
  },
);

it("toggles only touched paragraphs, keeps a backward selection and preserves emoji offsets", () => {
  const text = "😀\nБ\nВ";
  const range = { start: 0, end: 5, backwards: true };
  const bullets = toggleTextList(text, [{ start: 0, end: 2, bold: true }], range, "bullet")!;
  expect(bullets.patch.text).toBe("• 😀\n• Б\nВ");
  expect(bullets.patch.textRuns).toEqual([{ start: 2, end: 4, bold: true }]);
  expect(bullets.selection).toEqual({ start: 2, end: 9, backwards: true });
  const numbers = toggleTextList(bullets.patch.text, bullets.patch.textRuns, bullets.selection, "number")!;
  expect(numbers.patch.text).toBe("1. 😀\n2. Б\nВ");
  expect(selectedListKind(numbers.patch.text, numbers.selection)).toBe("number");
  const plain = toggleTextList(numbers.patch.text, numbers.patch.textRuns, numbers.selection, "number")!;
  expect(plain.patch).toEqual({ text, textRuns: [{ start: 0, end: 2, bold: true }] });
  expect(plain.selection).toEqual(range);
});

it("restarts numbering after a paragraph is taken out of the list", () => {
  const edit = toggleTextList(numbered, undefined, caret(11), "number")!;
  expect(edit.patch.text).toBe("1. Один\nДва\n1. Три");
  expect(edit.selection).toEqual(caret(8));
});

it.each(["1.5", "2026. Отчёт", "Шаг 1.", "Слово -", "1."])("keeps literal text %s on Enter", text => {
  expect(editTextList(text, undefined, caret(text.length), "enter")).toBeUndefined();
});

it("creates bullets from an asterisk only at a paragraph boundary", () => {
  expect(editTextList("План\n*", undefined, caret(6), "space")?.patch.text).toBe("План\n• ");
  expect(editTextList("План *", undefined, caret(6), "space")).toBeUndefined();
});

it("rejects a multi-row change that would overflow the block", () => {
  const text = "A\n" + "B".repeat(BOARD_TEXT_LIMIT - 5);
  expect(toggleTextList(text, undefined, { start: 0, end: text.length }, "bullet")).toBeUndefined();
});
