// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  createElement,
  useContext,
  type ContextType,
  type ReactElement,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import { getGridApi } from "ag-grid-community";
import { getResultRows } from "../src/client/api";
import { setMemoryPressure } from "../src/client/memory-pressure";
import { type ReactFlowInstance } from "@xyflow/react";
import {
  BoardChartOverviewContext,
  isLargeChartBoard,
} from "../src/client/board/board-chart-overview";
import BoardFlow from "../src/client/board/BoardFlow";
import ArtifactNode, {
  BoardActions,
  type ArtifactFlowNode,
} from "../src/client/board/ArtifactNode";
import type { BoardNodeData } from "../src/shared/types";
import type { VisualTableRow } from "../src/shared/visual-table";

// Keep ArtifactNode, ResultView and XYFlow's native wheel handling real.
// Fail the drawing step only for the error-detail scrolling case.
const failure = vi.hoisted(() => ({ stage: "" }));
const resultRenders = vi.hoisted(() => vi.fn());
vi.mock("../src/client/board/ResultView", async (load) => {
  const actual = await load<typeof import("../src/client/board/ResultView")>();
  return {
    ...actual,
    default: (props: Parameters<typeof actual.default>[0]) => {
      resultRenders(props.nodeId, useContext(BoardChartOverviewContext));
      return createElement(actual.default, props);
    },
  };
});
vi.mock("../src/client/api", () => {
  const snapshot = async () => ({
    result: {
      id: "17574ac4-d77b-4901-bf1a-b9d284011b46",
      columns: [
        { id: "x", name: "X", type: "String" },
        { id: "y", name: "Y", type: "UInt64" },
      ],
      rowCount: 2,
      byteCount: 32,
      createdAt: "2026-11-01T00:00:00Z",
      source: { connectionId: "source", sql: "select x, y" },
    },
    rows: [
      ["A", 10],
      ["B", 20],
    ],
    offset: 0,
    total: 2,
  });
  const load = (stage: string) => {
    if (failure.stage === stage)
      return Promise.reject(new Error("Snapshot unavailable\n".repeat(100)));
    return snapshot();
  };
  return {
    getResultRows: vi.fn(() => load("snapshot")),
    api: () => load("data"),
    evaluateVisualTable: async () => ({
      columns: [],
      rows: [],
      summaries: {},
      sourceRowCount: 2,
      totalRowCount: 2,
      offset: 0,
      limit: 500,
      sql: "SELECT 1",
      parameters: [],
      elapsedMs: 1,
    }),
  };
});
vi.mock(
  "../src/client/board/chart-kit/cartesian-geometry",
  async (original) => {
    const geometry =
      await original<
        typeof import("../src/client/board/chart-kit/cartesian-geometry")
      >();
    return {
      ...geometry,
      cartesianGeometry: (
        ...args: Parameters<typeof geometry.cartesianGeometry>
      ) => {
        if (failure.stage === "renderer")
          throw new Error("Renderer failed\n".repeat(100));
        return geometry.cartesianGeometry(...args);
      },
    };
  },
);

const nodeTypes = { artifact: ArtifactNode };
const chart: BoardNodeData = {
  kind: "result",
  title: "Chart",
  resultSetId: "17574ac4-d77b-4901-bf1a-b9d284011b46",
  view: "chart",
  chart: { kind: "bar", x: "x", y: ["y"], legend: true },
};
const groupedChart: BoardNodeData = {
  ...chart,
  chart: { ...chart.chart!, series: "x" },
};

describe("board trackpad scrolling", () => {
  let host: HTMLDivElement;
  let root: Root;
  let flow: ReactFlowInstance<ArtifactFlowNode>;

  beforeEach(() => {
    failure.stage = "";
    vi.mocked(getResultRows).mockClear();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    // CodeMirror measures Markdown text on the next animation frame. jsdom has no layout.
    Object.defineProperties(Range.prototype, {
      getClientRects: { configurable: true, value: () => [] },
      getBoundingClientRect: { configurable: true, value: () => new DOMRect() },
    });
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 1000,
      bottom: 800,
      width: 1000,
      height: 800,
      toJSON() {},
    });
    Object.defineProperty(HTMLElement.prototype, "scrollTo", {
      configurable: true,
      value() {},
    });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    setMemoryPressure(false);
    vi.useRealTimers();
    host.remove();
    Reflect.deleteProperty(Range.prototype, "getClientRects");
    Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function render(
    data: BoardNodeData,
    gestureScope = "board",
    extras: ArtifactFlowNode[] = [],
    selected = false,
    {
      largeChartBoard = false,
      zoom = 1,
      actions,
    }: {
      largeChartBoard?: boolean;
      zoom?: number;
      actions?: ContextType<typeof BoardActions>;
    } = {},
  ) {
    if (data.view === "table") await import("../src/client/board/SqlTableView");
    const withActions = (board: ReactElement) => actions
      ? createElement(BoardActions.Provider, { value: actions }, board)
      : board;
    await act(async () =>
      root.render(withActions(
        createElement(BoardFlow, {
          gestureScope,
          largeChartBoard,
          defaultViewport: { x: 0, y: 0, zoom },
          width: 1000,
          height: 800,
          nodeTypes,
          nodes: [
            {
              id: "block",
              type: "artifact",
              position: { x: 0, y: 0 },
              width: 400,
              height: 300,
              data,
              selected,
            },
            ...extras,
          ],
          panOnScroll: true,
          panOnDrag: [1, 2],
          zoomOnDoubleClick: false,
          onInit(instance) {
            flow = instance;
          },
        }),
      )),
    );
  }
  function installVisibilityObserver() {
    const watched = new Set<Element>();
    let callback: IntersectionObserverCallback;
    const disconnect = vi.fn();
    const makeObserver = vi.fn(function (
      this: Partial<IntersectionObserver>,
      handle: IntersectionObserverCallback,
    ) {
      callback = handle;
      this.observe = (element) => {
        watched.add(element);
      };
      this.unobserve = (element) => {
        watched.delete(element);
      };
      this.disconnect = disconnect;
    });
    vi.stubGlobal("IntersectionObserver", makeObserver);
    const notify = (target: Element, isIntersecting: boolean) => {
      expect(watched.has(target)).toBe(true);
      callback(
        [{ target, isIntersecting } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
    };
    return { watched, makeObserver, disconnect, notify };
  }
  it("shares the chart fill with its captions and removes it when returning to the board theme", async () => {
    const spec = chart.chart!;
    const card = () => host.querySelector<HTMLElement>("article")!;
    const plot = () => card().querySelector<HTMLElement>(".bk-chart")!;
    await render({
      ...chart,
      subtitle: "Units",
      chart: { ...spec, surface: { mode: "solid", color: "#ffffee", radius: 24, padding: 12 } },
    });
    expect(card().style.backgroundColor).toBe("rgb(255, 255, 238)");
    expect(card().hasAttribute("data-board-surface")).toBe(false);
    expect(card().style.borderRadius).toBe("24px");
    expect(card().style.getPropertyValue("--board-text")).toBe("#20252b");
    expect(card().style.getPropertyValue("--board-muted")).toBe("#475569");
    expect(card().querySelector(".board-card-captions p")?.textContent).toBe("Units");
    expect(plot().style.backgroundColor).toBe("");
    expect(plot().style.borderRadius).toBe("");
    expect(plot().style.padding).toBe("12px");
    await render({
      ...chart,
      chart: {
        ...spec,
        surface: { mode: "auto" },
        customPalette: { id: "dark", name: "Dark", colors: ["#27292d"] },
      },
    });
    expect(card().style.backgroundColor).toBe("rgb(255, 255, 255)");
    expect(plot().style.getPropertyValue("--bk-surface")).toBe("#ffffff");
    await render({
      ...chart,
      chart: {
        ...spec,
        surface: { mode: "auto" },
        seriesColors: { '["y",null,null]': "#27292d" },
      },
    });
    expect(card().style.backgroundColor).toBe("");
    expect(card().hasAttribute("data-board-surface")).toBe(true);
    expect(card().style.borderRadius).toBe("");
    expect(card().style.getPropertyValue("--board-text")).toBe("");
    expect(plot().style.padding).toBe("");
  });

  it("keeps table captions aligned with the first column as the surface padding changes", async () => {
    const inset = () => host.querySelector<HTMLElement>(".board-card-heading")!.style.getPropertyValue("--table-inset-left");
    await render({ kind: "table", title: "Catalog" });
    expect(host.querySelector("article[data-board-surface]")).not.toBeNull();
    expect(inset()).toBe("0px");
    await render({ kind: "result", title: "Catalog", tablePadding: 12 });
    expect(inset()).toBe("12px");
    await render({
      kind: "result", title: "", subtitle: "Units", view: "table",
      tablePadding: { left: 32, right: 12, top: 18, bottom: 6 },
    });
    expect(inset()).toBe("32px");
    expect(host.querySelector<HTMLElement>(".board-node-body")!.style.padding).toBe("18px 12px 6px 32px");
    await render({ ...chart, tablePadding: 32 });
    expect(inset()).toBe("");
  });

  it("renders editable captions in the drag handle of chart and table cards, including legacy SQL tables", async () => {
    for (const variant of [
      { kind: "result", view: "chart" },
      { kind: "result", view: "custom" },
      { kind: "result", view: "table" },
      { kind: "result" },
      { kind: "table" },
    ] as const) {
      await render({
        title: "Catalog",
        ...variant,
        subtitle: "Five categories",
        titleFontSize: 26,
        subtitleFontSize: 14,
        titleColor: "#012345",
        subtitleColor: "#abcdef",
      });
      const header = host.querySelector<HTMLElement>(
        "article .board-node-header",
      )!;
      expect(header.querySelector("h3")?.textContent).toBe("Catalog");
      expect(header.querySelector("p")?.textContent).toBe("Five categories");
      expect(header.querySelector("h3")?.style.color).toBe("rgb(1, 35, 69)");
      expect(header.querySelector("p")?.style.color).toBe("rgb(171, 205, 239)");
      expect(header.style.getPropertyValue("--card-title-size")).toBe("26px");
      expect(header.style.getPropertyValue("--card-subtitle-size")).toBe(
        "14px",
      );
      expect(header.querySelector("button")).toBeNull();
    }
    await render(chart);
    expect(host.querySelector(".board-card-captions p")).toBeNull();
    await render({ ...chart, title: "", subtitle: " " });
    expect(host.querySelector("article header")).toBeNull();
    expect(host.querySelector("article[data-captionless-chart] > .board-node-body.nodrag")).toBeNull();
    expect(host.querySelector("article")?.getAttribute("aria-label")).toBe("График");
    for (const kind of ["table", "result"] as const) {
      await render({ kind, title: " ", subtitle: "  " });
      expect(host.querySelector("article")?.getAttribute("aria-label")).toBe(
        "Таблица",
      );
      expect(host.querySelector("article header")).toBeNull();
      expect(
        host.querySelector("article[data-captionless-table]"),
      ).not.toBeNull();

      await render({ kind, title: "", subtitle: "Только подзаголовок" });
      expect(host.querySelector("article header h3")).toBeNull();
      expect(host.querySelector("article header p")?.textContent).toBe(
        "Только подзаголовок",
      );
    }
    await render({ kind: "markdown", title: "Article" });
    expect(host.querySelector("article[data-board-surface]")).not.toBeNull();
    const markdownInset = () => host.querySelector<HTMLElement>("article")!.style.getPropertyValue("--markdown-inset");
    expect(markdownInset()).toBe("4px 18px 18px 18px");
    await render({ kind: "markdown", title: "Article", textStyle: {
      padding: { left: 6, right: 12, top: 3, bottom: 1 },
    } });
    expect(markdownInset()).toBe("3px 12px 1px 6px");
    expect(host.querySelector(".board-card-captions")).toBeNull();
    expect(host.querySelector(".board-node-toolbar button")).not.toBeNull();
  });
  it("loads only nearby canvas charts, keeps their legend state on return and shares an observer", async () => {
    const observer = installVisibilityObserver();
    await render(groupedChart, "board", [
      {
        id: "far",
        type: "artifact",
        position: { x: 6000, y: 5000 },
        width: 400,
        height: 300,
        data: groupedChart,
      },
    ]);
    const bodies = host.querySelectorAll<HTMLElement>("[data-canvas-chart]");
    expect(bodies).toHaveLength(2);
    expect(observer.makeObserver).toHaveBeenCalledTimes(1);
    expect(observer.makeObserver).toHaveBeenCalledWith(expect.any(Function), {
      root: host.querySelector(".react-flow"),
      rootMargin: "200px",
    });
    expect(getResultRows).not.toHaveBeenCalled();
    expect(host.querySelector("article[aria-label=Chart]")).not.toBeNull();
    await act(async () => {
      observer.notify(bodies[0], true);
      observer.notify(bodies[1], false);
    });
    const buttons =
      bodies[0].querySelectorAll<HTMLButtonElement>(".bk-legend button");
    expect([...buttons].map((button) => button.textContent)).toEqual(["A", "B"]);
    const legend = buttons[0];
    expect(legend.getAttribute("aria-pressed")).toBe("true");
    expect(bodies[1].querySelector(".board-chart")).toBeNull();
    await act(async () => legend.click());
    await act(async () => {
      observer.notify(bodies[0], false);
      observer.notify(bodies[1], true);
    });
    expect(getResultRows).toHaveBeenCalledTimes(2);
    expect(bodies[0].hasAttribute("data-chart-away")).toBe(true);
    await act(async () => observer.notify(bodies[0], true));
    expect(bodies[0].querySelector(".bk-legend button")).toBe(legend);
    expect(legend.getAttribute("aria-pressed")).toBe("false");
    expect(bodies[0].hasAttribute("data-chart-away")).toBe(false);
    expect(getResultRows).toHaveBeenCalledTimes(2);
    await act(async () => root.render(null));
    expect(observer.watched.size).toBe(0);
    expect(observer.disconnect).toHaveBeenCalledOnce();
  });

  it.each([false, true])("reclaims only offscreen chart plots on a budget (pressure %s)", async low => {
    const observer = installVisibilityObserver();
    await render(groupedChart);
    const body = host.querySelector<HTMLElement>("[data-canvas-chart]")!;
    await act(async () => observer.notify(body, true));
    expect(body.querySelector(".board-chart")).not.toBeNull();
    const size = body.querySelectorAll("*").length;
    vi.useFakeTimers();
    await act(async () => setMemoryPressure(low));
    await act(async () => observer.notify(body, false));
    await act(async () => vi.advanceTimersByTimeAsync(low ? 499 : 11999));
    expect(body.querySelector(".board-chart")).not.toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(body.querySelector(".board-chart")).toBeNull();
    expect(body.querySelectorAll("*").length).toBeLessThan(size);
    await act(async () => observer.notify(body, true));
    expect(body.querySelector(".board-chart")).not.toBeNull();
  });
  const noop = () => {};
  const editableActions = {
    boardId: "board",
    editable: true,
    update: noop,
    remove: noop,
    openSource: noop,
    inspect: noop,
    metadata: noop,
    resizeStart: noop,
    resize: noop,
  };
  it("reveals note actions without compositing an opacity animation over the text", async () => {
    const style = document.head.appendChild(document.createElement("style"));
    style.textContent = readFileSync("src/client/board/board.css", "utf8");
    try {
      const note = { kind: "note", title: "Test", text: "Observation" } as const;
      const renderNote = (selected: boolean) =>
        render(note, "board", [], selected, { actions: editableActions });
      await renderNote(false);
      const actions = host.querySelector<HTMLElement>(".board-node-toolbar")!;
      const button = actions.querySelector("button")!;
      // jsdom caches :focus-within until the next DOM mutation.
      await act(async () => button.focus());
      expect(document.activeElement).toBe(button);
      expect(getComputedStyle(actions).transition).toBe("none");
      expect(getComputedStyle(actions).opacity).toBe("1");
      await act(async () => button.blur());
      await renderNote(true);
      expect(getComputedStyle(actions).opacity).toBe("1");
      await renderNote(false);
      expect(getComputedStyle(actions).opacity).toBe("0");
      expect(getComputedStyle(actions).transition).toBe("none");
    } finally {
      style.remove();
    }
  });
  it("preserves the note input while deferring its font measurement until the first visit", async () => {
    const observer = installVisibilityObserver();
    const note = { kind: "note", title: "Test", text: "Observation" } as const;
    await render(note);
    const input = host.querySelector<HTMLElement>(".board-note-text")!;
    expect(input.textContent).toBe("Observation");
    expect(host.querySelector(".board-note-measure")).toBeNull();
    const body = host.querySelector<HTMLElement>(".board-node-body")!;
    await act(async () => observer.notify(body, true));
    expect(host.querySelector(".board-note-text")).toBe(input);
    expect(host.querySelector(".board-note-measure")).not.toBeNull();
  });

  it("initializes a moving board's editor only at its final visible position or on selection", async () => {
    const observer = installVisibilityObserver();
    const markdown = { kind: "markdown", title: "Report", text: "# Current" } as const;
    await render(markdown);
    const body = host.querySelector<HTMLElement>(".board-node-body")!;
    const viewport = body.closest(".react-flow__viewport")!;
    viewport.classList.add("board-camera-moving");
    await act(async () => observer.notify(body, true));
    expect(body.querySelector(".cm-editor")).toBeNull();
    await act(async () => viewport.classList.remove("board-camera-moving"));
    // The tab became hidden before the final intersection check.
    await act(async () => observer.notify(body, false));
    expect(body.querySelector(".cm-editor")).toBeNull();
    viewport.classList.add("board-camera-moving");
    await act(async () => observer.notify(body, true));
    await render(markdown, "board", [], true);
    const editor = body.querySelector(".cm-editor");
    expect(editor).not.toBeNull();
    await act(async () => viewport.classList.remove("board-camera-moving"));
    await render(markdown);
    expect(body.querySelector(".cm-editor")).toBe(editor);
    expect(observer.watched.has(body)).toBe(false);
  });

  it("drops a pending editor visit when its canvas unmounts mid-gesture", async () => {
    const observer = installVisibilityObserver();
    await render({ kind: "markdown", title: "Closing tab", text: "# Current" });
    const body = host.querySelector<HTMLElement>(".board-node-body")!;
    const viewport = body.closest(".react-flow__viewport")!;
    viewport.classList.add("board-camera-moving");
    await act(async () => observer.notify(body, true));
    await act(async () => root.render(null));
    expect(observer.watched.size).toBe(0);
    await act(async () => viewport.classList.remove("board-camera-moving"));
    expect(observer.watched.size).toBe(0);
  });

  it("opens an unvisited selection immediately and keeps its data after deselection", async () => {
    installVisibilityObserver();
    await render(groupedChart);
    expect(getResultRows).not.toHaveBeenCalled();
    await render(groupedChart, "board", [], true);
    expect(host.querySelector(".bk-legend")).not.toBeNull();
    await render(groupedChart);
    expect(host.querySelector(".bk-legend")).not.toBeNull();
    expect(getResultRows).toHaveBeenCalledOnce();
    await render({ ...groupedChart, view: "table" });
    expect(host.querySelector(".ag-root-wrapper")).not.toBeNull();
    expect(vi.mocked(getResultRows).mock.calls.map(call => call[2])).toEqual([0,200]);
  });

  it("defers unvisited tables, preserves their grid, and reads a new snapshot when a visited card changes", async () => {
    const observer = installVisibilityObserver();
    const table = { ...chart, view: "table" as const };
    await render(table);
    const body = host.querySelector<HTMLElement>(".board-node-body")!;
    expect(getResultRows).not.toHaveBeenCalled();
    await act(async () => observer.notify(body, false));
    expect(host.querySelector(".ag-root-wrapper")).toBeNull();
    await act(async () => observer.notify(body, true));
    const grid = host.querySelector(".ag-root-wrapper");
    expect(grid).not.toBeNull();
    expect(observer.watched.has(body)).toBe(false);
    await render({ ...table, title: "Renamed" });
    expect(host.querySelector(".ag-root-wrapper")).toBe(grid);
    expect(getResultRows).toHaveBeenCalledOnce();
    await render({ ...table, resultSetId: "replacement" });
    expect(getResultRows).toHaveBeenCalledWith("replacement", 0, 200);
  });

  it("opens a selected distant table and retains its snapshot when switched to a chart", async () => {
    installVisibilityObserver();
    await render({ ...groupedChart, view: "table" }, "board", [], true);
    expect(host.querySelector(".ag-root-wrapper")).not.toBeNull();
    await render(groupedChart);
    expect(host.querySelector(".bk-legend")).not.toBeNull();
    expect(getResultRows).toHaveBeenCalledOnce();
  });

  it("uses the rendered table for its resize limits and bottom-border height fit", async () => {
    const fitTableHeight = vi.fn();
    const resizeStart = vi.fn();
    const actions = { ...editableActions, resizeStart, fitTableHeight };
    await render(
      { ...chart, view: "table" },
      "board",
      [],
      true,
      { actions },
    );
    const gridHost = host.querySelector<HTMLElement>(".sql-table-grid")!;
    const grid = getGridApi(
      gridHost.querySelector<HTMLElement>(".ag-root-wrapper")!,
    )!;
    // jsdom has no layout. The grid's row model still tracks every row,
    // including the ones beyond the card's current 300 px viewport.
    Object.defineProperties(gridHost.closest("article")!, {
      offsetWidth: { value: 400 },
      offsetHeight: { value: 300 },
    });
    Object.defineProperty(gridHost, "offsetWidth", { value: 400 });
    Object.defineProperty(gridHost.closest(".board-sql-table")!, "offsetHeight", {
      value: 300,
    });
    Object.defineProperty(gridHost.querySelector(".ag-header")!, "offsetHeight", {
      value: 36,
    });
    const rows: VisualTableRow[] = Array.from({ length: 20 }, (_, i) => ({
      id: `row-${i}`,
      values: { x: `Row ${i + 1}`, y: i },
    }));
    await act(async () => {
      grid.setGridOption("rowData", rows);
      grid.applyColumnState({
        state: [
          { colId: "x", width: 240, flex: null },
          { colId: "y", width: 260, flex: null },
        ],
      });
    });
    await act(async () => {
      const handle = host.querySelector(
        ".react-flow__resize-control.handle.bottom.right",
      )!;
      for (const [target, type] of [
        [handle, "mousedown"],
        [window, "mouseup"],
      ] as const) {
        const event = new MouseEvent(type, { bubbles: true });
        // D3 installs mouse capture on the event's view during the resize.
        Object.defineProperty(event, "view", { value: window });
        target.dispatchEvent(event);
      }
    });
    expect(resizeStart).toHaveBeenCalledExactlyOnceWith(
      "block",
      { top: false, left: false, bottom: true, right: true },
      expect.any(Object),
      { width: 500, height: 636 },
    );

    async function doubleClick(selector: string) {
      const event = new MouseEvent("dblclick", { bubbles: true, cancelable: true });
      await act(async () => host.querySelector(selector)!.dispatchEvent(event));
    }

    await doubleClick(".react-flow__resize-control.line.right");
    expect(fitTableHeight).not.toHaveBeenCalled();
    await doubleClick(".react-flow__resize-control.line.bottom");
    expect(fitTableHeight).toHaveBeenCalledExactlyOnceWith("block", 636);
  });

  it("counts only native chart results for the board overview threshold", () => {
    const nodes = Array.from({ length: 20 }, (_, i) => ({
      id: String(i),
      type: "artifact" as const,
      position: { x: 0, y: i * 400 },
      data: chart,
    }));
    expect(
      isLargeChartBoard([
        ...nodes,
        { ...nodes[0], data: { ...chart, view: "table" } },
        { ...nodes[0], data: { ...chart, view: "custom" } },
        { ...nodes[0], data: { ...chart, resultSetId: undefined } },
        { ...nodes[0], data: { kind: "text", title: "Заметка" } },
      ]),
    ).toBe(false);
    expect(isLargeChartBoard([...nodes, { ...nodes[0], id: "21" }])).toBe(true);
  });
  it("starts at saved overview zoom, waits for fresh intersections on zoom-in and retains detail across pans", async () => {
    const observed = installVisibilityObserver();
    resultRenders.mockClear();
    const other: ArtifactFlowNode = {
      id: "far",
      type: "artifact",
      position: { x: 4000, y: 4000 },
      width: 400,
      height: 300,
      data: chart,
    };
    await render(chart, "dense", [other], true, {
      largeChartBoard: true,
      zoom: 0.4,
    });
    const [near, far] = [
      ...host.querySelectorAll<HTMLElement>("[data-canvas-chart]"),
    ];
    const mode = (body: Element) =>
      body.closest("article")!.hasAttribute("data-chart-overview");
    expect(mode(near)).toBe(true);
    expect(
      resultRenders.mock.calls
        .filter(([id]) => id === "block")
        .every(([, overview]) => overview === true),
    ).toBe(true);
    await act(async () => {
      observed.notify(near, true);
      observed.notify(far, true);
    });
    expect(mode(far)).toBe(true);
    const zoom = async (z: number) => {
      await act(async () => {
        await flow.setViewport({ x: 0, y: 0, zoom: z });
      });
    };
    await zoom(0.53);
    expect(mode(near)).toBe(true);
    await zoom(0.56);
    expect(mode(near)).toBe(true);
    expect(mode(far)).toBe(true);
    await act(async () => {
      observed.notify(near, true);
      observed.notify(far, false);
    });
    expect(mode(near)).toBe(false);
    expect(mode(far)).toBe(true);
    await act(async () => {
      observed.notify(near, false);
      observed.notify(far, true);
    });
    expect(mode(far)).toBe(false);
    expect(mode(near)).toBe(false);
    await zoom(0.47);
    expect(mode(near)).toBe(false);
    await zoom(0.45);
    expect(mode(near)).toBe(true);
    expect(mode(far)).toBe(true);
    expect(getResultRows).toHaveBeenCalledTimes(2);
    await render(chart, "sparse", [], true, { zoom: 0.3 });
    expect(mode(host.querySelector("[data-canvas-chart]")!)).toBe(false);
  });
  async function wheel(
    selector: string,
    deltaX: number,
    deltaY: number,
    ctrlKey = false,
  ) {
    const target = host.querySelector(selector);
    expect(target).not.toBeNull();
    const event = new WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      deltaX,
      deltaY,
      ctrlKey,
    });
    await act(async () => {
      target!.dispatchEvent(event);
    });
    return event;
  }

  it("continues vertical and diagonal board scrolling when the pointer crosses a chart", async () => {
    await render(chart);
    await wheel(".react-flow__pane", 0, 40);
    expect(flow.getViewport()).toEqual({ x: 0, y: -20, zoom: 1 });
    await wheel(".board-chart svg[role=img]", 0, 60);
    expect(flow.getViewport()).toEqual({ x: 0, y: -50, zoom: 1 });
    await wheel(".board-chart svg[role=img]", 40, -20);
    expect(flow.getViewport()).toEqual({ x: -20, y: -40, zoom: 1 });
  });

  it("promotes the moving viewport only for the duration of a canvas gesture", async () => {
    await render(chart);
    const viewport = host.querySelector(".react-flow__viewport")!;
    expect(viewport.classList.contains("board-camera-moving")).toBe(false);
    await wheel(".react-flow__pane", 0, 40);
    expect(viewport.classList.contains("board-camera-moving")).toBe(true);
    await vi.waitFor(() => expect(viewport.classList.contains("board-camera-moving")).toBe(false));
    expect(flow.getViewport().y).toBeLessThan(0);
  });

  it("uses a high-resolution grid for enlarged macOS board cards without replacing the table", async () => {
    const style = document.head.appendChild(document.createElement("style"));
    style.textContent = ["board", "sql-table"]
      .map((file) => readFileSync(`src/client/board/${file}.css`, "utf8"))
      .join("\n");
    const root = document.documentElement;
    try {
      await render({ ...chart, view: "table" }, "board", [], true, { zoom: 2 });
      const grid = host.querySelector<HTMLElement>(".ag-root-wrapper")!;
      const viewport = host.querySelector<HTMLElement>(".react-flow__viewport")!;
      viewport.classList.add("board-camera-moving");
      expect(getComputedStyle(viewport).willChange).toBe("transform");
      expect(getComputedStyle(grid).transform).not.toBe("scale(0.5)");
      root.dataset.miracleMacos = "Test";
      expect(getComputedStyle(viewport).willChange).not.toBe("transform");
      viewport.classList.remove("board-camera-moving");
      expect(getComputedStyle(grid).transform).toBe("scale(0.5)");
      for (const zoom of [1, 1.5]) {
        await act(async () => { await flow.setViewport({ x: 0, y: 0, zoom }); });
        // XYFlow defers onMoveEnd while a wheel gesture may still continue.
        await vi.waitFor(() =>
          expect(getComputedStyle(grid).transform).toBe(zoom > 1 ? "scale(0.5)" : "none"),
        );
        expect(host.querySelector(".ag-root-wrapper")).toBe(grid);
      }
    } finally {
      delete root.dataset.miracleMacos;
      style.remove();
    }
  });

  it("allows trackpad pinch zoom over a chart", async () => {
    await render(chart);
    resultRenders.mockClear();
    await wheel(".board-chart svg[role=img]", 0, -20, true);
    expect(flow.getViewport().zoom).toBeGreaterThan(1);
    expect(resultRenders).not.toHaveBeenCalled();
  });

  it("keeps a board gesture moving when it crosses a table", async () => {
    await render({ ...chart, view: "table" });
    await wheel(".react-flow__pane", 0, 40);
    const event = await wheel(".ag-root-wrapper", 40, 60);
    expect(event.defaultPrevented).toBe(true);
    expect(flow.getViewport()).toEqual({ x: -20, y: -50, zoom: 1 });
    expect(host.querySelector(".ag-root-wrapper")!.scrollTop).toBe(0);
  });

  it("returns scrolling to the table after the board gesture ends", async () => {
    vi.useFakeTimers();
    try {
      await render({ ...chart, view: "table" });
      await wheel(".react-flow__pane", 0, 40);
      // A long gesture remains the board's while wheel events keep arriving.
      for (let i = 0; i < 4; i++) {
        await act(async () => vi.advanceTimersByTime(100));
        await wheel(".ag-root-wrapper", 0, 20);
      }
      expect(flow.getViewport()).toEqual({ x: 0, y: -60, zoom: 1 });
      await act(async () => vi.advanceTimersByTime(200));
      const event = await wheel(".ag-root-wrapper", 0, 60);
      expect(event.defaultPrevented).toBe(false);
      expect(flow.getViewport()).toEqual({ x: 0, y: -60, zoom: 1 });
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["blur", "board change"])(
    "releases the board gesture on %s",
    async (reason) => {
      const table = { ...chart, view: "table" as const };
      await render(table);
      await wheel(".react-flow__pane", 0, 40);
      if (reason === "blur") window.dispatchEvent(new Event("blur"));
      else await render(table, "another-board");
      const event = await wheel(".ag-root-wrapper", 0, 60);
      expect(event.defaultPrevented).toBe(false);
      expect(flow.getViewport()).toEqual({ x: 0, y: -20, zoom: 1 });
      await wheel(".react-flow__pane", 0, 20);
      await wheel(".ag-root-wrapper", 0, 20);
      expect(flow.getViewport()).toEqual({ x: 0, y: -40, zoom: 1 });
    },
  );

  it("keeps pinch zoom working when its gesture crosses a table", async () => {
    await render({ ...chart, view: "table" });
    await wheel(".react-flow__pane", 0, -20, true);
    const zoom = flow.getViewport().zoom;
    await wheel(".ag-root-wrapper", 0, -20, true);
    expect(flow.getViewport().zoom).toBeGreaterThan(zoom);
  });

  it.each(["snapshot", "data", "validation", "renderer"])(
    "keeps expanded %s error details scrollable inside the chart block",
    async (stage) => {
      failure.stage = stage;
      if (stage === "renderer")
        vi.spyOn(console, "error").mockImplementation(() => {});
      await render(
        stage === "validation"
          ? { ...chart, chart: { ...chart.chart!, y: ["missing"] } }
          : chart,
      );
      const details = host.querySelector<HTMLDetailsElement>("details");
      expect(details).not.toBeNull();
      await act(async () => details!.querySelector("summary")!.click());
      expect(details!.open).toBe(true);
      const event = await wheel("details pre", 0, 60);
      expect(event.defaultPrevented).toBe(false);
      expect(flow.getViewport()).toEqual({ x: 0, y: 0, zoom: 1 });
    },
  );

  it.each([
    ["table", { ...chart, view: "table" }, ".ag-root-wrapper"],
    ["note", { kind: "note", title: "Note", text: "Text" }, ".board-note-text"],
  ] as const)(
    "leaves %s scrolling inside the block",
    async (_label, data, selector) => {
      await render(data);
      const event = await wheel(selector, 0, 60);
      expect(event.defaultPrevented).toBe(false);
      expect(flow.getViewport()).toEqual({ x: 0, y: 0, zoom: 1 });
    },
  );
});
