// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import BoardFlow from "../src/client/board/BoardFlow";
import ShapeContent from "../src/client/board/ShapeContent";
import ArtifactNode, { BoardActions } from "../src/client/board/ArtifactNode";
import type { BoardNodeData } from "../src/shared/types";
import type { ShapeSpec } from "../src/shared/shapes";
import { chatWorkColor, type AgentEntityWork } from "../src/shared/agent-work";

const nodeTypes = { artifact: ArtifactNode };

describe("shape artifact rendering", () => {
  let host: HTMLDivElement;
  let root: Root;
  let current: BoardNodeData;
  let change: (data: BoardNodeData) => void;
  let setEditable: (editable: boolean) => void;
  const updates: Partial<BoardNodeData>[] = [];

  beforeEach(() => {
    updates.length = 0;
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    // XYFlow reads the canvas transform when a shape switch moves its anchors.
    // jsdom has no DOMMatrix implementation; these fixtures use zoom=1.
    vi.stubGlobal(
      "DOMMatrixReadOnly",
      class {
        m22 = 1;
      },
    );
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host.appendChild(document.createElement("div")));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  async function render(
    shape: ShapeSpec,
    options: {
      text?: string;
      editable?: boolean;
      presentation?: boolean;
      selected?: boolean;
      work?: AgentEntityWork;
    } = {},
  ) {
    function Canvas() {
      const [data, update] = useState<BoardNodeData>({
        kind: "shape",
        title: "Фигура",
        text: options.text ?? "Текст фигуры",
        shape,
      });
      const [editable, edit] = useState(options.editable ?? true);
      current = data;
      change = update;
      setEditable = edit;
      return createElement(
        BoardActions.Provider,
        {
          value: {
            boardId: "shape-board",
            editable,
            presentation: options.presentation,
            canEditNode: () => editable,
            nodeWork: () => options.work,
            update(_id, patch) {
              updates.push(patch);
              update((previous) => ({ ...previous, ...patch }));
            },
            remove() {},
            refresh() {},
            openSource() {},
            inspect() {},
            metadata() {},
            resizeStart() {},
            resize() {},
            shapeTransformStart: () => true,
            shapeTransform(_id, patch) {
              if (patch.rotation !== undefined)
                update((previous) => ({
                  ...previous,
                  shape: { ...previous.shape!, rotation: patch.rotation },
                }));
            },
            shapeTransformEnd() {},
            busy: {},
          },
        },
        createElement(BoardFlow, {
          width: 1000,
          height: 800,
          nodeTypes,
          nodes: [
            {
              id: "shape",
              type: "artifact",
              position: { x: 0, y: 0 },
              width: 240,
              height: 160,
              selected: options.selected ?? false,
              data,
            },
          ],
          zoomOnDoubleClick: false,
        }),
      );
    }
    await act(async () => root.render(createElement(Canvas)));
  }

  async function doubleClick() {
    const shape = host.querySelector(".board-shape-content");
    expect(shape).not.toBeNull();
    await act(async () =>
      shape!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })),
    );
  }

  async function setShapeNumber(label: string, value: string) {
    const input = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  it.each([
    ["rectangle", "rect"],
    ["rounded-rectangle", "rect"],
    ["ellipse", "ellipse"],
    ["triangle", "polygon"],
    ["diamond", "polygon"],
    ["hexagon", "polygon"],
    ["arrow", "polygon"],
  ] as const)(
    "renders %s as scalable geometry without an artifact card or header",
    async (type, geometry) => {
      await render({ type });
      const svg = host.querySelector(".board-shape-outline");
      expect(svg?.getAttribute("viewBox")).toBe(
        geometry === "rect" ? null : "0 0 100 100",
      );
      expect(svg?.querySelector(geometry)).not.toBeNull();
      expect(host.querySelector(".board-node-header")).toBeNull();
      expect(host.querySelector(".board-shape-text")?.textContent).toBe(
        "Текст фигуры",
      );
      expect(
        host.querySelector(".board-node-body")?.classList.contains("nodrag"),
      ).toBe(false);
      expect(host.querySelector("textarea, .board-shape-editor[contenteditable]")).toBeNull();
    },
  );

  it.each(["rectangle", "rounded-rectangle"] as const)(
    "keeps %s arcs circular and clips its text to the same corners through a resize",
    async (type) => {
      for (const [width, height, radius] of [
        [160, 160, 32],
        [480, 160, 32],
        [160, 320, 32],
        [80, 320, 16],
      ]) {
        await act(async () =>
          root.render(
            createElement(ShapeContent, {
              width,
              height,
              text: "Фигура",
              shape: { type, cornerRadius: 20, strokeWidth: 4 },
              editable: false,
              onChange: () => {},
            }),
          ),
        );
        const outline = host.querySelector(".board-shape-outline")!;
        expect(outline.hasAttribute("viewBox")).toBe(false);
        const rect = outline.querySelector("rect")!;
        expect(rect.getAttribute("rx")).toBe(String(radius - 2));
        expect(rect.hasAttribute("ry")).toBe(false); // SVG uses rx for both axes.
        expect(rect.getAttribute("width")).toBe("100%");
        expect(rect.getAttribute("height")).toBe("100%");
        expect(
          host.querySelector<HTMLElement>(".board-shape-text-clip")?.style
            .clipPath,
        ).toBe(`inset(0 round ${radius}px)`);
      }
    },
  );

  function strokeSegments(outline: Element) {
    const pattern = outline.getAttribute("stroke-dasharray")!.split(" ").map(Number);
    const segments = [];
    let start = -Number(outline.getAttribute("stroke-dashoffset"));
    for (let i = 0; i < pattern.length; i += 2) {
      const end = start + pattern[i];
      segments.push({ start, end });
      start = end + pattern[i + 1];
    }
    return segments;
  }

  it.each(["dashed", "dotted"] as const)("keeps all four %s corners painted after resizing", async strokeStyle => {
    for (const [width, height, strokeWidth] of [[240, 160, 4], [381.5, 219, 3.5], [40, 61, 12]]) {
      await act(async () => root.render(createElement(ShapeContent, {
        width, height, text: "", editable: false, onChange: () => {},
        shape: { type: "rectangle", strokeStyle, strokeWidth },
      })));
      const segments = strokeSegments(host.querySelector(".board-shape-outline rect")!);
      const w = width - strokeWidth, h = height - strokeWidth;
      for (const corner of [0, w, w + h, 2 * w + h]) {
        if (strokeStyle === "dotted") {
          expect(segments.some(({ start, end }) => start === end && Math.abs(start - corner) < 0.001)).toBe(true);
        } else {
          expect(segments.some(({ start, end }) => start < corner && end > corner)).toBe(true);
        }
      }
    }
  });

  it("keeps circular corners in clockwise order across the stroke, clipping and text insets", async () => {
    await render({
      type: "rectangle",
      cornerRadius: { topLeft: 10, topRight: 20, bottomRight: 40, bottomLeft: 0 },
      strokeWidth: 4,
      strokeStyle: "dashed",
      fill: "#123456",
    });
    const path = host.querySelector(".board-shape-outline path")!;
    expect(path.getAttribute("d")).toBe(
      "M14 0 H206 A30 30 0 0 1 236 30 V94 A62 62 0 0 1 174 156 H0 V14 A14 14 0 0 1 14 0 Z",
    );
    // The bottom-left corner is sharp, following two different circular arcs.
    const bottomLeft = 192 + 64 + 174 + (30 + 62) * Math.PI / 2;
    expect(strokeSegments(path).some(({ start, end }) => start < bottomLeft && end > bottomLeft)).toBe(true);
    expect(path.getAttribute("fill")).toBe("#123456");
    expect(host.querySelector<HTMLElement>(".board-shape-text-clip")?.style.clipPath)
      .toBe("inset(0 round 16px 32px 64px 0px)");
    expect(host.querySelector<HTMLElement>(".board-shape-text-area")?.style.inset)
      .toBe("6.25% 12.5% 12.5% 5%");
  });

  it("clips thick outlines at small corners and keeps equal radii on the native rectangle", async () => {
    await render({
      type: "rounded-rectangle",
      strokeWidth: 12,
      cornerRadius: { topLeft: 0, topRight: 2.5, bottomRight: 25, bottomLeft: 50 },
    });
    const content = host.querySelector<HTMLElement>(".board-shape-content")!;
    expect(content.style.clipPath).toBe("inset(0 round 0px 4px 40px 80px)");
    await act(async () => change({
      ...current,
      shape: {
        ...current.shape!,
        cornerRadius: { topLeft: 25, topRight: 25, bottomRight: 25, bottomLeft: 25 },
      },
    }));
    expect(content.style.clipPath).toBe("");
    expect(content.querySelector(".board-shape-outline rect")?.getAttribute("rx")).toBe("34");
  });

  it("marks a shape claimed directly by the main agent, even without a named worker", async () => {
    await render(
      { type: "ellipse" },
      {
        presentation: true,
        selected: true,
        editable: false,
        work: {
          target: { kind: "board-node", boardId: "shape-board", id: "shape" },
          turnId: "turn",
          chatId: "chat",
          startedAt: "now",
        },
      },
    );
    const shape = host.querySelector(
      ".board-artifact-shape.agent-work-active",
    )!;
    expect(shape.classList.contains("board-artifact-selected")).toBe(true);
    expect(shape.querySelector(".board-shape-outline linearGradient")).toBeNull();
    expect(shape.querySelector('[role="status"]')?.textContent).toBe(
      "Агент работает",
    );
    expect(
      shape.querySelector(".board-shape-outline > ellipse"),
    ).not.toBeNull();
    expect(shape.querySelector(".board-node-header")).toBeNull();
  });

  it("shows the worker on the existing diamond silhouette in presentation mode", async () => {
    const work = {
      target: { kind: "board-node", boardId: "shape-board", id: "shape" },
      turnId: "turn",
      chatId: "chat",
      startedAt: "now",
      worker: { id: "worker", name: "Фигуры", color: 2 },
    } satisfies AgentEntityWork & {
      worker: { id: string; name: string; color: number };
    };
    await render(
      { type: "diamond", rotation: 45 },
      {
        editable: false,
        presentation: true,
        selected: true,
        work,
      },
    );
    const shape = host.querySelector<HTMLElement>(".board-artifact-shape")!;
    expect(shape.style.getPropertyValue("--agent-work-color")).toBe(chatWorkColor(work.chatId));
    expect(shape.querySelector('[role="status"]')?.textContent).toContain(
      "Фигуры",
    );
    expect(
      shape.querySelectorAll(
        ".board-shape-outline > :is(polygon, rect, ellipse)",
      ),
    ).toHaveLength(1);
    expect(
      shape
        .querySelector(".board-shape-outline > polygon")
        ?.getAttribute("points"),
    ).toBe("50,0 100,50 50,100 0,50");
    expect(shape.querySelector(".board-node-header")).toBeNull();
  });

  it("applies geometry and text settings while rendering HTML-like text literally", async () => {
    await render(
      {
        type: "rounded-rectangle",
        cornerRadius: 35,
        fill: "transparent",
        stroke: "#123456",
        strokeWidth: 6,
        strokeStyle: "dashed",
        opacity: 0.4,
        textColor: "#654321",
        fontSize: 36,
        fontFamily: "serif",
        bold: true,
        italic: true,
        underline: true,
        textAlign: "right",
        verticalAlign: "bottom",
      },
      { text: '<img src=x onerror="alert(1)">\nSecond line' },
    );
    const outline = host.querySelector(".board-shape-outline rect")!;
    expect(outline.getAttribute("fill")).toBe("transparent");
    expect(outline.getAttribute("stroke")).toBe("#123456");
    expect(outline.getAttribute("stroke-width")).toBe("6");
    expect(outline.getAttribute("stroke-dasharray")).toBeTruthy();
    expect(outline.getAttribute("rx")).toBe("53");
    const content = host.querySelector<HTMLElement>(".board-shape-content")!;
    expect(content.style.opacity).toBe("0.4");
    const text = host.querySelector<HTMLElement>(".board-shape-text-area")!;
    expect(text.style.fontSize).toBe("36px");
    expect(text.style.fontWeight).toBe("700");
    expect(text.style.fontStyle).toBe("italic");
    expect(text.style.textDecoration).toBe("underline");
    expect(text.style.textAlign).toBe("right");
    expect(text.style.justifyContent).toBe("flex-end");
    expect(host.querySelector("img")).toBeNull();
    expect(text.textContent).toContain('<img src=x onerror="alert(1)">');
  });

  it("shows the stroke color on the trigger and groups color, width and dash style in its popup", async () => {
    await render({ type: "rectangle", stroke: "#74c59a" }, { selected: true });
    const toolbar = document.querySelector('[role="toolbar"][aria-label="Форматирование фигуры"]')!;
    expect(toolbar.querySelector('input[type="number"]')).toBeNull();
    expect(toolbar.querySelector('button[aria-label="Обводка"]')).toBeNull();
    const trigger = toolbar.querySelector<HTMLButtonElement>('button[aria-label="Стиль обводки"]')!;
    expect(trigger.querySelector('path[stroke="#74c59a"]')).not.toBeNull();
    await act(async () => {
      trigger.focus();
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    });
    const menu = document.getElementById(trigger.getAttribute("aria-controls")!)!;
    const style = (label: string) => menu.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
    expect(style("Обводка").getAttribute("aria-haspopup")).toBe("dialog");
    const width = menu.querySelector<HTMLInputElement>('input[aria-label="Толщина обводки"]')!;
    expect(width.value).toBe("2");
    expect(style("Сплошная").getAttribute("aria-pressed")).toBe("true");
    await act(async () => style("Пунктирная").click());
    expect(width.isConnected).toBe(true);
    await setShapeNumber("Толщина обводки", "3.5");
    expect(current.shape).toMatchObject({ strokeStyle: "dashed", strokeWidth: 3.5 });
    expect(style("Пунктирная").getAttribute("aria-pressed")).toBe("true");
    await act(async () => style("Точечная").click());
    expect(current.shape).toMatchObject({ strokeStyle: "dotted", strokeWidth: 3.5, stroke: "#74c59a" });
    expect(trigger.querySelector('path[stroke="#74c59a"]')?.getAttribute("stroke-dasharray")).toBe("0 5");
  });

  it("shows both alignment menus and only offers corner rounding on rectangles", async () => {
    await render({ type: "rounded-rectangle", textAlign: "right", verticalAlign: "bottom" }, { selected: true });
    const toolbar = document.querySelector<HTMLElement>('[role="toolbar"][aria-label="Форматирование фигуры"]')!;
    const menus = toolbar.querySelectorAll('button[aria-haspopup="menu"][aria-label^="Выравнивание текста"]');
    expect([...menus].map(item => item.getAttribute("aria-description"))).toEqual([
      "Текст по правому краю", "Текст снизу",
    ]);
    const trigger = 'button[aria-label="Скругление углов"]';
    const button = toolbar.querySelector<HTMLButtonElement>(trigger)!;
    expect(toolbar.querySelector('input[aria-label="Скругление углов, px"]')).toBeNull();
    await act(async () => {
      button.focus();
      button.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    });
    expect(document.querySelector<HTMLInputElement>('input[aria-label="Скругление углов, px"]')?.value).toBe("25.6");
    await setShapeNumber("Скругление углов, px", "80");
    expect(current.shape).toMatchObject({ cornerRadius: 50, textAlign: "right", verticalAlign: "bottom" });
    const area = host.querySelector<HTMLElement>(".board-shape-text-area")!;
    expect(parseFloat(area.style.inset)).toBeGreaterThan(50 * (1 - Math.SQRT1_2));
    const split = document.querySelector<HTMLButtonElement>('[aria-label="Настроить углы по отдельности"]')!;
    await act(async () => split.click());
    await setShapeNumber("Верхний левый угол, px", "20");
    expect(current.shape?.cornerRadius).toEqual({ topLeft: 12.5, topRight: 50, bottomRight: 50, bottomLeft: 50 });
    await act(async () => change({ ...current, shape: { type: "ellipse" } }));
    expect(document.querySelector(trigger)).toBeNull();
    expect(document.querySelector('[aria-label="Верхний левый угол, px"]')).toBeNull();
  });

  it("keeps connection handles on triangle and arrow outlines after switching shape", async () => {
    await render({ type: "triangle" });
    const handle = (side: string) =>
      host.querySelector<HTMLElement>(
        `.react-flow__handle[data-handleid="${side}"]`,
      )!;
    expect(handle("left").style.left).toBe("25%");
    expect(handle("right").style.right).toBe("25%");
    await act(async () => change({ ...current, shape: { type: "arrow" } }));
    expect(handle("left").style.left).toBe("");
    expect(handle("top").style.left).toBe("62%");
    expect(handle("bottom").style.left).toBe("62%");
    await act(async () => change({ ...current, shape: { type: "rectangle" } }));
    expect(handle("top").style.left).toBe("");
  });

  it("preserves existing connection handles for slide editing", async () => {
    await render({ type: "rectangle" }, { presentation: true, selected: true });
    const handles = host.querySelectorAll(".react-flow__handle");
    expect(handles).toHaveLength(4);
    for (const handle of handles) {
      expect(handle.hasAttribute("data-connection-role")).toBe(false);
      expect(
        handle.matches(".source.connectable.connectablestart.connectableend"),
      ).toBe(true);
    }
  });

  it("rotates the complete shape and its local anchors without rotating the flow position", async () => {
    await render({ type: "triangle", rotation: 90 }, { selected: true });
    const card = host.querySelector<HTMLElement>(".board-artifact")!;
    expect(card.style.transform).toBe("rotate(90deg)");
    expect(
      host.querySelector<HTMLElement>(".react-flow__node")!.style.transform,
    ).not.toContain("rotate");
    const top = host.querySelector<HTMLElement>(
      '.react-flow__handle[data-handleid="top"]',
    )!;
    expect(top.style.left).toBe("50%");
    expect(top.style.top).toBe("0%");
    expect(top.classList.contains("react-flow__handle-right")).toBe(true);
    const left = host.querySelector<HTMLElement>(
      '.react-flow__handle[data-handleid="left"]',
    )!;
    expect(left.style.left).toBe("25%");
    expect(left.classList.contains("react-flow__handle-top")).toBe(true);
    expect(host.querySelector(".react-flow__resize-control")).toBeNull();
    expect(
      host.querySelector('[aria-label="Повернуть фигуру"]'),
    ).not.toBeNull();
    expect(host.querySelectorAll(".shape-transform-resize")).toHaveLength(8);
    await act(async () => setEditable(false));
    expect(host.querySelector('[aria-label="Повернуть фигуру"]')).toBeNull();
    expect(host.querySelector(".shape-transform-frame")).toBeNull();
  });

  it.each([false, true])("shows a turn control only for editable selected text on presentation=%s", async (presentation) => {
    await render({ type: "rectangle" }, { selected: true, presentation });
    const data = { kind: "text" as const, title: "", text: "Текст" };
    await act(async () => change(data));
    const handle = () => host.querySelector('[aria-label="Повернуть текст"]');
    expect(handle()?.querySelector("svg")).toBeTruthy();
    expect(host.querySelector(".board-resize-handle")).toBeTruthy();
    await act(async () => change({ ...data, rotation: 90 }));
    expect(host.querySelector<HTMLElement>(".board-artifact-text")!.style.transform).toBe("rotate(90deg)");
    expect(host.querySelector(".board-resize-handle")).toBeNull();
    expect(host.querySelectorAll(".shape-transform-resize")).toHaveLength(8);
    expect(handle()).toBeTruthy();
    await act(async () => setEditable(false));
    expect(handle()).toBeNull();
    expect(host.querySelector(".shape-transform-controls")).toBeNull();
  });

  it.each(["chart", "table"] as const)(
    "does not apply shape rotation to a %s block",
    async (view) => {
      await render({ type: "rectangle", rotation: 35 }, { selected: true });
      await act(async () =>
        change({
          title: "Результат",
          kind: "result",
          view,
          shape: { type: "rectangle", rotation: 35 },
        }),
      );
      expect(
        host.querySelector<HTMLElement>(".board-artifact")!.style.transform,
      ).toBe("");
      expect(host.querySelector('[aria-label="Повернуть фигуру"]')).toBeNull();
      expect(host.querySelector(".react-flow__resize-control")).not.toBeNull();
    },
  );

  it.each([false, true])(
    "renders a standalone arrow without exposed connection controls or a text editor on presentation=%s",
    async (presentation) => {
      await render({ type: "line", lineEnd: "arrow" }, { presentation });
      expect(host.querySelector(".board-shape-line")).not.toBeNull();
      for (const anchor of host.querySelectorAll<HTMLElement>(
        ".react-flow__handle",
      )) {
        expect(anchor.style.visibility).toBe("hidden");
        expect(anchor.style.pointerEvents).toBe("none");
        expect(anchor.classList.contains("connectable")).toBe(false);
      }
      expect(host.querySelector(".board-node-header")).toBeNull();
      expect(host.querySelector(".board-shape-text")).toBeNull();
      expect(host.querySelector("[data-editable-text]")).toBeNull();
      await doubleClick();
      expect(host.querySelector("textarea, .board-shape-editor[contenteditable]")).toBeNull();
      expect(updates).toEqual([]);
    },
  );

  it("keeps measurable legacy anchors after changing an attached shape into a line", async () => {
    await render({ type: "rectangle" });
    const original = [
      ...host.querySelectorAll<HTMLElement>(".react-flow__handle"),
    ];
    await act(async () => change({ ...current, shape: { type: "line" } }));
    const anchors = [
      ...host.querySelectorAll<HTMLElement>(".react-flow__handle"),
    ];
    expect(anchors.map((anchor) => anchor.dataset.handleid)).toEqual(
      original.map((anchor) => anchor.dataset.handleid),
    );
    for (const anchor of anchors) {
      expect(anchor.style.visibility).toBe("hidden");
      expect(anchor.style.display).not.toBe("none");
      expect(anchor.getAttribute("aria-hidden")).toBe("true");
    }
  });

  it("allows dragging before edit, then keeps typing, selection and shortcuts local", async () => {
    await render({ type: "diamond" });
    const pointer = vi.fn();
    const keyboard = vi.fn();
    const clipboard = vi.fn();
    host.addEventListener("pointerdown", pointer);
    host.addEventListener("keydown", keyboard);
    host.addEventListener("paste", clipboard);
    host
      .querySelector(".board-shape-content")!
      .dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(pointer).toHaveBeenCalledTimes(1);
    await doubleClick();
    const editor = host.querySelector<HTMLElement>(".board-shape-editor[contenteditable]")!;
    expect(editor).not.toBeNull();
    expect(document.activeElement).toBe(editor);
    expect(editor.classList.contains("nodrag")).toBe(true);
    expect(editor.classList.contains("nokey")).toBe(true);
    // Strikethrough is an inline mark only. A caret without a selection
    // must not write an unsupported property to the whole shape.
    const strike = new KeyboardEvent("keydown", {
      bubbles: true, cancelable: true, code: "KeyX", shiftKey: true, metaKey: true,
    });
    await act(async () => editor.dispatchEvent(strike));
    expect(strike.defaultPrevented).toBe(false);
    expect(updates).toEqual([]);
    await act(async () => {
      editor.textContent = "a".repeat(200001);
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(updates).toEqual([]);
    await act(async () => {
      editor.textContent = "Новый текст";
      editor.dispatchEvent(new Event("input", { bubbles: true }));
      editor.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      editor.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "Backspace" }),
      );
      editor.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          key: "z",
          ctrlKey: true,
        }),
      );
      editor.dispatchEvent(new Event("paste", { bubbles: true }));
    });
    expect(current.text).toBe("Новый текст");
    expect(updates).toEqual([{ text: "Новый текст" }]);
    expect(pointer).toHaveBeenCalledTimes(1);
    expect(keyboard).not.toHaveBeenCalled();
    expect(clipboard).not.toHaveBeenCalled();
    await act(async () =>
      editor.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "Escape" }),
      ),
    );
    expect(host.querySelector("textarea, .board-shape-editor[contenteditable]")).toBeNull();
    expect(host.querySelector(".board-shape-text")?.textContent).toBe(
      "Новый текст",
    );
  });

  it("ends editing on blur and immediately when the edit lock is lost", async () => {
    await render({ type: "ellipse" });
    await doubleClick();
    await act(async () =>
      host.querySelector<HTMLElement>(".board-shape-editor[contenteditable]")!.blur(),
    );
    expect(host.querySelector("textarea, .board-shape-editor[contenteditable]")).toBeNull();
    await doubleClick();
    await act(async () => setEditable(false));
    expect(host.querySelector("textarea, .board-shape-editor[contenteditable]")).toBeNull();
    expect(host.querySelector("[data-editable-text]")).toBeNull();
    await doubleClick();
    expect(host.querySelector("textarea, .board-shape-editor[contenteditable]")).toBeNull();
    expect(updates).toEqual([]);
  });

  it.each([{ editable: false }, { presentation: true, editable: false }])(
    "shows immutable shape text for %j",
    async (options) => {
      await render({ type: "hexagon" }, options);
      await doubleClick();
      expect(host.querySelector("textarea, .board-shape-editor[contenteditable]")).toBeNull();
      expect(host.querySelector(".board-shape-text")?.textContent).toBe(
        "Текст фигуры",
      );
      await act(async () =>
        change({
          ...current,
          text: "Из свойств",
          shape: { ...current.shape!, type: "arrow" },
        }),
      );
      expect(host.querySelector(".board-shape-text")?.textContent).toBe(
        "Из свойств",
      );
      expect(updates).toEqual([]);
    },
  );
});
