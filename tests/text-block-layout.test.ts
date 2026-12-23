// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { createToolNode } from "../src/client/board/canvas-tools";
import {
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
    .mockReturnValueOnce(new DOMRect(0, 0, 83.3, 40))
    .mockImplementationOnce(function (this: HTMLElement) {
      expect(this.style.width).toBe("max-content");
      expect(this.style.fontFamily).toContain("Inter");
      expect(this.querySelector("span")?.style.fontSize).toBe("80px");
      expect(this.querySelector("br")).not.toBeNull();
      return new DOMRect(0, 0, 312, 140.6);
    })
    .mockReturnValueOnce(new DOMRect(0, 0, 0, 40));
  const initial = fitTextBlock(node, center);
  expect(initial).toMatchObject({
    width: 84,
    height: 40,
    position: { x: 258, y: 180 },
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
    width: 40,
    height: 40,
    position: initial.position,
  });
  expect(document.body.children).toHaveLength(0);
  expect(bounds).toHaveBeenCalledTimes(3);
});

it("includes padding in automatic width and height even on an empty line", () => {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      const value = this.querySelector<HTMLElement>(".board-text-value")!;
      expect(value.style.padding).toBe("28px");
      expect(value.style.minHeight).toContain("56px");
      return new DOMRect(0, 0, 56, 96);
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
  expect(fitted).toMatchObject({ width: 56, height: 96 });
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
