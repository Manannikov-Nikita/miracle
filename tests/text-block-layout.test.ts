// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { createToolNode } from "../src/client/board/canvas-tools";
import { applySelectionStyle } from "../src/client/board/selection-style";
import { textSegments } from "../src/shared/text-runs";
import {
  fitShapeText,
  fitTextBlock,
  renderTextSegments,
  resizeTextBlock,
  runAppearance,
  textLineLayout,
} from "../src/client/board/text-block-layout";

const center = { x: 300, y: 200 };
const node = createToolNode({ kind: "text" }, center, { id: "text" });

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

it("keeps the parent number column through sublists and aligns wrapped child lines after the marker", () => {
  const text = [
    ...Array.from({ length: 9 }, (_, i) => `${i + 1}. Пункт`),
    "\t9.1 Подпункт с длинным текстом",
    "\t\t9.1.1 Подробнее",
    "\t9.2 Подпункт",
    "10. Пункт",
    "Отдельный абзац",
    "1. Начало",
  ].join("\n");
  const first = text.indexOf("Подпункт");
  const layout = textLineLayout(textSegments(text, [{ start: first, end: first + 8, bold: true }]), 24);
  const editor = document.createElement("div");
  renderTextSegments(editor, layout, false);
  const items = [...editor.querySelectorAll<HTMLElement>(".board-text-list-item")];
  const markers = items.map(el => el.querySelector<HTMLElement>(".board-text-list-marker")!);
  expect(editor.textContent).toBe(text);
  expect(items).toHaveLength(14);
  expect(markers[9].textContent).toBe("\t9.1 ");
  expect(markers[10].textContent).toBe("\t\t9.1.1 ");
  expect(markers[9].nextElementSibling?.textContent).toBe("Подпункт");
  const indents = items.map(item => parseFloat(item.style.paddingInlineStart));
  expect(indents[0]).toBe(indents[12]);
  expect(indents[0]).toBeGreaterThan(indents[13]);
  expect(indents[9]).toBe(indents[11]);
  expect(indents[9]).toBeGreaterThan(indents[0]);
  expect(indents[10]).toBeGreaterThan(indents[9]);
  expect(markers[9].style.width).toBe(markers[11].style.width);
  expect(parseFloat(markers[9].style.width)).toBeGreaterThan(parseFloat(markers[13].style.width));
  expect(parseFloat(markers[9].style.width)).toBeLessThan(indents[9]);
});

it("aligns siblings at 1.10 and keeps a narrower child marker farther in", () => {
  const text = [
    "1. План",
    ...Array.from({ length: 10 }, (_, i) => `\t1.${i + 1} Подпункт`),
    "\t\t▪ Подробности",
    "2. Итог",
  ].join("\n");
  const items = textLineLayout(textSegments(text), 20, { fontFamily: "mono" }).groups.filter(g => g.marker);
  expect(items).toHaveLength(13);
  // JetBrains Mono uses five cells for "1.10 " and none for the nesting tab.
  expect(items[10].markerWidth).toBe("3em");
  expect(items[1].indent).toBe(items[10].indent);
  expect(parseFloat(items[11].indent!)).toBeGreaterThan(parseFloat(items[10].indent!));
  expect(items[12].indent).toBe(items[0].indent);
});

it("reserves the same marker width for each bullet shape across the cycle", () => {
  const text = "• Один\n\t◦ Два\n\t\t▪ Три\n\t\t\t• Четыре";
  const editor = document.createElement("div");
  renderTextSegments(editor, textLineLayout(textSegments(text), 20), false);
  const markers = [...editor.querySelectorAll<HTMLElement>(".board-text-list-marker")];
  expect(markers.map(marker => marker.textContent)).toEqual(["• ", "\t◦ ", "\t\t▪ ", "\t\t\t• "]);
  expect(new Set(markers.map(marker => marker.style.width)).size).toBe(1);
  expect(editor.textContent).toBe(text);
});

it("recognizes an indented list without a preceding root marker and preserves literal tabs", () => {
  const text = "Заголовок\n\t• Дело\n\tТекст";
  const editor = document.createElement("div");
  renderTextSegments(editor, textLineLayout(textSegments(text), 20), false);
  expect(editor.textContent).toBe(text);
  expect(editor.querySelector(".board-text-list-item")?.textContent).toBe("\t• Дело");
});

it("keeps unset font properties out of DOM style assignments", () => {
  expect(runAppearance({ bold: true }, false)).toStrictEqual({
    fontWeight: 700,
  });
  expect(runAppearance({ textColor: "#abcdef" }, false)).toStrictEqual({
    color: "#abcdef",
  });
});

it("centers a new block on its insertion point and grows and shrinks with rich text", () => {
  expect(node.data.textStyle?.sizing).toBe("auto");
  const bounds = vi
    .spyOn(Element.prototype, "getBoundingClientRect")
    .mockReturnValueOnce(new DOMRect(0, 0, 43.3, 20))
    .mockImplementationOnce(function (this: HTMLElement) {
      expect(this.style.width).toBe("max-content");
      expect(this.style.fontFamily).toContain("Inter");
      expect(this.querySelector("span")?.style.fontSize).toBe("80px");
      expect(this.querySelector("br")).not.toBeNull();
      return new DOMRect(0, 0, 312, 140.6);
    })
    .mockReturnValueOnce(new DOMRect(0, 0, 0, 20));
  const initial = fitTextBlock(node, { center });
  expect(initial).toMatchObject({
    width: 44,
    height: 20,
    position: { x: 278, y: 190 },
  });
  const longer = fitTextBlock({
    ...initial,
    data: {
      ...initial.data,
      text: "Большой текст\n",
      textRuns: [{ start: 0, end: 7, fontSize: 80 }],
    },
  });
  expect(longer).toMatchObject({
    width: 312,
    height: 141,
    position: initial.position,
  });
  expect(
    fitTextBlock({ ...longer, data: { ...node.data, text: "" } }),
  ).toMatchObject({
    width: 20,
    height: 20,
    position: initial.position,
  });
  expect(document.body.children).toHaveLength(0);
  expect(bounds).toHaveBeenCalledTimes(3);
});

it("grows a rotated line in its local direction without shifting its first letter", () => {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 140, 20));
  const fitted = fitTextBlock({
    ...node, position: { x: 100, y: 100 }, width: 40, height: 20,
    data: { ...node.data, rotation: 90 },
  });
  expect(fitted.position).toEqual({ x: 50, y: 150 });
  expect(fitted.width).toBe(140);
});

it("includes padding in automatic width and height even on an empty line", () => {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      const value = this.querySelector<HTMLElement>(".board-text-value")!;
      expect(value.style.padding).toBe("28px");
      expect(value.style.minHeight).toContain("56px");
      return new DOMRect(0, 0, 56, 76);
    },
  );
  const fitted = fitTextBlock({
    ...node,
    data: {
      ...node.data,
      text: "",
      textStyle: { ...node.data.textStyle, padding: 28 },
    },
  });
  expect(fitted).toMatchObject({ width: 56, height: 76 });
});

it("fits a small line at the slide edge even when the original font is large", () => {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    expect(this.style.maxWidth).toBe("18px");
    return new DOMRect(0, 0, 9.5, 17.5);
  });
  const fitted = fitTextBlock({
    ...node, slideId: "slide", position: { x: 1582, y: 882 },
    data: {
      ...node.data, text: "Я",
      textStyle: { fontSize: 96, sizing: "auto" },
      textRuns: [{ start: 0, end: 1, fontSize: 14 }],
    },
  });
  expect(fitted).toMatchObject({ width: 18, height: 18, position: { x: 1582, y: 882 } });
});

it("does not reserve the large block font on wrapped lines of smaller text", () => {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      const value = this.querySelector<HTMLElement>(".board-text-value")!;
      expect(value.style.fontSize).toBe("16px");
      expect(value.querySelector("span")?.style.fontSize).toBe("16px");
      return new DOMRect(0, 0, 300, 40);
    },
  );
  const text = "Вот тут «максимальная» ценность\nзву";
  const fitted = fitTextBlock({
    ...node,
    data: {
      ...node.data,
      text,
      textStyle: { fontSize: 96 },
      textRuns: [{ start: 0, end: text.length, fontSize: 16 }],
    },
  });
  expect(fitted.height).toBe(40);
  expect(fitted.data.textStyle?.fontSize).toBe(96);
});

it("keeps an authored width while wrapping and respects manual height changes", () => {
  vi
    .spyOn(Element.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLElement) {
      expect(this.style.width).toBe("360px");
      return new DOMRect(0, 0, 360, 180);
    });
  const legacy = { ...node, data: { ...node.data, textStyle: undefined } };
  expect(fitTextBlock(legacy)).toMatchObject({ width: 360, height: 180 });
  const narrow = resizeTextBlock(node, { right: true });
  expect(narrow).toMatchObject({
    width: 360,
    height: 180,
    data: { textStyle: { sizing: "height" } },
  });
  const fixed = resizeTextBlock({ ...narrow, height: 370 }, { bottom: true });
  expect(fixed.data.textStyle?.sizing).toBe("fixed");
  expect(fitTextBlock(fixed)).toBe(fixed);
  expect(resizeTextBlock(fixed, { left: true })).toBe(fixed);
});

const manual = {
  ...node, width: 285, height: 40, slideId: "slide", position: { x: 80, y: 60 },
  data: { ...node.data, text: "Исследование", textStyle: { fontSize: 16, sizing: "fixed" as const } },
};

it("uses the chosen line spacing to grow a text block and a shape around wrapped lines", () => {
  const updated = { ...manual, data: { ...manual.data, text: "Раз\nДва" } };
  const shape = createToolNode({ kind: "shape", shape: "rectangle" }, center, { id: "shape" });
  shape.data.text = updated.data.text;
  shape.height = 40;
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains("board-text-content")) {
      expect(this.style.lineHeight).toBe("2");
      expect(this.querySelector<HTMLElement>(".board-text-value")!.style.minHeight).toContain("2em");
      return new DOMRect(0, 0, 285, this.classList.contains("board-shape-text-area") ? 90 : 64);
    }
    return new DOMRect(0, 0, 200, 96);
  });
  const change = { kind: "text", patch: { lineHeight: 2 } } as const;
  expect(applySelectionStyle(updated, change, "#222222")).toMatchObject({ width: 285, height: 64 });
  expect(applySelectionStyle(shape, change, "#222222")).toMatchObject({ height: 107 });
});

it("grows a manual block to fit wrapped text on font resize and preserves any extra height", () => {
  const measure = vi.spyOn(Element.prototype, "getBoundingClientRect")
    .mockImplementationOnce(function (this: HTMLElement) {
      expect(this.style.width).toBe("285px");
      expect(this.style.fontSize).toBe("48px");
      return new DOMRect(0, 0, 285, 119.9);
    })
    .mockReturnValueOnce(new DOMRect(0, 0, 285, 20));
  const larger = applySelectionStyle(manual, { kind: "text", patch: { fontSize: 48 } }, "#222222");
  expect(larger).toMatchObject({
    position: manual.position, width: 285, height: 120,
    data: { textStyle: { sizing: "fixed", fontSize: 48 } },
  });
  const smaller = { ...larger, data: manual.data };
  expect(fitTextBlock(smaller)).toBe(smaller);
  expect(measure).toHaveBeenCalledTimes(2);
  expect(document.body.children).toHaveLength(0);
});

it("fits a resized selection above the slide edge and keeps a rotated block anchored on the board", () => {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    expect(this.querySelector("span")?.style.fontSize).toBe("64px");
    return new DOMRect(0, 0, 285, 80);
  });
  const data = { ...manual.data, textRuns: [{ start: 2, end: 5, fontSize: 64 }] };
  const block = { ...manual, position: { x: 80, y: 860 }, data };
  expect(fitTextBlock(block)).toMatchObject({
    position: { x: 80, y: 820 }, width: 285, height: 80, data,
  });
  const rotated = { ...block, slideId: undefined, data: { ...data, rotation: 90 } };
  expect(fitTextBlock(rotated)).toMatchObject({
    position: { x: 60, y: 840 }, width: 285, height: 80,
  });
});

it.each(["slide", undefined])("grows a manual block for pasted text and new lines on %s", (slideId) => {
  const data = {
    ...manual.data, textStyle: { ...manual.data.textStyle, fontSize: 48 },
    text: "Исследование " + "Исследование".repeat(5),
  };
  vi.spyOn(Element.prototype, "getBoundingClientRect")
    .mockImplementationOnce(function (this: HTMLElement) {
      expect(this.style.width).toBe("665px");
      expect(this.textContent).toBe(data.text);
      return new DOMRect(0, 0, 665, 240);
    })
    .mockReturnValueOnce(new DOMRect(0, 0, 665, 300))
    .mockReturnValueOnce(new DOMRect(0, 0, 665, 60));
  const pasted = fitTextBlock({ ...manual, slideId, width: 665, height: 139, data });
  expect(pasted).toMatchObject({ width: 665, height: 240, position: manual.position });
  const typed = fitTextBlock({ ...pasted, data: { ...data, text: data.text + "\n" } });
  expect(typed).toMatchObject({ width: 665, height: 300, position: manual.position });
  const shorter = { ...typed, data: { ...data, text: "Итоги" } };
  expect(fitTextBlock(shorter)).toBe(shorter);
});

it("keeps all lines when narrowing a manual block or dragging its top past the text", () => {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 285, 60));
  expect(resizeTextBlock(manual, { right: true })).toMatchObject({
    position: manual.position, width: 285, height: 60,
  });
  expect(resizeTextBlock(manual, { top: true })).toMatchObject({
    position: { x: 80, y: 40 }, width: 285, height: 60,
  });
});

it("wraps at the right edge and moves up to fit all rows at the bottom of a slide", () => {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      expect(this.style.maxWidth).toBe("300px");
      return new DOMRect(0, 0, 300, 240);
    },
  );
  expect(
    fitTextBlock({ ...node, slideId: "slide", position: { x: 1300, y: 740 } }),
  ).toMatchObject({ width: 300, height: 240, position: { x: 1300, y: 660 } });
});

it("grows a shape around rich text using its own inset area and keeps the new size", () => {
  const shape = createToolNode({ kind: "shape", shape: "ellipse" }, center, { id: "shape" });
  shape.data.text = "Итоги\n";
  shape.data.textRuns = [{ start: 0, end: 5, fontSize: 64 }];
  const bounds = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      if (this.classList.contains("board-shape-text-area")) {
        expect(this.parentElement?.classList.contains("board-shape-ellipse")).toBe(true);
        expect(this.parentElement?.style.width).toBe("180px");
        return new DOMRect(0, 0, 126, 70);
      }
      expect(this.querySelector("span")?.style.fontSize).toBe("64px");
      expect(this.querySelector("br")).not.toBeNull();
      return new DOMRect(0, 0, 126, 168);
    },
  );
  const fitted = fitTextBlock(shape);
  expect(fitted).toMatchObject({ width: 180, height: 240, position: shape.position });
  expect(fitShapeText(shape, { top: true }).position.y).toBe(shape.position.y - 60);
  bounds.mockReturnValue(new DOMRect(0, 0, 126, 70));
  const shorter = { ...fitted, data: { ...shape.data, text: "А", textRuns: undefined } };
  expect(fitTextBlock(shorter)).toBe(shorter);
  expect(document.body.children).toHaveLength(0);
});

it("moves a growing label up at the slide edge and leaves lines and empty shapes alone", () => {
  const shape = createToolNode({ kind: "shape", shape: "rectangle" }, { x: 300, y: 820 }, {
    id: "shape", slideId: "slide",
  });
  const bounds = vi.spyOn(Element.prototype, "getBoundingClientRect")
    .mockReturnValueOnce(new DOMRect(0, 0, 216, 90))
    .mockReturnValueOnce(new DOMRect(0, 0, 216, 216));
  expect(fitTextBlock(shape)).toBe(shape);
  const line = createToolNode({ kind: "shape", shape: "line" }, center, { id: "line" });
  line.data.text = "Подпись";
  expect(fitTextBlock(line)).toBe(line);
  expect(bounds).not.toHaveBeenCalled();
  shape.data.text = "Длинная подпись";
  expect(fitTextBlock(shape)).toMatchObject({
    width: 240, height: 240, position: { x: shape.position.x, y: 660 },
  });
});
