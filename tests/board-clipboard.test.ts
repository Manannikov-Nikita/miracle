// @vitest-environment jsdom
import { pressCanvasHistory } from "./helpers/canvas-history";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  createElement,
  Fragment,
  useContext,
  type ContextType,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ReactFlowProps } from "@xyflow/react";
import type { Board, ResultSet } from "../src/shared/types";
import BoardWorkspace from "../src/client/board/BoardWorkspace";
import { BoardActions } from "../src/client/board/ArtifactNode";
import ResultCanvasActions from "../src/client/components/ResultCanvasActions";
import { createResultVisualTable } from "../src/shared/visual-table";

const flow = vi.hoisted(() => ({
  props: {} as ReactFlowProps,
  actions: undefined as ContextType<typeof BoardActions> | undefined,
  setCenter: vi.fn(async () => true),
  shortcut: null as ReactNode,
}));
vi.mock("@xyflow/react", async (original) => {
  const actual = await original<typeof import("@xyflow/react")>();
  const controller = {
    getZoom: () => 2,
    setCenter: flow.setCenter,
    setViewport: async () => true,
    fitView: async () => true,
    screenToFlowPosition: ({ x, y }: { x: number; y: number }) => ({
      x: x / 2,
      y: y / 2,
    }),
  };
  return {
    ...actual,
    ReactFlow: (props: ReactFlowProps) => {
      flow.props = props;
      flow.actions = useContext(BoardActions);
      return createElement(Fragment, null, props.children, flow.shortcut);
    },
    useReactFlow: () => controller,
    useViewport: () => ({ x: 0, y: 0, zoom: 2 }),
    Background: () => null,
    Controls: () => null,
    MiniMap: () => null,
  };
});
const response = (value: unknown) =>
  new Response(JSON.stringify(value), {
    headers: { "Content-Type": "application/json" },
  });
const mime = "application/x-miracle-board+json";

describe("board clipboard", () => {
  let host: HTMLDivElement;
  let root: Root;
  let boards: Board[];
  let writes: number;
  const notify = vi.fn();
  const openSql = vi.fn();
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    });
    notify.mockClear();
    openSql.mockClear();
    flow.props = {};
    flow.actions = undefined;
    flow.shortcut = null;
    flow.setCenter.mockClear();
    writes = 0;
    boards = ["first", "second"].map((id) => ({
      id,
      name: id,
      revision: 1,
      updatedAt: "2026-11-04T00:00:00.000Z",
      document: {
        schemaVersion: 1,
        nodes:
          id === "first"
            ? [
                {
                  id: "a",
                  type: "artifact",
                  position: { x: 0, y: 0 },
                  width: 400,
                  height: 200,
                  data: {
                    kind: "result",
                    title: "Result",
                    resultSetId: "00000000-0000-4000-8000-000000000001",
                    source: {
                      connectionId: "00000000-0000-4000-8000-000000000002",
                      sql: "select 1",
                    },
                    sourceRevision: 4,
                    view: "table",
                    visibleColumns: ["value"],
                  },
                },
                {
                  id: "b",
                  type: "artifact",
                  position: { x: 600, y: 0 },
                  width: 400,
                  height: 200,
                  data: {
                    kind: "markdown",
                    title: "Markdown",
                    text: "**Context**",
                  },
                },
                {
                  id: "c",
                  type: "artifact",
                  position: { x: 1200, y: 0 },
                  width: 400,
                  height: 200,
                  data: { kind: "note", title: "Note", text: "External" },
                },
              ]
            : [],
        edges:
          id === "first"
            ? [
                {
                  id: "internal",
                  source: "a",
                  target: "b",
                  sourceHandle: "right",
                  targetHandle: "left",
                  label: "Related",
                  bend: { x: 10, y: 20 },
                  appearance: { color: "#91cbb3" },
                },
                { id: "external", source: "b", target: "c" },
              ]
            : [],
        viewport: { x: 0, y: 0, zoom: 2 },
      },
    }));
    vi.stubGlobal("fetch", async (path: string, options: RequestInit = {}) => {
      if (path === "/api/boards")
        return response(boards.map(({ document: _, ...summary }) => summary));
      const board = boards.find((board) => path === `/api/boards/${board.id}`);
      if (!board) throw new Error(`Unexpected request: ${path}`);
      if (options.method === "PATCH") {
        board.document = JSON.parse(options.body as string).document;
        board.revision++;
        writes++;
      }
      return response(board);
    });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    window.getSelection()?.removeAllRanges();
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  async function open(board = "first", workspaceId = "project") {
    localStorage.setItem(`miracle:selected-board:${workspaceId}`, board);
    await act(async () => root.render(null));
    await act(async () =>
      root.render(
        createElement(BoardWorkspace, {
          workspaceId,
          onIncomingConsumed() {},
          onOpenSource: openSql,
          onNotify: notify,
        }),
      ),
    );
    const canvas = host.querySelector(".board-canvas")!;
    vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue({
      left: 100,
      top: 200,
      width: 1000,
      height: 600,
      right: 1100,
      bottom: 800,
      x: 100,
      y: 200,
      toJSON() {},
    });
  }
  const nodes = () =>
    flow.props.nodes!.filter((node) => node.type === "artifact");
  async function openChartSource() {
    await open();
    const owner = boards[0].document.nodes[0];
    await act(async () =>
      flow.actions!.metadata({
        id: owner.data.resultSetId!,
        source: owner.data.source!,
        rowCount: 40000,
        columns: [{ id: "value", name: "Продажи", type: "Double" }],
        byteCount: 100000,
        createdAt: new Date().toISOString(),
      }),
    );
    return owner;
  }

  async function pointer(
    target: EventTarget,
    type: string,
    clientX: number,
    clientY: number,
    buttons = type === "pointerdown" ? 1 : 0,
    altKey = false,
  ) {
    await act(async () => {
      target.dispatchEvent(
        new PointerEvent(type, {
          pointerId: 1,
          pointerType: "mouse",
          isPrimary: true,
          bubbles: true,
          cancelable: true,
          buttons,
          altKey,
          clientX,
          clientY,
        }),
      );
    });
  }

  const preview = () => host.querySelector(".board-linked-chart-preview");
  async function startPlacement() {
    // The ReactFlow mock only exposes BoardActions. Stand in for the table button.
    flow.shortcut = createElement("button", {
      className: "board-add-linked-chart",
      onPointerDown: (event: ReactPointerEvent<HTMLButtonElement>) =>
        flow.actions!.startLinkedChart!("a", event),
    });
    await openChartSource();
    const canvas = host.querySelector(".board-canvas")!;
    const plus = canvas.querySelector(".board-add-linked-chart")!;
    flow.setCenter.mockClear();
    await pointer(plus, "pointerdown", 840, 320);
    expect(preview()).not.toBeNull();
    expect(nodes()).toHaveLength(3);
    return { canvas, plus };
  }

  it("places a chart using the keyboard from the center of the active canvas", async () => {
    flow.shortcut = createElement("button", {
      className: "board-add-linked-chart",
      onClick: (event: React.MouseEvent<HTMLButtonElement>) =>
        flow.actions!.startLinkedChart!("a", event),
    });
    await openChartSource();
    const plus = host.querySelector<HTMLButtonElement>(".board-add-linked-chart")!;
    await act(async () => plus.click());
    expect(preview()).not.toBeNull();
    for (const key of ["ArrowRight", "ArrowUp", "Enter"]) {
      await act(async () => {
        plus.dispatchEvent(new KeyboardEvent("keydown", {
          key, shiftKey: key === "ArrowRight", bubbles: true, cancelable: true,
        }));
      });
    }
    // The canvas center is (600, 500) on screen. Move right 40 and up 10.
    expect(preview()).toBeNull();
    expect(nodes()).toHaveLength(4);
    expect(nodes().at(-1)?.position).toEqual({ x: 60, y: 75 });
  });

  it("does not place a chart on top of board controls", async () => {
    const { canvas } = await startPlacement();
    const panel = document.createElement("div");
    panel.className = "react-flow__minimap";
    canvas.append(panel);
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => panel });
    try {
      await pointer(panel, "pointerup", 1020, 265);
      expect(preview()).toBeNull();
      expect(nodes()).toHaveLength(3);
    } finally {
      Reflect.deleteProperty(document, "elementFromPoint");
      panel.remove();
    }
  });

  it.each(["drag", "click"])(
    "places one linked chart at the chosen board point by %s without moving the camera",
    async (mode) => {
      const { canvas, plus } = await startPlacement();
      if (mode === "click") {
        await pointer(plus, "pointerup", 840, 320);
        await act(async () => {
          plus.dispatchEvent(
            new MouseEvent("click", { bubbles: true, detail: 1 }),
          );
        });
      }
      await pointer(canvas, "pointermove", 730, 580, mode === "drag" ? 1 : 0);
      await act(async () => vi.advanceTimersByTimeAsync(32));
      expect(preview()).not.toBeNull();
      expect(nodes()).toHaveLength(3);
      expect(writes).toBe(0);
      if (mode === "click") await pointer(canvas, "pointerdown", 960, 780);
      await pointer(canvas, "pointerup", 960, 780);
      expect(preview()).toBeNull();
      expect(nodes()).toHaveLength(4);
      // At 2× zoom the release maps to (480, 390), the center of the new card.
      expect(nodes().at(-1)).toMatchObject({
        position: { x: 220, y: 220 },
        data: { linkedTableId: "a", view: "chart" },
      });
      expect(flow.setCenter).not.toHaveBeenCalled();
      await act(async () => vi.advanceTimersByTimeAsync(10_100));
      expect(writes).toBe(1);
      const saved = boards[0].document.nodes.at(-1)!;
      expect(saved).toMatchObject({ width: 520, height: 340 });
      expect(saved.data).not.toHaveProperty("resultSetId");
      await history();
      expect(nodes()).toHaveLength(3);
    },
  );

  it.each([false, true])(
    "matches the linked chart drop to the preview's alignment guides (Alt=%s)",
    async (altKey) => {
      const { canvas } = await startPlacement();
      const guides = () => canvas.querySelector(".board-alignment-guides");
      // At 2× zoom the free corner (202, 2) is within 4 screen pixels of
      // the source table's vertical center line and top edge.
      await pointer(canvas, "pointermove", 924, 344, 1);
      await act(async () => vi.advanceTimersByTimeAsync(32));
      expect(preview()).not.toBeNull();
      expect(guides()?.querySelector('line[x1="400"][x2="400"]')).toBeTruthy();
      expect(guides()?.querySelector('line[y1="0"][y2="0"]')).toBeTruthy();
      if (altKey) {
        await pointer(canvas, "pointermove", 924, 344, 1, true);
        await act(async () => vi.advanceTimersByTimeAsync(32));
        expect(guides()).toBeNull();
        expect(preview()).not.toBeNull();
      }
      expect(nodes()).toHaveLength(3);
      await pointer(canvas, "pointerup", 924, 344, 0, altKey);
      expect(guides()).toBeNull();
      expect(preview()).toBeNull();
      expect(nodes()).toHaveLength(4);
      expect(nodes().at(-1)?.position).toEqual(
        altKey ? { x: 202, y: 2 } : { x: 200, y: 0 },
      );
    },
  );

  it.each(["Escape", "blur", "pointercancel", "outside"])(
    "discards the linked chart preview on %s without a document edit",
    async (reason) => {
      const { canvas } = await startPlacement();
      await pointer(canvas, "pointermove", 750, 620, 1);
      if (reason === "outside")
        await pointer(document.body, "pointerup", 50, 50);
      else if (reason === "pointercancel")
        await pointer(canvas, reason, 750, 620);
      else
        await act(async () => {
          if (reason === "blur") window.dispatchEvent(new Event("blur"));
          else
            canvas.dispatchEvent(
              new KeyboardEvent("keydown", {
                key: "Escape",
                bubbles: true,
                cancelable: true,
              }),
            );
        });
      expect(preview()).toBeNull();
      // A late pointerup must not resurrect the cancelled gesture.
      await pointer(canvas, "pointerup", 930, 700);
      await act(async () => vi.advanceTimersByTimeAsync(10_100));
      expect(nodes()).toHaveLength(3);
      expect(writes).toBe(0);
    },
  );

  it("opens a new filter on a separate view without changing the source", async () => {
    const owner = await openChartSource();
    await act(async () => flow.actions!.sourceCapability!(owner.data.resultSetId!, true));
    await act(async () => flow.actions!.createFilteredTable!("a"));
    const copy = nodes().at(-1)!;
    expect(copy.id).not.toBe(owner.id);
    expect(copy.data.resultSetId).toBe(owner.data.resultSetId);
    expect(copy.position.x).toBeGreaterThan(owner.position.x);
    const input = host.querySelector<HTMLInputElement>('[aria-label="Значение фильтра 1"]')!;
    expect(input.disabled).toBe(false);
    await act(async () => {
      input.focus();
      for (const value of ["2", "25"]) {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    const filtered = () => {
      const data = nodes().at(-1)!.data;
      return data.visualTable?.filters ?? data.table?.filters;
    };
    expect(filtered()).toBeUndefined();
    await act(async () => input.blur());
    expect(filtered()).toMatchObject([{ op: "contains", value: "25" }]);
    expect(nodes()[0].data).toEqual(owner.data);
  });

  it("persists one SQL owner, hides it on request and restores it with undo", async () => {
    const owner = await openChartSource();
    await act(async () => flow.actions!.createLinkedChart!("a"));
    expect(nodes()).toHaveLength(4);
    expect(nodes().at(-1)?.data).toMatchObject({
      kind: "result",
      linkedTableId: "a",
      view: "chart",
    });
    expect(nodes()[0].data.view).toBe("table");
    const highlighted = () => nodes()
      .filter((node) => node.className === "board-source-related")
      .map((node) => node.id);
    const chartId = nodes().at(-1)!.id;
    expect(highlighted()).toEqual(["a"]);
    const sourceAction = () =>
      host.querySelector<HTMLButtonElement>('[aria-label="Перейти к таблице «Result»"]');
    const row = host.querySelector(".linked-chart-row")!;
    expect(row.querySelector('[aria-label="Источник графика"]')?.textContent).toContain("Result");
    expect(row.querySelector(".linked-chart-count")?.textContent).toBe("1");
    expect(row.querySelector('[aria-label="Создать связанный график"]')).not.toBeNull();
    expect(row.querySelector('[aria-label="Сделать независимым"]')).not.toBeNull();
    await act(async () => sourceAction()!.click());
    expect(sourceAction()).toBeNull();
    expect(highlighted()).toEqual([chartId]);
    expect(host.querySelectorAll(".linked-chart-create")).toHaveLength(1);
    expect(host.querySelector(".linked-chart-settings")?.textContent).toContain(
      "Связанные графики",
    );
    await act(async () => flow.actions!.remove("a"));
    const keep = [...document.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("сохранить источник"),
    );
    await act(async () => keep!.click());
    expect(nodes()).toHaveLength(3);
    expect(nodes().at(-1)?.data.resultSetId).toBe(owner.data.resultSetId);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10100);
    });
    const stored = boards[0].document.nodes;
    expect(stored.some((node) => "className" in node)).toBe(false);
    expect(stored.filter((n) => n.data.resultSetId)).toHaveLength(1);
    expect(stored.find((n) => n.data.linkedTableId)?.data).not.toHaveProperty(
      "source",
    );
    expect(stored.find((n) => n.id === "a")?.data.sourceOnly).toBe(true);
    await history();
    expect(nodes()).toHaveLength(4);
  });
  async function select(ids: string[]) {
    await act(async () =>
      flow.props.onNodesChange!(
        nodes().map((node) => ({
          type: "select",
          id: node.id,
          selected: ids.includes(node.id),
        })),
      ),
    );
  }
  function clipboard(values: Record<string, string> = {}) {
    const data = new Map(Object.entries(values));
    return {
      getData: (key: string) => data.get(key) ?? "",
      setData: (key: string, value: string) => {
        data.set(key, value);
      },
      get types() {
        return [...data.keys()];
      },
    };
  }
  async function event(
    kind: "copy" | "paste",
    data: ReturnType<typeof clipboard>,
    target = host.querySelector(".board-workspace")!,
    prevented = false,
  ) {
    const event = new Event(kind, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: data });
    if (prevented) event.preventDefault();
    await act(async () => target.dispatchEvent(event));
    return event;
  }
  async function copied(ids = ["a", "b"]) {
    await select(ids);
    const data = clipboard();
    expect((await event("copy", data)).defaultPrevented).toBe(true);
    return data;
  }
  async function history(redo = false) {
    await act(async () =>
      pressCanvasHistory(host.querySelector<HTMLElement>(".board-workspace")!, redo),
    );
  }

  it("keeps each dropped SQL result and its local formulas independent after reopening the board", async () => {
    await open("second");
    const first: ResultSet = {
      id: "00000000-0000-4000-8000-000000000011",
      columns: [{ id: "c0", name: "price", type: "Int32" }],
      rowCount: 1,
      byteCount: 4,
      createdAt: "2026-11-20T12:00:00Z",
      source: { connectionId: "demo", sql: "SELECT 100 AS price" },
    };
    const second: ResultSet = {
      ...first,
      id: "00000000-0000-4000-8000-000000000012",
      columns: [{ id: "c0", name: "amount", type: "Int32" }],
      source: { connectionId: "demo", sql: "SELECT 250 AS amount" },
    };
    async function dropResult(result: ResultSet) {
      const toolbar = document.createElement("div");
      const toolbarRoot = createRoot(toolbar);
      await act(async () =>
        toolbarRoot.render(
          createElement(ResultCanvasActions, {
            result,
            disabled: false,
            onNotify: notify,
          }),
        ),
      );
      const transfer = clipboard();
      for (const [type, element] of [
        ["dragstart", toolbar.querySelector("[draggable=true]")!],
        ["drop", host.querySelector(".board-canvas")!],
      ] as const) {
        const event = new MouseEvent(type, {
          bubbles: true,
          cancelable: true,
          clientX: 300,
          clientY: 240,
        });
        Object.defineProperty(event, "dataTransfer", { value: transfer });
        await act(async () => element.dispatchEvent(event));
      }
      await act(async () => toolbarRoot.unmount());
    }

    await dropResult(first);
    const firstId = nodes()[0].id;
    const grid = createResultVisualTable(first);
    grid.columns.push({
      id: "total",
      name: "Total",
      type: "number",
      formula: "[price] * 3",
    });
    await act(async () => flow.actions!.update(firstId, { visualTable: grid }));
    await dropResult(second);
    await act(async () => flow.actions!.inspect(firstId));
    expect(host.querySelector('[aria-label="Перепривязать"]')).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(10_100));
    await open("second");

    const [original, next] = nodes();
    expect(original.data).toMatchObject({
      title: "",
      resultSetId: first.id,
      source: first.source,
      visualTable: grid,
    });
    expect(next.id).not.toBe(firstId);
    expect(next.data).toMatchObject({
      title: "",
      resultSetId: second.id,
      source: second.source,
    });
    expect(next.data.visualTable).toBeUndefined();
    await act(async () => flow.actions!.openSource(firstId));
    expect(openSql).toHaveBeenCalledWith(first.source, "Таблица", {
      kind: "board", boardId: "second", nodeId: firstId, resultSetId: first.id,
    });
  });

  it("pastes an immutable selected snapshot with new identities/internal links, selects it and creates one undo step", async () => {
    await open();
    const data = await copied();
    const before = structuredClone(
      nodes()
        .slice(0, 2)
        .map((node) => node.data),
    );
    await act(async () =>
      flow.actions!.update("a", { title: "Edited after copy" }),
    );
    expect((await event("paste", data)).defaultPrevented).toBe(true);
    const pasted = nodes().filter((node) => node.selected);
    expect(pasted).toHaveLength(2);
    expect(pasted.map((node) => node.position)).toEqual([
      { x: 32, y: 32 },
      { x: 632, y: 32 },
    ]);
    expect(pasted.map((node) => node.data)).toEqual(before);
    expect(pasted.every((node) => !["a", "b", "c"].includes(node.id))).toBe(
      true,
    );
    expect(nodes()[0].data.title).toBe("Edited after copy");
    expect(flow.props.edges).toHaveLength(3);
    expect(flow.props.edges![2]).toMatchObject({
      source: pasted[0].id,
      target: pasted[1].id,
      label: "Related",
      bend: { x: 10, y: 20 },
    });
    expect(flow.props.edges![2].id).not.toBe("internal");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_100);
    });
    expect(writes).toBe(1);
    expect(boards[0].document.nodes).toHaveLength(5);
    await history();
    expect(nodes()).toHaveLength(3);
    expect(nodes()[0].data.title).toBe("Edited after copy");
    await history(true);
    expect(nodes()).toHaveLength(5);
  });

  it("survives a board switch/remount via plain-text clipboard fallback and centers the whole group in the visible viewport", async () => {
    await open();
    const data = await copied();
    const fallback = clipboard({
      "text/plain": data.getData("text/plain").replaceAll("\n", "\r\n"),
    });
    await open("second");
    await event("paste", fallback);
    expect(nodes()).toHaveLength(2);
    // Canvas center (600,500) maps to board (300,250); copied bounds are 1000x200.
    expect(nodes().map((node) => node.position)).toEqual([
      { x: -200, y: 150 },
      { x: 400, y: 150 },
    ]);
    expect(nodes().every((node) => node.selected)).toBe(true);
    expect(flow.props.edges).toHaveLength(1);
    expect(nodes()[0].data).toMatchObject({
      resultSetId: "00000000-0000-4000-8000-000000000001",
      source: { sql: "select 1" },
      sourceRevision: 4,
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_100);
    });
    expect(boards[0].document.nodes).toHaveLength(3);
    expect(boards[1].document.nodes).toHaveLength(2);
  });

  it("staggers repeated pastes with fresh identities and does not overlap after a reload", async () => {
    await open();
    const data = await copied(["a"]);
    await event("paste", data);
    const first = nodes().find((node) => node.selected)!;
    await event("paste", data);
    const second = nodes().find((node) => node.selected)!;
    expect(second.id).not.toBe(first.id);
    expect(second.position).toEqual({ x: 64, y: 64 });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_100);
    });
    await open();
    await event("paste", data);
    expect(nodes().find((node) => node.selected)?.position).toEqual({
      x: 96,
      y: 96,
    });
  });

  it.each(["", "Таблица 1", "Продажи"])(
    "preserves the original table title %j across repeated pastes",
    async (title) => {
      boards[0].document.nodes[0].data.title = title;
      await open();
      const data = await copied(["a"]);
      await event("paste", data);
      await event("paste", data);
      expect(
        nodes()
          .filter((node) => node.data.kind === "result")
          .map((node) => node.data.title),
      ).toEqual([title, title, title]);
    },
  );

  it("leaves native text editing and selected table text alone", async () => {
    await open();
    const data = await copied();
    const section = host.querySelector(".board-workspace")!;
    for (const markup of [
      '<input value="native">',
      "<textarea>native</textarea>",
      '<div contenteditable="">native</div>',
      '<div class="cm-editor"><span>native</span></div>',
      '<div class="monaco-editor"><span>native</span></div>',
    ]) {
      const wrapper = document.createElement("div");
      wrapper.innerHTML = markup;
      section.append(wrapper);
      const target =
        wrapper.querySelector("span") ?? wrapper.firstElementChild!;
      expect((await event("copy", clipboard(), target)).defaultPrevented).toBe(
        false,
      );
      expect((await event("paste", data, target)).defaultPrevented).toBe(false);
      wrapper.remove();
    }
    const text = document.createElement("span");
    text.textContent = "Selected table value";
    section.append(text);
    const range = document.createRange();
    range.selectNodeContents(text);
    window.getSelection()!.addRange(range);
    expect((await event("copy", clipboard())).defaultPrevented).toBe(false);
    expect((await event("paste", data)).defaultPrevented).toBe(false);
    expect(nodes()).toHaveLength(3);
  });

  it("ignores unrelated, malformed and future clipboard data without swallowing paste", async () => {
    await open();
    const valid = await copied();
    const envelope = JSON.parse(valid.getData(mime));
    const invalid = [
      clipboard({ "text/plain": "select * from table" }),
      clipboard({ [mime]: "not-json" }),
      clipboard({ [mime]: JSON.stringify({ ...envelope, version: 999 }) }),
      clipboard({
        [mime]: JSON.stringify({
          ...envelope,
          document: {
            schemaVersion: 1,
            nodes: [
              { ...envelope.document.nodes[0], position: { x: "bad", y: 0 } },
            ],
            edges: [],
          },
        }),
      }),
      clipboard({
        [mime]: JSON.stringify({
          ...envelope,
          document: {
            schemaVersion: 1,
            nodes: envelope.document.nodes,
            edges: [{ id: "dangling", source: "a", target: "missing" }],
          },
        }),
      }),
    ];
    for (const data of invalid)
      expect((await event("paste", data)).defaultPrevented).toBe(false);
    expect(nodes()).toHaveLength(3);
    expect(notify).not.toHaveBeenCalled();
  });

  it("rejects fragments from another project without creating broken snapshot references", async () => {
    await open();
    const data = await copied();
    await open("second", "other-project");
    await event("paste", data);
    expect(nodes()).toHaveLength(0);
    expect(notify).toHaveBeenCalledWith(
      expect.stringContaining("другого проекта"),
      "error",
    );
  });

  it("enforces the destination board limit atomically", async () => {
    await open();
    const data = await copied();
    boards[1].document.nodes = Array.from({ length: 199 }, (_, i) => ({
      id: `existing-${i}`,
      type: "artifact",
      position: { x: i * 2, y: 0 },
      data: { kind: "note", title: `Existing ${i}` },
    }));
    await open("second");
    await event("paste", data);
    expect(nodes()).toHaveLength(199);
    expect(notify).toHaveBeenCalledWith(
      expect.stringContaining("200"),
      "error",
    );
  });

  it("preserves an existing clipboard without a selection and respects a handled event", async () => {
    await open();
    const original = clipboard({ "text/plain": "keep me" });
    expect((await event("copy", original)).defaultPrevented).toBe(false);
    expect(original.getData("text/plain")).toBe("keep me");
    const data = await copied();
    await event("paste", data, undefined, true);
    expect(nodes()).toHaveLength(3);
  });
});
