// @vitest-environment jsdom
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ShapeContent from "../src/client/board/ShapeContent";
import StickyNoteEditor from "../src/client/board/StickyNoteEditor";
import TextBlockContent, { type TextEdit } from "../src/client/board/TextBlockContent";
import { readTextSelection, restoreTextSelection } from "../src/client/board/text-editor-selection";

let host: HTMLDivElement;
let root: Root;
let editor: HTMLElement;
let current: TextEdit;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function edit(kind: "text" | "note" | "shape", text: string, textRuns?: TextEdit["textRuns"]) {
  function Block() {
    const [value, setValue] = useState<TextEdit>({ text, textRuns });
    const [active, setActive] = useState(true);
    current = value;
    const props = {
      block: { selected: true, data: { kind, title: "", ...value } },
      onChange: (patch: TextEdit) => setValue(previous => ({ ...previous, ...patch })),
      onFinishEditing: () => setActive(false),
    };
    if (kind === "note") return createElement(StickyNoteEditor, {
      ...props, value: value.text!, textRuns: value.textRuns, active, readOnly: false,
    });
    if (kind === "shape") return createElement(ShapeContent, {
      ...props, text: value.text!, width: 360, height: 200, editable: active,
    });
    return createElement(TextBlockContent, {
      ...props, text: value.text!, textRuns: value.textRuns, editable: true, active,
    });
  }
  await act(async () => root.render(createElement(Block)));
  editor = host.querySelector<HTMLElement>('[role="textbox"]')!;
}

async function select(start: number, end = start) {
  await act(async () => {
    restoreTextSelection(editor, { start, end });
    document.dispatchEvent(new Event("selectionchange"));
  });
}

async function tab(shiftKey = false) {
  const event = new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true });
  await act(async () => { editor.dispatchEvent(event); });
  expect(event.defaultPrevented).toBe(true);
}

async function chooseList(name: string) {
  const buttons = document.querySelectorAll<HTMLButtonElement>('[role="toolbar"] button[aria-label="Список"]');
  expect(buttons).toHaveLength(1);
  await act(async () => {
    buttons[0].focus();
    buttons[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  });
  const item = document.querySelector<HTMLElement>(`[role="menuitemradio"][aria-label="${name}"]`)!;
  await act(async () => item.click());
  await vi.waitFor(() => expect(document.activeElement).toBe(editor));
}

async function beforeInput(inputType: string, data?: string) {
  const event = new InputEvent("beforeinput", { inputType, data, bubbles: true, cancelable: true });
  await act(async () => editor.dispatchEvent(event));
  // jsdom does not perform native text entry for unhandled beforeinput events.
  if (!event.defaultPrevented && data) await act(async () => {
    editor.textContent += data;
    const end = editor.textContent!.length;
    restoreTextSelection(editor, { start: end, end });
    editor.dispatchEvent(new InputEvent("input", { inputType, data, bubbles: true }));
  });
}

it.each(["text", "note", "shape"] as const)("indents and outdents a bullet at the %s caret without losing focus", async kind => {
  const original = "• План\n• Задача\n• Итог";
  const caret = original.indexOf("Задача") + 2;
  await edit(kind, original);
  await select(caret);
  await tab();
  expect(current.text).toBe("• План\n\t◦ Задача\n• Итог");
  expect(document.activeElement).toBe(editor);
  expect(readTextSelection(editor)).toEqual({ start: caret + 1, end: caret + 1 });
  await tab(true);
  expect(current.text).toBe(original);
  expect(readTextSelection(editor)).toEqual({ start: caret, end: caret });
  await tab(true);
  expect(current.text).toBe(original);
  expect(document.activeElement).toBe(editor);
  expect(readTextSelection(editor)).toEqual({ start: caret, end: caret });
});

it("displays old note lists without writing until edited and keeps styles on the same word", async () => {
  const saved = "1. План\n\t1. Дело\n\t2. Итог";
  const displayed = "1. План\n\t1.1 Дело\n\t1.2 Итог";
  const nested = "1. План\n\t1.1 Дело\n\t\t1.1.1 Итог";
  const styles = (text: string) => [{ start: text.indexOf("Итог"), end: text.length, bold: true }];
  await edit("note", saved, styles(saved));
  expect(current.text).toBe(saved);
  expect(editor.textContent).toBe(displayed);
  expect(host.querySelector(".board-note-measure")?.textContent).toBe(displayed);
  await select(displayed.length);
  await tab();
  expect(current.text).toBe(nested);
  expect(current.textRuns).toEqual(styles(nested));
  expect(readTextSelection(editor)).toEqual({ start: nested.length, end: nested.length });
});

it("keeps the caret after the pasted list when expanding old markers inside a block", async () => {
  await edit("text", "План\n\nИтог");
  await select("План\n".length);
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { getData: () => "1. Цель\n\t1. Дело\n\t\t1. Шаг" } });
  await act(async () => { editor.dispatchEvent(event); });
  const expected = "План\n1. Цель\n\t1.1 Дело\n\t\t1.1.1 Шаг\nИтог";
  expect(current.text).toBe(expected);
  const caret = expected.indexOf("\nИтог");
  expect(readTextSelection(editor)).toEqual({ start: caret, end: caret });
});

it("moves selected numbered items together and preserves the styled text and selection", async () => {
  const text = "1. План\n2. 😀 Задача\n3. Проверка\n4. Итог";
  const start = text.indexOf("😀"), end = text.indexOf("4.");
  const runs = [{ start, end: start + "😀 Задача".length, bold: true }];
  await edit("text", text, runs);
  await select(start, end);
  await tab();
  expect(current.text).toBe("1. План\n\t1.1 😀 Задача\n\t1.2 Проверка\n2. Итог");
  expect(document.getSelection()?.toString()).toBe("😀 Задача\n\t1.2 Проверка\n");
  expect(current.textRuns).toEqual([{ start: start + 2, end: runs[0].end + 2, bold: true }]);
  await tab(true);
  expect(current.text).toBe(text);
  expect(current.textRuns).toEqual(runs);
  expect(readTextSelection(editor)).toEqual({ start, end });
});

it("keeps a styled selection when nesting under 1.2 and continues the full path on Enter", async () => {
  const text = "1. План\n\t1.1 Первый\n\t1.2 Второй\n\t1.3 Третий\n2. Итог";
  const nested = "1. План\n\t1.1 Первый\n\t1.2 Второй\n\t\t1.2.1 Третий\n2. Итог";
  const styled = (value: string) => ({
    start: value.indexOf("Третий"), end: value.indexOf("\n2. Итог"), italic: true,
  });
  const run = styled(text);
  await edit("shape", text, [run]);
  await select(run.start, run.end);
  await tab();
  expect(current.text).toBe(nested);
  expect(current.textRuns).toEqual([styled(nested)]);
  expect(document.getSelection()?.toString()).toBe("Третий");
  await tab(true);
  expect(current.text).toBe(text);
  expect(current.textRuns).toEqual([run]);
  expect(document.getSelection()?.toString()).toBe("Третий");
  await tab();
  await select(styled(nested).end);
  await beforeInput("insertParagraph");
  const continued = nested.replace("\n2. Итог", "\n\t\t1.2.2 \n2. Итог");
  expect(current.text).toBe(continued);
  expect(current.textRuns).toEqual([styled(nested)]);
  const caret = continued.indexOf("\n2. Итог");
  expect(readTextSelection(editor)).toEqual({ start: caret, end: caret });
});

it("cycles bullet markers by depth and returns to the parent marker on Shift+Tab", async () => {
  const text = "• План\n\t◦ Шаг\n\t◦ Задача\n• Итог";
  await edit("text", text);
  await select(text.indexOf("\n• Итог"));
  await tab();
  expect(current.text).toBe("• План\n\t◦ Шаг\n\t\t▪ Задача\n• Итог");
  await beforeInput("insertParagraph");
  const continued = "• План\n\t◦ Шаг\n\t\t▪ Задача\n\t\t▪ \n• Итог";
  expect(current.text).toBe(continued);
  await tab();
  expect(current.text).toBe("• План\n\t◦ Шаг\n\t\t▪ Задача\n\t\t\t• \n• Итог");
  expect([...editor.querySelectorAll(".board-text-list-marker")].map(marker => marker.textContent?.trim()))
    .toEqual(["•", "◦", "▪", "•", "•"]);
  await tab(true);
  expect(current.text).toBe(continued);
});

it("continues a nested list on Enter and keeps its hanging indent in the mirror and preview", async () => {
  const text = "1. План\n2. Длинный пункт для переноса\n3. Итог";
  await edit("note", text);
  await select(text.indexOf("\n3."));
  await tab();
  await beforeInput("insertParagraph");
  const expected = "1. План\n\t1.1 Длинный пункт для переноса\n\t1.2 \n2. Итог";
  expect(current.text).toBe(expected);
  const caret = expected.indexOf("\n2. Итог");
  expect(readTextSelection(editor)).toEqual({ start: caret, end: caret });
  const verify = (content: Element) => {
    expect(content.textContent).toBe(expected);
    const items = [...content.querySelectorAll<HTMLElement>(".board-text-list-item")];
    expect(items.map(item => item.querySelector(".board-text-list-marker")?.textContent?.trimStart()))
      .toEqual(["1. ", "1.1 ", "1.2 ", "2. "]);
    const indents = items.map(item => parseFloat(item.style.paddingInlineStart));
    expect(indents[1]).toBeGreaterThan(indents[0]);
    expect(indents[2]).toBe(indents[1]);
    expect(indents[3]).toBe(indents[0]);
  };
  verify(editor);
  verify(host.querySelector(".board-note-measure")!);
  await act(async () => editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  verify(host.querySelector(".board-text-value")!);
});

it("keeps Tab navigation to the toolbar in a plain paragraph next to a list", async () => {
  const text = "• Пункт\nИтоги";
  await edit("text", text);
  await select(text.length);
  await tab();
  expect(document.activeElement).toBe(document.querySelector('[role="toolbar"] button'));
  expect(current.text).toBe(text);
});

it.each(["text", "note", "shape"] as const)("continues and exits a bulleted list at the %s caret", async kind => {
  await edit(kind, "План\nДело");
  await select(current.text!.length);
  await chooseList("Маркированный список");
  expect(current.text).toBe("План\n• Дело");
  await beforeInput("insertParagraph");
  expect(current.text).toBe("План\n• Дело\n• ");
  await beforeInput("insertParagraph");
  expect(current.text).toBe("План\n• Дело\n");
  const end = current.text!.length;
  expect(readTextSelection(editor)).toEqual({ start: end, end });
});

it("numbers only the selected lines and preserves the styled words and range", async () => {
  await edit("text", "Один\nДва\nТри", [{ start: 5, end: 8, bold: true }]);
  await select(1, 7);
  await chooseList("Нумерованный список");
  expect(current.text).toBe("1. Один\n2. Два\nТри");
  expect(current.textRuns).toEqual([{ start: 11, end: 14, bold: true }]);
  expect(document.getSelection()!.toString()).toBe("дин\n2. Дв");
});

it("removes the bullet with Backspace at the start of a nonempty item", async () => {
  await edit("note", "• Дело");
  await select(2);
  const key = new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true });
  await act(async () => editor.dispatchEvent(key));
  if (!key.defaultPrevented) await beforeInput("deleteContentBackward");
  expect(current.text).toBe("Дело");
  expect(readTextSelection(editor)).toEqual({ start: 0, end: 0 });
});

it("keeps the same line breaks and mixed formatting in the sticky note mirror, editor and preview", async () => {
  const text = "Заголовок\n• Пример\n1. Один\n2. Два\n";
  const start = text.indexOf("Пример");
  await edit("note", text, [{ start, end: start + 10, bold: true }]);
  const verify = (content: Element) => {
    expect(content.textContent).toBe(text);
    const items = [...content.querySelectorAll(".board-text-list-item")];
    expect(items.map(el => el.textContent)).toEqual(["• Пример", "1. Один", "2. Два"]);
    expect(items[0].querySelector<HTMLElement>('span[style*="font-weight"]')?.textContent).toBe("Пример");
    expect(content.querySelector("br")).not.toBeNull();
  };
  verify(editor);
  verify(host.querySelector(".board-note-measure")!);
  await act(async () => editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  verify(host.querySelector(".board-text-value")!);
});

it("aligns one- and two-digit markers in a common column without changing selection offsets", async () => {
  const text = Array.from({ length: 10 }, (_, i) => `${i + 1}. Дело`).join("\n") + "\n\n1. Новый";
  await edit("text", text, [{ start: 0, end: 5, bold: true }]);
  const verify = (content: Element) => {
    const items = [...content.querySelectorAll<HTMLElement>(".board-text-list-item")];
    expect(items).toHaveLength(11);
    const markers = items.map(el => el.querySelector(".board-text-list-marker")?.textContent);
    expect(markers.slice(0, 3)).toEqual(["1. ", "2. ", "3. "]);
    expect(markers[9]).toBe("10. ");
    const indents = items.map(item => item.style.paddingInlineStart);
    expect(indents[0]).toBeTruthy();
    expect(new Set(indents.slice(0, 10)).size).toBe(1);
    expect(indents[10]).not.toBe(indents[0]);
    expect(content.textContent).toBe(text);
  };
  verify(editor);
  await select(3, 7);
  expect(document.getSelection()!.toString()).toBe("Дело");
  await act(async () => editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  verify(host.querySelector(".board-text-value")!);
});

it("reserves the full marker width for fixed-width lettering", async () => {
  const text = "1. Один\n2. Два";
  await edit("text", text, [{ start: 0, end: text.length, fontFamily: "mono" }]);
  const items = [...editor.querySelectorAll<HTMLElement>(".board-text-list-item")];
  for (const item of items) {
    // Three cells in JetBrains Mono include the period and the space.
    expect(parseFloat(item.style.paddingInlineStart)).toBeGreaterThanOrEqual(1.8);
  }
});

it.each([["1.", "1.", "2."], ["-", "•", "•"]])("starts a list when typing %s then space", async (typed, first, next) => {
  await edit("text", typed);
  await select(typed.length);
  await beforeInput("insertText", " ");
  expect(current.text).toBe(`${first} `);
  await beforeInput("insertText", "Дело");
  await beforeInput("insertParagraph");
  expect(current.text).toBe(`${first} Дело\n${next} `);
});
