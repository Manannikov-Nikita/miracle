// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import BoardContentPreview from "../src/client/board/BoardContentPreview";
import { getLineGeometry } from "../src/shared/board-geometry";
import type { BoardNodeData } from "../src/shared/types";

describe("zoomed-out canvas content", () => {
  let host: HTMLElement;
  let root: Root;
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("ResizeObserver", class {
      constructor() { throw new Error("A preview must not measure its contents"); }
    });
    host = document.createElement("div");
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  });

  async function render(data: BoardNodeData, width = 300, height = 150) {
    await act(async () => root.render(createElement(BoardContentPreview, { data, width, height })));
    expect(host.querySelector("textarea, [contenteditable], [role=toolbar], .cm-editor, .board-note-measure")).toBeNull();
  }

  it("keeps authored text, alignment, padding and inline styles", async () => {
    await render({
      kind: "text", title: "", text: "Продажи за месяц",
      textStyle: { fontSize: 24, textAlign: "right", verticalAlign: "bottom", padding: 8, lineHeight: 1.5 },
      textRuns: [{ start: 0, end: 7, textColor: "#ff0000", bold: true }],
    });
    const text = host.querySelector<HTMLElement>(".board-text-content")!;
    expect(text.textContent).toBe("Продажи за месяц");
    expect(text.style.fontSize).toBe("24px");
    expect(text.style.lineHeight).toBe("1.5");
    expect(text.style.textAlign).toBe("right");
    expect(text.style.justifyContent).toBe("flex-end");
    expect(text.querySelector<HTMLElement>(".board-text-value")!.style.padding).toBe("8px");
    expect(text.querySelector("span")?.textContent).toBe("Продажи");
    expect(text.querySelector("span")?.style.color).toBe("rgb(255, 0, 0)");
    expect(text.querySelector("span")?.style.fontWeight).toBe("700");
  });

  it("bounds layout even for text with thousands of runs and preserves surrogate pairs", async () => {
    const text = "a".repeat(1535) + "📌" + "b".repeat(10000);
    const textRuns = Array.from({ length: 1500 }, (_, i) => ({ start: i, end: i + 1, bold: !!(i % 2) }));
    await render({ kind: "text", title: "", text, textRuns });
    expect(host.querySelectorAll("*").length).toBeLessThan(16);
    expect(host.textContent).toBe("a".repeat(1535) + "…");
    expect(textRuns).toHaveLength(1500);
  });

  it("scales a sticky note without a measurement subtree", async () => {
    const note: BoardNodeData = { kind: "note", title: "", text: "План" };
    const font = () => parseFloat(host.querySelector<HTMLElement>(".board-text-content")!.style.fontSize);
    await render(note, 225, 225);
    const first = font();
    expect(host.textContent).toBe("План");
    expect(host.querySelectorAll("*")).toHaveLength(2);
    await render(note, 450, 450);
    expect(font()).toBeCloseTo(first * 2);
    await render({ ...note, text: "Полный текст заметки ".repeat(20) }, 225, 225);
    expect(font()).toBeLessThan(first);
  });

  it("uses the actual SVG silhouette for hit-testing and leaves empty shapes free of text containers", async () => {
    await render({ kind: "shape", title: "", shape: { type: "ellipse", fill: "#333333" } });
    expect(host.querySelector(".board-shape-outline > ellipse")?.getAttribute("fill")).toBe("#333333");
    expect(host.querySelectorAll("*")).toHaveLength(3);
    await render({
      kind: "shape", title: "", text: "Запас",
      shape: { type: "horizontal-cylinder", fill: "#bbbbbb", textColor: "#222222", fontSize: 18 },
    });
    expect(host.querySelectorAll(".board-shape-outline > path")).toHaveLength(2);
    const label = host.querySelector<HTMLElement>(".board-shape-text-area")!;
    expect(label.textContent).toBe("Запас");
    expect(label.style.color).toBe("rgb(34, 34, 34)");
    expect(label.style.fontSize).toBe("18px");
    expect(label.parentElement?.style.clipPath).toContain("path(");
  });

  it("keeps the click line and arrowheads at their painted coordinates without observing size", async () => {
    const shape = { type: "line", lineDirection: "diagonal-up", lineStart: "arrow", lineEnd: "arrow" } as const;
    await render({ kind: "shape", title: "", shape }, 420, 100);
    const hit = host.querySelector(".board-line-hit")!;
    const { start, end } = getLineGeometry(shape, 420, 100);
    expect(hit.getAttribute("pointer-events")).toBe("stroke");
    expect(Number(hit.getAttribute("x1"))).toBeCloseTo(start.x);
    expect(Number(hit.getAttribute("y2"))).toBeCloseTo(end.y);
    expect(host.querySelectorAll(".board-line-arrow")).toHaveLength(2);
  });

  it("uses local image URLs with lazy loading and preserves cropping and alt text", async () => {
    const image = {
      id: "a".repeat(64), name: "test.png", mimeType: "image/png", size: 15, alt: "Лес", fit: "cover",
    } as const;
    for (const data of [
      { kind: "image", title: "", image },
      { kind: "notebook-output", title: "", outputs: [{ type: "image", image }] },
    ] satisfies BoardNodeData[]) {
      await render(data);
      const img = host.querySelector("img")!;
      expect(img.getAttribute("src")).toBe("/api/board-images/" + image.id);
      expect(img.getAttribute("loading")).toBe("lazy");
      expect(img.style.objectFit).toBe("cover");
      expect(img.alt).toBe("Лес");
    }
  });

  it("shows bounded Markdown and notebook samples as inert text", async () => {
    await render({ kind: "markdown", title: "", text: "## План\n**Смета** [цена](project:1) <img src=x>" });
    expect(host.textContent).toBe("План\nСмета цена <img src=x>");
    expect(host.querySelector("a,img")).toBeNull();
    await render({
      kind: "notebook-output", title: "Ячейка",
      outputs: [
        { type: "text", text: "Вывод" },
        { type: "table", rows: [[{ text: "Май" }, { text: "700" }]] },
        { type: "plotly", figure: { data: [], layout: { title: { text: "Прогноз" } } } },
      ],
    });
    expect(host.textContent).toBe("Вывод\nМай  700\nПрогноз");
    expect(host.querySelectorAll("*")).toHaveLength(1);
  });
});
