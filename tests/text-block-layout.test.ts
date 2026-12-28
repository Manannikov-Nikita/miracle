// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { createToolNode } from "../src/client/board/canvas-tools";
import {
  fitShapeText,
  fitTextBlock,
  resizeTextBlock,
  runAppearance,
} from "../src/client/board/text-block-layout";

const center = { x: 300, y: 200 };
const node = createToolNode({ kind: "text" }, center, { id: "text" });

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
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
  const initial = fitTextBlock(node, center);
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
  const bounds = vi
    .spyOn(Element.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLElement) {
      expect(this.style.width).toBe("360px");
      return new DOMRect(0, 0, 360, 180);
    });
  const legacy = { ...node, data: { ...node.data, textStyle: undefined } };
  expect(fitTextBlock(legacy)).toMatchObject({ width: 360, height: 180 });
  const narrow = resizeTextBlock(node, false);
  expect(narrow).toMatchObject({
    width: 360,
    height: 180,
    data: { textStyle: { sizing: "height" } },
  });
  const fixed = resizeTextBlock({ ...narrow, height: 370 }, true);
  expect(fixed.data.textStyle?.sizing).toBe("fixed");
  expect(fitTextBlock(fixed)).toBe(fixed);
  expect(resizeTextBlock(fixed, false)).toBe(fixed);
  expect(bounds).toHaveBeenCalledTimes(2);
});

it("limits text to the remaining space on a slide", () => {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      expect(this.style.maxWidth).toBe("300px");
      return new DOMRect(0, 0, 300, 240);
    },
  );
  expect(
    fitTextBlock({ ...node, slideId: "slide", position: { x: 1300, y: 740 } }),
  ).toMatchObject({ width: 300, height: 160 });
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
