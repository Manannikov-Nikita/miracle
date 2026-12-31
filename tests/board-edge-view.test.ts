// @vitest-environment jsdom
import { act, createElement, useContext, useState, type ContextType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Position, type ReactFlowInstance } from "@xyflow/react";
import BoardFlow from "../src/client/board/BoardFlow";
import { CanvasCameraContext, createCanvasCamera } from "../src/client/board/board-chart-overview";
import BoardEdgeView, {
  type BoardEdgeViewData,
} from "../src/client/board/BoardEdgeView";
import { BoardActions } from "../src/client/board/board-actions";
import * as edgeAppearance from "../src/client/board/edge-appearance";
import type { BoardEdge } from "../src/shared/types";
import { chatWorkColor } from "../src/shared/agent-work";

const toolbarViewport = vi.hoisted(() =>
  vi.fn(() => ({ x: 0, y: 0, zoom: 1 })),
);
const zoomRead = vi.hoisted(() => vi.fn((_select: (state: unknown) => unknown) => [0, 0, 1]));
const canvasRoot = vi.hoisted(() => vi.fn<() => HTMLElement>());

vi.mock("@xyflow/react", async (original) => {
  const actual = await original<typeof import("@xyflow/react")>();
  return {
    ...actual,
    useViewport: toolbarViewport,
    useReactFlow: () => ({
      screenToFlowPosition: (point: { x: number; y: number }) => point,
      getNodes: () => [],
      getInternalNode: () => undefined,
    }),
    useStore: (select: (state: unknown) => unknown) =>
      select({ get transform() { return zoomRead(select); }, get domNode() { return canvasRoot(); }, width: 800, height: 600 }),
    useStoreApi: () => ({ getState: () => ({ transform: [0, 0, 1] }), subscribe: () => () => {} }),
  };
});

describe("inline board edge editing", () => {
  let host: HTMLDivElement;
  let root: Root;
  let changes: unknown[];
  let externalLabel: ((label: string) => void) | undefined;
  const initial: BoardEdge = {
    id: "edge",
    source: "a",
    target: "b",
    label: "Связь",
  };
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    host = document.createElement("div");
    document.body.append(host);
    const graph = document.createElement("div");
    const overlay = document.createElement("div");
    overlay.className = "react-flow__edgelabel-renderer";
    host.append(graph, overlay);
    canvasRoot.mockReturnValue(host);
    root = createRoot(graph);
    changes = [];
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  async function render(
    editable = true,
    work?: BoardEdgeViewData["work"],
    layerMove?: ContextType<typeof BoardActions>["layerMove"],
    edgeSpec = initial,
    dense = false,
  ) {
    function Harness() {
      const actions = { ...useContext(BoardActions), editable, layerMove };
      const [edge, setEdge] = useState(edgeSpec);
      const [editing, setEditing] = useState(false);
      const [selected, setSelected] = useState(true);
      externalLabel = (label) => setEdge((old) => ({ ...old, label }));
      const data: BoardEdgeViewData = {
        edge,
        editable,
        editing,
        work,
        onSelect: () => setSelected(true),
        onGeometryChange: () => {},
        onEdit: () => setEditing(true),
        onFinishEdit: () => setEditing(false),
        onClose: () => setSelected(false),
        onChange: (patch) => {
          changes.push(patch);
          setEdge((old) => ({
            ...old,
            ...patch,
            appearance: { ...old.appearance, ...patch.appearance },
          }));
        },
      };
      const svg = createElement(
        "svg",
        // A React portal still bubbles through the owning XYFlow edge.
        { className: "react-flow__edge", tabIndex: 0, onClick: () => setSelected(true) },
        createElement(BoardEdgeView, {
          id: edge.id,
          source: edge.source,
          target: edge.target,
          sourceX: 100,
          sourceY: 200,
          targetX: 600,
          targetY: 200,
          sourcePosition: Position.Right,
          targetPosition: Position.Left,
          selected,
          data,
        }),
      );
      return createElement(BoardActions.Provider, { value: actions }, svg);
    }
    await act(async () => root.render(createElement(
      CanvasCameraContext.Provider,
      { value: dense ? createCanvasCamera(1) : null },
      createElement(Harness),
    )));
  }
  async function click(label: string) {
    const button = document.querySelector<HTMLButtonElement>(
      `button[aria-label="${label}"]`,
    );
    expect(button).not.toBeNull();
    await act(async () => button!.click());
  }
  async function dismissToolbar() {
    const toolbar = host.querySelector<HTMLElement>('[role="toolbar"]')!;
    await act(async () => {
      toolbar.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
  }
  async function rightClick(selector: string) {
    const event = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 2,
    });
    await act(async () => host.querySelector(selector)!.dispatchEvent(event));
    return event.defaultPrevented;
  }
  async function fill(value: string) {
    const input = document.querySelector<HTMLInputElement>(
      'input[aria-label="Подпись стрелки"]',
    )!;
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!;
    await act(async () => {
      setter.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    return input;
  }
  async function choose(menu: string, value: string) {
    const trigger = document.querySelector<HTMLButtonElement>(
      `button[aria-label="${menu}"]`,
    )!;
    await act(async () => trigger.focus());
    await act(async () =>
      trigger.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      ),
    );
    const item = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]'),
    ].find(
      (option) =>
        (option.getAttribute("aria-label") ?? option.textContent?.trim()) ===
        value,
    );
    expect(
      item,
      `${menu}: ${value}; found ${[...document.querySelectorAll('[role="menuitemradio"]')].map((option) => option.textContent).join(", ")}`,
    ).toBeDefined();
    await act(async () => item!.click());
    // Radix restores trigger focus after its content has unmounted.
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  }
  it("opens the inline editor without changing the document and commits Enter once", async () => {
    await render();
    expect(document.querySelector("input")).toBeNull();
    await click("Изменить подпись стрелки");
    expect(changes).toEqual([]);
    const input = await fill("Причина → результат");
    await act(async () =>
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      ),
    );
    expect(changes).toEqual([{ label: "Причина → результат" }]);
    expect(document.querySelector("input")).toBeNull();
    expect(document.body.textContent).toContain("Причина → результат");
    expect(document.activeElement?.getAttribute("aria-label")).toBe(
      "Изменить подпись стрелки",
    );
  });
  it("cancels Escape without saving and leaves the canonical label intact", async () => {
    await render();
    await click("Изменить подпись стрелки");
    const input = await fill("Черновик");
    await act(async () =>
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      ),
    );
    expect(changes).toEqual([]);
    expect(document.body.textContent).toContain("Связь");
    expect(document.querySelector("input")).toBeNull();
    expect(document.activeElement?.getAttribute("aria-label")).toBe(
      "Изменить подпись стрелки",
    );
  });
  it("keeps the toolbar clear of both ends of a freshly drawn diagonal arrow", async () => {
    await render(true, undefined, undefined, {
      id: "diagonal",
      sourcePoint: { x: 200, y: 285 }, targetPoint: { x: 420, y: 200 },
      appearance: { path: "straight", endArrow: true },
    });
    const toolbar = host.querySelector<HTMLElement>(".board-edge-toolbar-anchor")!;
    const tip = host.querySelector<HTMLElement>('[aria-label="Конец стрелки"]')!;
    expect(parseFloat(tip.style.top)).toBe(200);
    expect(parseFloat(toolbar.style.top) + 42).toBeLessThanOrEqual(200 - 14);
  });

  it("tracks the panning camera only while the floating toolbar is open", async () => {
    toolbarViewport.mockClear();
    await render(false);
    expect(toolbarViewport).not.toHaveBeenCalled();
    await render(true);
    expect(toolbarViewport).toHaveBeenCalled();
    toolbarViewport.mockClear();
    await dismissToolbar();
    await act(async () => externalLabel!("Новая подпись"));
    expect(toolbarViewport).not.toHaveBeenCalled();
  });
  it("releases the zoom subscription and empty overlay after deselection", async () => {
    await render();
    await dismissToolbar();
    zoomRead.mockClear();
    canvasRoot.mockClear();
    await act(async () => externalLabel!(""));
    expect(zoomRead).not.toHaveBeenCalled();
    expect(canvasRoot).not.toHaveBeenCalled();
    expect(host.querySelector(".react-flow__edge-path")).not.toBeNull();
  });
  it("only updates ordinary labels while their scale changes and keeps exact handle zoom", async () => {
    const zoomSelector = () => {
      const [select] = zoomRead.mock.lastCall!;
      return (zoom: number) => select({ transform: [0, 0, zoom] });
    };
    await render();
    const selected = zoomSelector();
    expect(selected(0.25)).toBe(0.25);
    expect(selected(2)).toBe(2);
    zoomRead.mockClear();
    await dismissToolbar();
    const caption = zoomSelector();
    expect(caption(0.15)).toBe(caption(0.45));
    expect(caption(1)).toBe(caption(2));
    expect(caption(0.6)).not.toBe(caption(0.75));
    for (const zoom of [0.2, 0.6, 1.2]) {
      zoomRead.mockReturnValueOnce([0, 0, zoom]);
      await act(async () => externalLabel!(String(zoom)));
      const label = host.querySelector<HTMLElement>(".board-edge-label")!;
      const scale = Number(label.style.transform.match(/scale\((.+)\)/)?.[1]);
      expect(scale).toBeCloseTo(Math.min(1.75, Math.max(1, 12 / (14 * zoom))));
    }
  });
  it("computes one bend per selected edge render and skips it when the grip is hidden", async () => {
    const bend = vi.spyOn(edgeAppearance, "edgeBendPoint");
    try {
      await render();
      bend.mockClear();
      await act(async () => externalLabel!("Изменено"));
      expect(bend).toHaveBeenCalledTimes(1);
      bend.mockClear();
      await dismissToolbar();
      await act(async () => externalLabel!("Ещё одна подпись"));
      expect(bend).not.toHaveBeenCalled();
    } finally {
      bend.mockRestore();
    }
  });
  it("uses the shared label scale only for passive edges on dense boards", async () => {
    await render(true, undefined, undefined, initial, true);
    const label = () => host.querySelector<HTMLElement>(".board-edge-label")!;
    expect(label().style.transform).toContain("scale(1)");
    zoomRead.mockClear();
    await dismissToolbar();
    await act(async () => externalLabel!("Пассивная подпись"));
    expect(zoomRead).not.toHaveBeenCalled();
    expect(label().style.transform).toBe("");
    zoomRead.mockReturnValueOnce([0, 0, 0.4]);
    await act(async () => label().click());
    expect(host.querySelector<HTMLElement>(".board-edge-input")!.style.transform).toContain("scale(2.5)");
  });
  it("updates only the dense canvas label layer, once per effective scale change", async () => {
    vi.stubGlobal("ResizeObserver", class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    const nodes = Array.from({ length: 21 }, (_, i) => ({
      id: String(i), type: "artifact" as const, position: { x: 0, y: i * 40 },
      width: 100, height: 40, data: { kind: "text" as const, title: "" },
    }));
    const nodeTypes = { artifact: () => null };
    let flow: Pick<ReactFlowInstance, "setViewport"> | undefined;
    const mount = (count: number, presentation = false) => act(async () => {
      root.render(createElement(BoardFlow, {
        gestureScope: "test", presentation, nodes: nodes.slice(0, count), nodeTypes,
        width: 1000, height: 800, minZoom: 0.15,
        defaultViewport: { x: 0, y: 0, zoom: 0.4 },
        onInit: instance => { flow = instance; },
      }));
    });
    await mount(20);
    await vi.waitFor(() => expect(flow).toBeDefined());
    const canvas = host.querySelector<HTMLElement>(".react-flow")!;
    const layer = canvas.querySelector<HTMLElement>(".react-flow__edgelabel-renderer")!;
    const property = "--board-edge-label-scale";
    const zoomTo = (zoom: number) => act(async () => {
      await flow!.setViewport({ x: 0, y: 0, zoom });
    });
    expect(layer.style.getPropertyValue(property)).toBe("");
    await mount(21, true);
    await zoomTo(0.3);
    expect(layer.style.getPropertyValue(property)).toBe("");
    await mount(21);
    expect(layer.style.getPropertyValue(property)).toBe("1.75");
    const searches = vi.spyOn(canvas, "querySelector");
    const updates = vi.spyOn(layer.style, "setProperty");
    await zoomTo(0.45);
    await zoomTo(0.6);
    expect(Number(layer.style.getPropertyValue(property))).toBeCloseTo(12 / (14 * 0.6));
    await zoomTo(1);
    await zoomTo(2);
    expect(layer.style.getPropertyValue(property)).toBe("1");
    expect(canvas.style.getPropertyValue(property)).toBe("");
    expect(updates.mock.calls.filter(([name]) => name === property)).toHaveLength(2);
    expect(searches).not.toHaveBeenCalledWith(".react-flow__edgelabel-renderer");
    await mount(20);
    expect(layer.style.getPropertyValue(property)).toBe("");
  });
  it("reuses the canvas label host and locates its replacement after a remount", async () => {
    const lookup = vi.spyOn(host, "querySelector");
    const selector = ".react-flow__edgelabel-renderer";
    const searches = () => lookup.mock.calls.filter(([value]) => value === selector);
    await render();
    expect(searches()).toHaveLength(1);
    await act(async () => externalLabel!("Изменено"));
    expect(searches()).toHaveLength(1);
    const next = document.createElement("div");
    next.className = selector.slice(1);
    host.lastElementChild!.replaceWith(next);
    await act(async () => externalLabel!("Ещё одна подпись"));
    expect(searches()).toHaveLength(2);
    expect(next.textContent).toContain("Ещё одна подпись");
  });
  it("does not save unchanged text on blur", async () => {
    await render();
    await click("Изменить подпись стрелки");
    await act(async () =>
      document.querySelector<HTMLInputElement>("input")!.blur(),
    );
    expect(changes).toEqual([]);
  });
  it("commits changed text on blur without stealing focus from the next control", async () => {
    await render();
    await click("Изменить подпись стрелки");
    await fill("Новая подпись");
    const nextControl = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Форма линии"]',
    )!;
    await act(async () => nextControl.focus());
    expect(changes).toEqual([{ label: "Новая подпись" }]);
    expect(document.activeElement).toBe(nextControl);
  });
  it("does not overwrite a remote label with a stale draft", async () => {
    await render();
    await click("Изменить подпись стрелки");
    await fill("Старый черновик");
    await act(async () => externalLabel!("Новая удалённая подпись"));
    const input = document.querySelector<HTMLInputElement>("input");
    if (input) await act(async () => input.blur());
    expect(changes).toEqual([]);
    expect(document.body.textContent).toContain("Новая удалённая подпись");
  });
  it.each([".react-flow__edge-interaction", ".board-edge-label"])(
    "selects and reorders an edge from the context menu on %s",
    async (selector) => {
      const move = vi.fn();
      await render(true, undefined, (kind, id, direction) =>
        kind === "edge" && id === initial.id && direction === "up" ? move : undefined,
      );
      await dismissToolbar();
      expect(await rightClick(selector)).toBe(true);
      expect(host.querySelector('[role="toolbar"]')).not.toBeNull();
      expect(host.querySelector(".board-edge-input")).toBeNull();
      const items = document.querySelectorAll<HTMLElement>('[role="menuitem"]');
      expect(items).toHaveLength(1);
      const [up] = items;
      expect(up.textContent).toContain("На слой вперёд");
      await act(async () => up.click());
      await act(async () => new Promise(resolve => setTimeout(resolve, 0)));
      expect(move).toHaveBeenCalledOnce();
      expect(document.activeElement).toBe(
        host.querySelector(selector)!.closest("button, .react-flow__edge"),
      );
      expect(changes).toEqual([]);
    },
  );
  it("selects a lone edge without opening an empty menu", async () => {
    await render(true, undefined, () => undefined);
    await dismissToolbar();
    expect(await rightClick(".react-flow__edge-interaction")).toBe(true);
    expect(host.querySelector('[role="toolbar"]')).not.toBeNull();
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(changes).toEqual([]);
  });
  it("preserves native context menus while editing an edge label", async () => {
    await render(true, undefined, () => vi.fn());
    await click("Изменить подпись стрелки");
    expect(await rightClick(".board-edge-input")).toBe(false);
    expect(document.querySelector('[role="menu"]')).toBeNull();
  });
  it("keeps read-only edges free of mutation controls", async () => {
    await render(false, undefined, () => vi.fn());
    expect(await rightClick(".react-flow__edge-interaction")).toBe(false);
    expect(await rightClick(".board-edge-label")).toBe(false);
    expect(
      document.querySelector('button[aria-label="Изменить подпись стрелки"]'),
    ).toBeNull();
    expect(
      document.querySelector('button[aria-label="Удалить стрелку"]'),
    ).toBeNull();
    expect(document.querySelector("input")).toBeNull();
    expect(document.body.textContent).toContain("Связь");
  });
  it("colors the path and arrowhead by parent chat and preserves the helper name and hitbox", async () => {
    const work = {
      target: { kind: "board-edge", boardId: "board", id: "edge" },
      turnId: "turn",
      chatId: "chat",
      startedAt: "now",
      worker: { id: "worker", name: "Связи", color: 2 },
    } as const;
    const stroke = () =>
      host.querySelector<SVGPathElement>(".react-flow__edge-path")!.style
        .stroke;
    await render(false);
    const original = stroke();
    await render(false, work);
    expect(stroke()).not.toBe(original);
    const marker = host.querySelector<SVGPathElement>("marker path")!;
    expect(marker.getAttribute("fill")).toBe(chatWorkColor(work.chatId));
    const emblem = document.querySelector<SVGElement>(".board-edge-agent-indicator .agent-emblem")!;
    expect(stroke()).toBe(emblem.style.color);
    expect(host.querySelectorAll(".react-flow__edge-path")).toHaveLength(1);
    expect(
      host
        .querySelector(".react-flow__edge-interaction")
        ?.getAttribute("stroke-width"),
    ).toBe("20");
    expect(
      document.querySelector(".board-edge-agent-indicator")?.textContent,
    ).toContain("Связи");
    expect(document.querySelector(".board-edge-agent-indicator .agent-work-indicator.compact"))
      .not.toBeNull();
    expect(document.querySelector(".board-edge-agent-indicator .agent-work-name")).toBeNull();
  });
  it("keeps attached endpoints keyboard-accessible without painting over the arrow", async () => {
    await render();
    expect(document.querySelectorAll("button.board-edge-endpoint[data-attached]")).toHaveLength(2);
  });
  it("covers the round line cap inside the arrowhead even at maximum width", async () => {
    await render();
    const checkTip = () => {
      const marker = host.querySelector("marker")!;
      const line = host.querySelector<SVGPathElement>(".react-flow__edge-path")!;
      const scale = Number(marker.getAttribute("markerWidth")) / 8;
      const inset = (8 - Number(marker.getAttribute("refX"))) * scale;
      // Distance from the cap center to either sloping side of the 8 × 8 triangle.
      expect(inset / Math.sqrt(5)).toBeGreaterThan(Number(line.style.strokeWidth) / 2);
    };
    checkTip();
    await choose("Толщина линии", "3 px");
    checkTip();
  });
  it("changes visible line styling and arrowheads from the floating menus", async () => {
    await render();
    expect(host.querySelector('[aria-label="Удалить стрелку"]')).toBeNull();
    expect(host.querySelector('.board-edge-toolbar > .board-edge-toolbar-separator:last-child')).toBeNull();
    const path = () =>
      host.querySelector<SVGPathElement>(".react-flow__edge-path")!;
    expect(path().style.strokeWidth).toBe("1.5");
    expect(path().hasAttribute("marker-start")).toBe(false);
    expect(path().getAttribute("marker-end")).toMatch(
      /^url\(#board-edge-arrow-/,
    );
    await choose("Форма линии", "Угловая");
    expect(changes).toEqual([]);
    await choose("Тип линии", "Пунктирная");
    expect(path().style.strokeDasharray).toBe("6 4.5");
    await choose("Толщина линии", "3 px");
    expect(path().style.strokeWidth).toBe("3");
    expect(path().style.strokeDasharray).toBe("12 9");
    await click("Цвет линии");
    await click("Базовый цвет #3B82F6");
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(path().style.stroke).toBe("rgb(59, 130, 246)");
    expect(host.querySelector("marker path")?.getAttribute("fill")).toBe(
      "#3b82f6",
    );
    await click("Закрыть выбор цвета");
    await act(async () => new Promise(resolve => setTimeout(resolve, 0)));
    await choose("Наконечники", "С двух сторон");
    expect(path().getAttribute("marker-start")).toBe(
      path().getAttribute("marker-end"),
    );
    await choose("Форма линии", "Прямая");
    expect(path().getAttribute("d")).toBe("M 100,200L 600,200");
    expect(changes).toHaveLength(5);
    await dismissToolbar();
    expect(document.querySelector('[role="toolbar"]')).toBeNull();
    expect(changes).toHaveLength(5);
  });
});
