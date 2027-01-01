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
import { type ReactFlowInstance, type Viewport } from "@xyflow/react";
import {
  BoardChartOverviewContext,
  isDenseCanvas,
} from "../src/client/board/board-chart-overview";
import BoardFlow from "../src/client/board/BoardFlow";
import { BoardSelectionIds } from "../src/client/board/board-actions";
import { slidePanExtent } from "../src/client/board/presentation-model";
import ArtifactNode, {
  BoardActions,
  type ArtifactFlowNode,
} from "../src/client/board/ArtifactNode";
import type { BoardNodeData } from "../src/shared/types";
import { createTableSpec } from "../src/shared/tableModel";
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
const scrollingTable: BoardNodeData = {
  kind: "table",
  title: "Таблица",
  view: "table",
  visualTable: {
    version: 1,
    columns: [{ id: "x", name: "X", type: "text" }],
    rows: [], edits: [], scrollable: true,
  },
};

describe("board trackpad scrolling", () => {
  let host: HTMLDivElement;
  let root: Root;
  let flow: ReactFlowInstance<ArtifactFlowNode>;

  beforeEach(() => {
    failure.stage = "";
    vi.mocked(getResultRows).mockClear();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    // XYFlow reads the viewport scale when measuring newly active handles.
    vi.stubGlobal("DOMMatrixReadOnly", class { m22 = 1; });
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
      presentation = false,
      zoom = 1,
      actions,
      multipleSelection = false,
      onViewportChange,
    }: {
      presentation?: boolean;
      zoom?: number;
      actions?: ContextType<typeof BoardActions>;
      multipleSelection?: boolean;
      onViewportChange?: (viewport: Viewport) => void;
    } = {},
  ) {
    if (data.view === "table") await import("../src/client/board/SqlTableView");
    const withActions = (board: ReactElement) => actions
      ? createElement(BoardActions.Provider, { value: actions },
        createElement(BoardSelectionIds.Provider, { value: multipleSelection ? new Set(["block", "other"]) : null }, board))
      : board;
    await act(async () =>
      root.render(withActions(
        createElement(BoardFlow, {
          gestureScope,
          presentation,
          translateExtent: presentation ? slidePanExtent : undefined,
          defaultViewport: { x: 0, y: 0, zoom },
          // Match BoardWorkspace. Otherwise XYFlow clamps 30% to 50% on async init.
          minZoom: presentation ? 0.01 : 0.15,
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
          onViewportChange,
          onInit(instance) {
            flow = instance;
          },
        }),
      )),
    );
  }
  function installVisibilityObserver() {
    // CodeMirror installs its own observer when a Markdown card is promoted.
    const watched = new Map<Element, IntersectionObserverCallback>();
    const disconnect = vi.fn();
    const makeObserver = vi.fn(function (
      this: Partial<IntersectionObserver>,
      handle: IntersectionObserverCallback,
    ) {
      this.observe = (element) => {
        watched.set(element, handle);
      };
      this.unobserve = (element) => {
        watched.delete(element);
      };
      this.disconnect = disconnect;
    });
    vi.stubGlobal("IntersectionObserver", makeObserver);
    const notify = (target: Element, isIntersecting: boolean) => {
      expect(watched.has(target)).toBe(true);
      watched.get(target)!(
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
    expect(markdownInset()).toBe("18px");
    await render({ kind: "markdown", title: "Article", textStyle: {
      padding: { left: 6, right: 12, top: 3, bottom: 1 },
    } });
    expect(markdownInset()).toBe("3px 12px 1px 6px");
    expect(host.querySelector(".board-card-captions")).toBeNull();
    expect(host.querySelector(".board-node-header strong")?.textContent).toBe("Article");
    expect(host.querySelector(".board-node-toolbar")).toBeNull();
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
  it.each(["", "Markdown", "Заметки"])("keeps only an authored Markdown title and draggable space around the editor (%s)", async title => {
    await render({ kind: "markdown", title }, "board", [], true, { actions: { ...editableActions, duplicate: noop } });
    const card = host.querySelector(".board-artifact-markdown")!;
    expect(card.querySelector(".board-node-header")?.textContent).toBe(title === "Заметки" ? title : undefined);
    expect(card.querySelector(".board-node-toolbar, .board-markdown-grip")).toBeNull();
    expect(card.querySelector(".board-node-body")!.classList.contains("nodrag")).toBe(false);
    expect(card.querySelector(".board-markdown-editor.nodrag")).not.toBeNull();
    expect(host.querySelector('[aria-label="Форматирование Markdown"]')).not.toBeNull();
  });
  it("keeps the full note surface free of a header or delete button", async () => {
    const note = { kind: "note", title: "Test", text: "Observation" } as const;
    for (const selected of [false, true]) {
      await render(note, "board", [], selected, { actions: editableActions });
      const card = host.querySelector(".board-artifact-note")!;
      expect(card.querySelector(".board-node-header, .board-node-toolbar")).toBeNull();
      expect(card.querySelector('[aria-label="Удалить блок"]')).toBeNull();
      expect(card.querySelector(".board-note-text")?.textContent).toBe("Observation");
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

  async function doubleClickResize(selector: string) {
    const event = new MouseEvent("dblclick", { bubbles: true, cancelable: true });
    await act(async () => { host.querySelector(`.react-flow__resize-control.${selector}`)!.dispatchEvent(event); });
  }

  it.each([false, true])("fits only the hidden horizontal extent from the right border (slide=%s)", async presentation => {
    const fitTableWidth = vi.fn();
    const fitTableHeight = vi.fn();
    const actions = { ...editableActions, presentation, fitTableWidth, fitTableHeight };
    // Transformed SQL snapshots use the HTML table renderer on slides.
    const table: BoardNodeData = presentation ? {
      ...chart, view: "table",
      table: {
        ...createTableSpec([
          { id: "x", name: "X", type: "String" },
          { id: "y", name: "Y", type: "UInt64" },
        ]),
        reshape: { kind: "melt", columns: ["y"] },
        scrollable: true,
      },
    } : scrollingTable;
    await render(table, presentation ? "slide" : "board", [], true, { actions, presentation, zoom: 0.75 });
    const viewport = host.querySelector<HTMLElement>(presentation
      ? ".table-view > .board-table-scroll"
      : '.sql-table-grid[data-table-scrollable="true"] .ag-grid-viewport')!;
    const article = viewport.closest("article")!;
    // The card includes padding and the vertical scrollbar. Its rendered width
    // can differ from both the saved node width and its zoomed bounding box.
    Object.defineProperty(article, "offsetWidth", { value: 438 });
    let clientWidth = 397;
    let scrollWidth = 709;
    Object.defineProperties(viewport, {
      clientWidth: { get: () => clientWidth },
      scrollWidth: { get: () => scrollWidth },
    });
    viewport.scrollLeft = 100;
    await doubleClickResize("line.right");
    expect(fitTableWidth).toHaveBeenCalledExactlyOnceWith("block", 750);
    fitTableWidth.mockClear();
    await doubleClickResize("line.left");
    scrollWidth = clientWidth;
    await doubleClickResize("line.right");
    clientWidth = 0;
    await doubleClickResize("line.right");
    expect(fitTableWidth).not.toHaveBeenCalled();
    expect(fitTableHeight).not.toHaveBeenCalled();
  });

  it("uses the rendered table for its resize limits and bottom-border height fit", async () => {
    const fitTableHeight = vi.fn();
    const fitTableWidth = vi.fn();
    const resizeStart = vi.fn();
    const actions = { ...editableActions, resizeStart, fitTableHeight, fitTableWidth };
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
    // Column changes update the non-scrolling table's width on the next frame.
    const node = gridHost.closest<HTMLElement>(".react-flow__node")!;
    await vi.waitFor(() =>
      expect(node.style.getPropertyValue("--board-table-content-width")).toBe("500px"),
    );
    const pressResize = (selector: string) => act(async () => {
      const handle = host.querySelector(selector)!;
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
    await pressResize(".react-flow__resize-control.handle.bottom.right");
    expect(resizeStart).toHaveBeenCalledExactlyOnceWith(
      "block",
      { top: false, left: false, bottom: true, right: true },
      expect.any(Object),
      { width: 500, height: 636 },
      500,
      636,
      [{ id: "x", width: 240 }, { id: "y", width: 260 }],
    );
    await pressResize(".react-flow__resize-control.line.right");
    expect(resizeStart).toHaveBeenLastCalledWith(
      "block",
      { top: false, left: false, bottom: false, right: true },
      expect.any(Object),
      { width: 500, height: 636 },
      500,
      636,
      [{ id: "x", width: 240 }, { id: "y", width: 260 }],
    );

    expect(gridHost.dataset.tableScrollable).toBe("false");
    Object.defineProperties(gridHost.querySelector(".ag-grid-viewport")!, {
      clientWidth: { value: 400 },
      scrollWidth: { value: 500 },
    });
    await doubleClickResize("line.right");
    expect(fitTableHeight).not.toHaveBeenCalled();
    expect(fitTableWidth).not.toHaveBeenCalled();
    await doubleClickResize("line.bottom");
    expect(fitTableHeight).toHaveBeenCalledExactlyOnceWith("block", 636);
    await doubleClickResize("handle.bottom.right");
    expect(fitTableHeight).toHaveBeenCalledTimes(2);
    expect(fitTableWidth).not.toHaveBeenCalled();
  });

  const overviewTable: BoardNodeData = { ...chart, view: "table" };
  function overviewCards(): ArtifactFlowNode[] {
    const data: BoardNodeData[] = [
      { kind: "text", title: "", text: "Отчёт" },
      { kind: "note", title: "", text: "Заметка" },
      { kind: "shape", title: "", shape: { type: "ellipse" }, text: "Итог" },
      { kind: "markdown", title: "", text: "## Цели" },
      { kind: "notebook-output", title: "Ячейка", outputs: [{ type: "text", text: "Вывод" }] },
      { kind: "shape", title: "", shape: { type: "line", lineEnd: "arrow" } },
    ];
    // Together with the SQL table these form a 21-card board without charts.
    return Array.from({ length: 20 }, (_, i) => ({
      id: data[i]?.shape?.type === "line" ? "line" : data[i]?.kind ?? "extra-" + i,
      type: "artifact",
      position: { x: 420, y: i * 320 },
      width: 400,
      height: 300,
      data: data[i] ?? data[0],
    }));
  }
  it.each([[1, 15], [0.39, 15], [0.39, 60]])("keeps mixed fonts and line spacing after opening at zoom %s with %s lines", async (zoom, count) => {
    const observer = installVisibilityObserver();
    const body = () => host.querySelector<HTMLElement>('[data-id="block"] .board-node-body')!;
    const lines = Array.from({ length: count }, (_, i) => i % 2 ? "rows" : "Data");
    const data: BoardNodeData = {
      kind: "shape", title: "", text: lines.join("\n"),
      shape: { type: "rectangle", fontSize: 20, fontFamily: "onest", lineHeight: 1.15 },
      textRuns: lines.map((_, i) => ({
        start: i * 5, end: i * 5 + 4, fontSize: i % 2 ? 15 : 23,
        fontFamily: i % 2 ? "mono" : "onest", bold: i % 2 === 0, lineHeight: 1.15,
      })),
    };
    const previousFlow = flow;
    await render(data, "drawing", overviewCards(), false, { zoom });
    if (zoom < 1) {
      await vi.waitFor(() => expect(flow).not.toBe(previousFlow));
      await act(async () => { await flow.setViewport({ x: 0, y: 0, zoom: 1 }); });
      await vi.waitFor(() => expect(host.querySelector(".board-camera-moving")).toBeNull());
    }
    const during = body().querySelector(".board-content-preview .board-text-value")!.outerHTML;
    await act(async () => observer.notify(body(), true));
    expect(body().querySelector(".board-content-preview")).toBeNull();
    expect(body().querySelector(".board-text-value")!.outerHTML).toBe(during);
  });

  it("keeps the SVG of an empty passive shape without a text editor until it is selected", async () => {
    const observer = installVisibilityObserver();
    const data: BoardNodeData = { kind: "shape", title: "", shape: { type: "ellipse" } };
    const cards = overviewCards();
    const body = () => host.querySelector<HTMLElement>('[data-id="block"] .board-node-body')!;
    const show = (selected: boolean, multipleSelection = false) => render(data, "drawing", cards, selected, {
      actions: editableActions, multipleSelection,
    });
    await show(false);
    const ellipse = body().querySelector(".board-shape-outline ellipse");
    expect(ellipse).toBeTruthy();
    expect(observer.watched.has(body())).toBe(false);
    await show(true, true);
    expect(body().querySelector(".board-shape-outline ellipse")).toBe(ellipse);
    expect(body().querySelector(".board-shape-text-area")).toBeNull();
    await show(true);
    expect(body().querySelector(".board-shape-text-area")).not.toBeNull();
    await act(async () => body().querySelector(".board-shape-content")!.dispatchEvent(
      new MouseEvent("dblclick", { bubbles: true }),
    ));
    expect(body().querySelector('[contenteditable="true"]')).not.toBeNull();
  });

  it("keeps a group member in preview without connection controls until selected alone", async () => {
    installVisibilityObserver();
    const cards = overviewCards();
    const options = { zoom: 0.3, actions: editableActions };
    await render(overviewTable, "group", cards, false, options);
    const preview = host.querySelector(".board-table-preview");
    expect(preview).toBeTruthy();
    await render(overviewTable, "group", cards, true, { ...options, multipleSelection: true });
    expect(host.querySelector(".board-table-preview")).toBe(preview);
    expect(host.querySelector(".ag-root-wrapper, [data-connection-role], .board-table-shortcuts")).toBeNull();
    await render(overviewTable, "group", cards, true, options);
    expect(host.querySelector(".ag-root-wrapper")).not.toBeNull();
    expect(host.querySelectorAll('[data-connection-role="source"]')).toHaveLength(4);
  });

  it("starts a dense mixed board in lightweight mode and opens a selected SQL grid at the same zoom", async () => {
    const observer = installVisibilityObserver();
    const cards = overviewCards();
    await render(overviewTable, "mixed", cards, false, { zoom: 0.3 });
    await act(async () => {
      for (const body of observer.watched.keys()) observer.notify(body, true);
    });
    expect(host.querySelectorAll("article[data-board-overview]")).toHaveLength(21);
    expect(host.querySelector(".board-table-preview")).not.toBeNull();
    expect(host.querySelector(".board-markdown-preview")?.textContent).toBe("Цели");
    expect(host.querySelector(".board-output-preview")?.textContent).toBe("Вывод");
    const line = host.querySelector(".board-line-hit")?.closest("article");
    expect(line?.style.getPropertyValue("--board-resize-unit")).toContain("--board-action-unit");
    expect(line?.style.getPropertyValue("--board-action-unit")).toBe(`${1 / 0.3}px`);
    expect(host.querySelector<HTMLElement>(".react-flow")?.style.getPropertyValue("--board-action-unit")).toBe("");
    expect(host.querySelector(".ag-root-wrapper, .cm-editor, .notebook-output-list, .board-note-measure")).toBeNull();
    expect(getResultRows).not.toHaveBeenCalled();
    await render(overviewTable, "mixed", cards, true, { zoom: 0.3 });
    expect(host.querySelector(".board-table-preview")).toBeNull();
    expect(host.querySelector(".ag-root-wrapper")).not.toBeNull();
    expect(host.querySelectorAll("article[data-board-overview]")).toHaveLength(20);
    expect(getResultRows).toHaveBeenCalledOnce();
  });
  it("cancels a queued grid that leaves the viewport before its frame", async () => {
    const observer = installVisibilityObserver();
    await render(overviewTable, "mixed", overviewCards(), false, { zoom: 1 });
    const body = (id: string) => host.querySelector<HTMLElement>('[data-id="' + id + '"] .board-node-body')!;
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
    await act(async () => {
      observer.notify(body("markdown"), true);
      observer.notify(body("block"), true);
      observer.notify(body("block"), false);
      vi.advanceTimersToNextFrame();
    });
    expect(body("markdown").querySelector(".cm-editor")).not.toBeNull();
    await act(async () => { vi.advanceTimersToNextFrame(); });
    expect(body("block").querySelector(".board-table-preview")).not.toBeNull();
    expect(getResultRows).not.toHaveBeenCalled();
    await act(async () => {
      observer.notify(body("block"), true);
      vi.advanceTimersToNextFrame();
    });
    expect(getResultRows).toHaveBeenCalledOnce();
  });
  it("restores only freshly visible cards at 55% and keeps visited grids and editors across zoom-out", async () => {
    const observer = installVisibilityObserver();
    const previousFlow = flow;
    await render(overviewTable, "mixed", overviewCards(), false, { zoom: 0.45 });
    // XYFlow calls onInit asynchronously after the viewport is ready.
    await vi.waitFor(() => expect(flow).not.toBe(previousFlow));
    const body = (id: string) => host.querySelector<HTMLElement>('[data-id="' + id + '"] .board-node-body')!;
    const preview = (id: string) => body(id).closest("article")!.hasAttribute("data-board-overview");
    const zoom = (value: number) => act(async () => {
      await flow.setViewport({ x: 0, y: 0, zoom: value });
    });
    await zoom(0.53);
    await act(async () => {
      for (const target of observer.watched.keys()) observer.notify(target, true);
    });
    expect(host.querySelectorAll("article[data-board-overview]")).toHaveLength(21);
    await zoom(0.55);
    // A wide-camera intersection during the zoom cannot activate a grid.
    if (host.querySelector(".board-camera-moving")) {
      await act(async () => observer.notify(body("block"), true));
    }
    await vi.waitFor(() => expect(host.querySelector(".board-camera-moving")).toBeNull());
    expect(host.querySelectorAll("article[data-board-overview]")).toHaveLength(21);
    expect(getResultRows).not.toHaveBeenCalled();
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
    const near = ["block", "text", "note", "markdown", "notebook-output"];
    await act(async () => {
      for (const id of near) observer.notify(body(id), true);
      observer.notify(body("shape"), false);
    });
    // Grids and Markdown editors enter on separate frames. A direct click
    // bypasses this queue, as checked by the selected SQL card test above.
    expect(preview("block")).toBe(true);
    expect(preview("markdown")).toBe(true);
    await act(async () => { vi.advanceTimersToNextFrame(); });
    expect(preview("block")).toBe(false);
    expect(preview("markdown")).toBe(true);
    await act(async () => { vi.advanceTimersToNextFrame(); });
    vi.useRealTimers();
    for (const id of near) expect(preview(id)).toBe(false);
    expect(preview("shape")).toBe(true);
    const grid = body("block").querySelector(".ag-root-wrapper");
    const editor = body("markdown").querySelector(".cm-editor");
    expect(grid).not.toBeNull();
    expect(editor).not.toBeNull();
    expect(body("notebook-output").querySelector(".notebook-output-list")).not.toBeNull();
    expect(body("note").querySelector(".board-note-text")).not.toBeNull();
    await act(async () => observer.notify(body("shape"), true));
    expect(preview("shape")).toBe(false);
    await zoom(0.45);
    for (const id of [...near, "shape"]) expect(preview(id)).toBe(true);
    expect(body("block").querySelector(".board-table-preview")).not.toBeNull();
    expect(body("markdown").querySelector(".board-markdown-preview")).not.toBeNull();
    expect(body("block").querySelector(".ag-root-wrapper")).toBe(grid);
    expect(body("markdown").querySelector(".cm-editor")).toBe(editor);
    expect(getResultRows).toHaveBeenCalledOnce();
    // A second zoom-in keeps both editors mounted, but uncovers them only
    // after their new intersections are known and on separate frames.
    await zoom(0.7);
    await vi.waitFor(() => expect(host.querySelector(".board-camera-moving")).toBeNull());
    expect(preview("block")).toBe(true);
    expect(preview("markdown")).toBe(true);
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
    await act(async () => {
      observer.notify(body("markdown"), true);
      observer.notify(body("block"), true);
      vi.advanceTimersToNextFrame();
    });
    expect(preview("markdown")).toBe(false);
    expect(preview("block")).toBe(true);
    await act(async () => { vi.advanceTimersToNextFrame(); });
    expect(preview("block")).toBe(false);
    expect(body("block").querySelector(".ag-root-wrapper")).toBe(grid);
    expect(body("markdown").querySelector(".cm-editor")).toBe(editor);
    expect(getResultRows).toHaveBeenCalledOnce();
  });
  it.each([false, true])("leaves small boards and presentations unchanged (presentation %s)", async presentation => {
    installVisibilityObserver();
    const cards = overviewCards();
    if (!presentation) {
      cards[19].hidden = true;
      cards.push({ ...cards[0], id: "source", data: { ...cards[0].data, sourceOnly: true } });
    }
    await render(overviewTable, "normal", cards, false, { presentation, zoom: 0.3 });
    expect(host.querySelector("[data-board-overview]")).toBeNull();
    expect(host.querySelector(".board-note-text")).not.toBeNull();
    expect(host.querySelector(".notebook-output-list")).not.toBeNull();
  });

  it("excludes hidden sources and free edge anchors from the mixed board threshold", () => {
    const nodes = overviewCards();
    expect(isDenseCanvas([
      ...nodes,
      { ...nodes[0], hidden: true },
      { ...nodes[0], data: { ...chart, sourceOnly: true } },
      { id: "anchor", type: "edge-anchor", position: { x: 0, y: 0 }, data: {} },
    ])).toBe(false);
    expect(isDenseCanvas([...nodes, { ...nodes[0], id: "21", data: chart }])).toBe(true);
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
    await render(chart, "dense", [other, ...overviewCards()], true, {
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

  describe("pixel wheel bursts", () => {
    const pane = ".react-flow__pane";
    const text: BoardNodeData = { kind: "text", title: "", text: "A" };
    const cards = overviewCards().map(node => ({ ...node, data: text }));
    const frame = () => act(async () => { vi.advanceTimersToNextFrame(); });
    beforeEach(() => { vi.useFakeTimers(); });

    it("moves immediately, then applies the remaining diagonal deltas in one update", async () => {
      const changes: Viewport[] = [];
      await render(text, "dense", cards, false, { onViewportChange: v => changes.push(v) });
      await wheel(pane, 8, -16);
      expect(changes).toEqual([{ x: -4, y: 8, zoom: 1 }]);
      expect((await wheel(pane, -3.5, 20.5)).defaultPrevented).toBe(true);
      expect((await wheel(pane, 7.5, 11.5)).defaultPrevented).toBe(true);
      expect(changes).toHaveLength(1);
      await frame();
      expect(changes).toEqual([{ x: -4, y: 8, zoom: 1 }, { x: -6, y: -8, zoom: 1 }]);
      expect(flow.getViewport()).toEqual(changes[1]);
    });

    it("flushes a queued pan before applying a pinch in the same frame", async () => {
      const changes: Viewport[] = [];
      await render(text, "dense", cards, false, { onViewportChange: v => changes.push(v) });
      await wheel(pane, 20, 40);
      await wheel(pane, 4, -4);
      expect(changes).toHaveLength(1);
      await wheel(pane, 0, -20, true);
      expect(changes[1]).toEqual({ x: -12, y: -18, zoom: 1 });
      expect(changes[2].zoom).toBeGreaterThan(1);
      await frame();
      expect(changes).toHaveLength(3);
    });

    it.each([false, true])("pans synchronously on a small board or slide (presentation %s)", async presentation => {
      const changes: Viewport[] = [];
      await render(text, "normal", presentation ? cards : cards.slice(1), false, {
        presentation, onViewportChange: v => changes.push(v),
      });
      await wheel(pane, 8, 24);
      await wheel(pane, 4, 12);
      expect(changes).toEqual([{ x: -4, y: -12, zoom: 1 }, { x: -6, y: -18, zoom: 1 }]);
      await frame();
      expect(changes).toHaveLength(2);
    });

    it("keeps local table scroll and cancels a queued board pan on a scope change", async () => {
      const changes: Viewport[] = [];
      const options = { onViewportChange: (v: Viewport) => changes.push(v) };
      await render(scrollingTable, "first", cards, true, options);
      expect((await wheel(".ag-root-wrapper", 0, 60)).defaultPrevented).toBe(false);
      expect(changes).toHaveLength(0);
      await wheel(pane, 0, 40);
      expect((await wheel(".ag-root-wrapper", 12, 20)).defaultPrevented).toBe(true);
      expect(changes).toEqual([{ x: 0, y: -20, zoom: 1 }]);
      await render(scrollingTable, "second", cards, true, options);
      await frame();
      expect(changes).toHaveLength(1);
      expect(flow.getViewport()).toEqual({ x: 0, y: -20, zoom: 1 });
      expect((await wheel(".ag-root-wrapper", 0, 60)).defaultPrevented).toBe(false);
    });
  });

  it.each([
    { zoom: 0.5, x: 100, y: 175 },
    { zoom: 0.625, x: -15, y: 118.75 },
    { zoom: 1.25, x: -1030, y: -422.5 },
  ])("centers fitting slide axes and limits wheel panning at zoom $zoom", async ({ zoom, x, y }) => {
    await render(chart, "slide", [], false, { presentation: true, zoom });
    await wheel(".react-flow__pane", 4000, 4000);
    expect(flow.getViewport()).toEqual({ x, y, zoom });
  });

  function paneDrag(button: number) {
    const pane = host.querySelector(".react-flow__pane")!;
    return (type: string, point: number) => act(async () => {
      const event = new MouseEvent(type, {
        bubbles: true, cancelable: true,
        button, buttons: type === "mouseup" ? 0 : button === 1 ? 4 : 2,
        clientX: point, clientY: point,
      });
      // d3 binds mousemove to event.view. jsdom rejects Vitest's Window proxy in the constructor.
      Object.defineProperty(event, "view", { value: window });
      pane.dispatchEvent(event);
    });
  }

  it.each([1, 2])("stops a slide at its margins during a mouse drag with button %i", async (button) => {
    await render(chart, "slide", [], false, { presentation: true });
    const drag = paneDrag(button);
    await drag("mousedown", 500);
    await drag("mousemove", 1500);
    expect(flow.getViewport()).toEqual({ x: 24, y: 78, zoom: 1 });
    await drag("mousemove", -1500);
    await drag("mouseup", -1500);
    expect(flow.getViewport()).toEqual({ x: -624, y: -178, zoom: 1 });
  });

  it("continues vertical and diagonal board scrolling when the pointer crosses a chart", async () => {
    await render(chart);
    await wheel(".react-flow__pane", 0, 40);
    expect(flow.getViewport()).toEqual({ x: 0, y: -20, zoom: 1 });
    await wheel(".board-chart svg[role=img]", 0, 60);
    expect(flow.getViewport()).toEqual({ x: 0, y: -50, zoom: 1 });
    await wheel(".board-chart svg[role=img]", 40, -20);
    expect(flow.getViewport()).toEqual({ x: -20, y: -40, zoom: 1 });
  });

  it("keeps the same rasterization during mouse and wheel pans, caching only a real zoom", async () => {
    const style = document.head.appendChild(document.createElement("style"));
    style.textContent = readFileSync("src/client/board/board.css", "utf8");
    try {
      const zoom = 0.875;
      await render(chart, "map", overviewCards(), false, { zoom });
      const viewport = host.querySelector(".react-flow__viewport")!;
      const moving = () => viewport.classList.contains("board-camera-moving");
      const layer = () => getComputedStyle(viewport).willChange;
      const idle = layer();
      expect(idle).not.toBe("transform");
      const drag = paneDrag(1);
      await drag("mousedown", 500);
      expect(layer()).toBe(idle);
      await drag("mousemove", 250);
      expect(moving()).toBe(true);
      expect(layer()).toBe(idle);
      await drag("mouseup", 250);
      await vi.waitFor(() => expect(moving()).toBe(false));
      expect(flow.getViewport()).toEqual({ x: -250, y: -250, zoom });
      await wheel(".react-flow__pane", 20, 40);
      expect(moving()).toBe(true);
      expect(layer()).toBe(idle);
      await vi.waitFor(() => expect(moving()).toBe(false));
      expect(layer()).toBe(idle);
      await wheel(".react-flow__pane", 0, -20, true);
      expect(flow.getViewport().zoom).toBeGreaterThan(zoom);
      expect(layer()).toBe("transform");
      await vi.waitFor(() => expect(moving()).toBe(false));
      expect(layer()).toBe(idle);
    } finally {
      style.remove();
    }
  });

  it("keeps the overview layer between pans and releases it after zooming in", async () => {
    await render(chart, "map", overviewCards(), false, { zoom: 0.15 });
    const canvas = host.querySelector(".react-flow")!;
    const overview = () => canvas.hasAttribute("data-board-camera-overview");
    expect(overview()).toBe(true);
    await wheel(".react-flow__pane", 40, 20);
    expect(overview()).toBe(true);
    await vi.waitFor(() => expect(host.querySelector(".board-camera-moving")).toBeNull());
    expect(overview()).toBe(true);
    await act(async () => { await flow.setViewport({ x: 0, y: 0, zoom: 1 }); });
    await vi.waitFor(() => expect(overview()).toBe(false));
    await act(async () => { await flow.setViewport({ x: 0, y: 0, zoom: 0.4 }); });
    await vi.waitFor(() => expect(overview()).toBe(true));
    await render(chart, "map", [], false, { zoom: 0.4 });
    expect(overview()).toBe(false);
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
      viewport.classList.add("board-camera-moving", "board-camera-zooming");
      expect(getComputedStyle(viewport).willChange).toBe("transform");
      expect(getComputedStyle(grid).transform).not.toBe("scale(0.5)");
      root.dataset.miracleMacos = "Test";
      expect(getComputedStyle(viewport).willChange).not.toBe("transform");
      viewport.classList.remove("board-camera-moving", "board-camera-zooming");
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

  it("lets a pan start over an unscrollable grid even when the table covers the board", async () => {
    await render({ ...chart, view: "table" });
    const event = await wheel('.sql-table-grid[data-table-scrollable="false"] .ag-grid-viewport', 40, 60);
    expect(event.defaultPrevented).toBe(true);
    expect(flow.getViewport()).toEqual({ x: -20, y: -30, zoom: 1 });
  });

  it("scrolls a plain first row with the other rows and uses the same opaque table background", async () => {
    const style = document.head.appendChild(document.createElement("style"));
    style.textContent = readFileSync("src/client/board/sql-table.css", "utf8");
    try {
      const background = async (headerRow: boolean, scrollable: boolean) => {
        await render({
          ...scrollingTable,
          visualTable: { ...scrollingTable.visualTable!, headerRow, scrollable },
        });
        return getComputedStyle(host.querySelector(".ag-header")!).getPropertyValue("--sql-table-header-bg");
      };
      const plain = await background(false, false);
      expect(plain).toContain("--table-row-background");
      expect(plain).toContain("--sql-table-bg");
      expect(plain).not.toContain("transparent");
      expect(await background(false, true)).toBe(plain);
      expect(getComputedStyle(host.querySelector(".ag-grid-pinned-top-rows")!).position).toBe("relative");
      expect(await background(true, false)).toContain("--table-header-background");
    } finally {
      style.remove();
    }
  });

  it("keeps a board gesture moving when it crosses a table", async () => {
    await render(scrollingTable);
    await wheel(".react-flow__pane", 0, 40);
    const event = await wheel(".ag-root-wrapper", 40, 60);
    expect(event.defaultPrevented).toBe(true);
    expect(flow.getViewport()).toEqual({ x: -20, y: -50, zoom: 1 });
    expect(host.querySelector(".ag-root-wrapper")!.scrollTop).toBe(0);
  });

  it("returns scrolling to the table after the board gesture ends", async () => {
    vi.useFakeTimers();
    try {
      await render(scrollingTable);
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
      const table = scrollingTable;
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
    ["table", scrollingTable, ".ag-root-wrapper"],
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
