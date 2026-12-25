// @vitest-environment jsdom
import { pressCanvasHistory } from "./helpers/canvas-history";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  createElement,
  useContext,
  type ContextType,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ReactFlowProps, ResizeParams, Viewport } from "@xyflow/react";
import type { Board } from "../src/shared/types";
import BoardWorkspace from "../src/client/board/BoardWorkspace";
import { saveAutosaveInterval } from "../src/client/autosave-preferences";
import { saveAppearance, saveBoardBackground } from "../src/client/appearance";
import { CanvasChartDetailContext } from "../src/client/board/board-chart-overview";
import { BoardActions } from "../src/client/board/ArtifactNode";
import type { BoardEdgeViewData } from "../src/client/board/BoardEdgeView";
import {
  ProjectSync,
  ProjectSyncContext,
} from "../src/client/agents/ProjectSync";

// XYFlow owns gestures and layout measurement; exercise our actual callbacks,
// persistence and synchronization without asking jsdom to implement a canvas.
const flow = vi.hoisted(() => ({
  props: {} as ReactFlowProps,
  viewport: { x: 0, y: 0, zoom: 1 } as Viewport,
  restored: [] as Viewport[],
  detail: "" as string,
  actions: undefined as ContextType<typeof BoardActions> | undefined,
}));
vi.mock("@xyflow/react", async (original) => {
  const actual = await original<typeof import("@xyflow/react")>();
  const controller = {
    setViewport: async (viewport: Viewport) => {
      flow.viewport = viewport;
      flow.restored.push(viewport);
      flow.props.onMoveEnd?.(null, viewport);
      return true;
    },
    fitView: async () => {
      flow.viewport = { x: 15, y: 30, zoom: 0.8 };
      flow.props.onMoveEnd?.(null, flow.viewport);
      return true;
    },
    getZoom: () => flow.viewport.zoom,
  };
  return {
    ...actual,
    ReactFlow: (props: ReactFlowProps) => {
      flow.props = props;
      flow.actions = useContext(BoardActions);
      flow.detail = useContext(CanvasChartDetailContext).phase;
      return props.children;
    },
    useReactFlow: () => controller,
    useViewport: () => flow.viewport,
    Controls: () => null,
    MiniMap: () => null,
  };
});

const response = (value: unknown) =>
  new Response(JSON.stringify(value), {
    headers: { "Content-Type": "application/json" },
  });

describe("board navigation is local view state", () => {
  let host: HTMLDivElement;
  let root: Root;
  let project: ProjectSync;
  let boards: Board[];
  let patches: unknown[];
  const notify = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    });
    flow.restored = [];
    flow.props = {};
    flow.actions = undefined;
    flow.viewport = { x: 0, y: 0, zoom: 1 };
    boards = ["first", "second"].map((id) => ({
      id,
      name: id,
      revision: 3,
      updatedAt: "2026-11-01T00:00:00.000Z",
      document: {
        schemaVersion: 1,
        nodes: [
          {
            id: "note",
            type: "artifact",
            position: { x: 0, y: 0 },
            data: { kind: "note", title: "Note", text: id },
          },
        ],
        edges: [],
        viewport: { x: 10, y: 20, zoom: 1 },
      },
    }));
    patches = [];
    vi.stubGlobal("fetch", async (path: string, options: RequestInit = {}) => {
      if (path === "/api/boards")
        return response(boards.map(({ document, ...summary }) => summary));
      const board = boards.find((item) => path === `/api/boards/${item.id}`);
      if (!board) throw new Error(`Unexpected request: ${path}`);
      if (options.method === "PATCH") {
        const patch = JSON.parse(options.body as string);
        patches.push(patch);
        board.document = patch.document;
        board.revision++;
      }
      return response(board);
    });
    project = new ProjectSync();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function open(workspace = "workspace-a", board = "first") {
    localStorage.setItem(`miracle:selected-board:${workspace}`, board);
    await act(async () => root.render(null));
    await act(async () =>
      root.render(
        createElement(
          ProjectSyncContext.Provider,
          { value: project },
          createElement(BoardWorkspace, {
            workspaceId: workspace,
            onIncomingConsumed() {},
            onOpenSource() {},
            onNotify: notify,
          }),
        ),
      ),
    );
  }
  async function move(viewport: Viewport) {
    await act(async () => {
      flow.viewport = viewport;
      flow.props.onMoveEnd?.(null, viewport);
    });
  }
  const status = () => host.querySelector('[role="status"]')?.textContent;
  const arrowData = () => flow.props.edges![0].data as BoardEdgeViewData;
  const history = (redo = false) =>
    pressCanvasHistory(host.querySelector<HTMLElement>(".board-workspace")!, redo);
  async function expectNoUndo() {
    await act(async () => project.prepare());
    const document = structuredClone(boards[0].document);
    const previousWrites = patches.length;
    await act(async () => {
      history();
      await project.prepare();
    });
    expect(boards[0].document).toEqual(document);
    expect(patches).toHaveLength(previousWrites);
  }

  it("saves a dirty board at the default ten-second boundary", async () => {
    await open();
    await act(async () => flow.actions!.update("note", { title: "Default interval" }));
    await act(async () => vi.advanceTimersByTimeAsync(9_999));
    expect(patches).toHaveLength(0);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(patches).toHaveLength(1);
    expect(boards[0].document.nodes[0].data.title).toBe("Default interval");
  });

  it("keeps the board canvas free of the document toolbar and saves with its scoped shortcut", async () => {
    await open();
    await act(async () => {
      saveAutosaveInterval("boards", null);
      flow.actions!.update("note", { title: "Manual version" });
    });
    await act(async () => vi.advanceTimersByTimeAsync(15_000));
    expect(patches).toEqual([]);
    expect(host.querySelector(".board-header")).toBeNull();
    expect(host.querySelector('[aria-label="Сохранить"]')).toBeNull();
    const event = new KeyboardEvent("keydown", {
      key: "s", metaKey: true, bubbles: true, cancelable: true,
    });
    await act(async () => host.querySelector(".board-workspace")!.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(true);
    expect(patches).toHaveLength(1);
    expect(boards[0].document.nodes[0].data.title).toBe("Manual version");
  });

  function equalSpacingFixture() {
    boards[0].document.nodes = [
      { id: "left", x: 0 },
      { id: "middle", x: 180 },
      { id: "right", x: 300 },
    ].map(({ id, x }) => ({
      id,
      type: "artifact",
      position: { x, y: 100 },
      width: 100,
      height: 80,
      data: { kind: "note", title: id },
    }));
  }

  it("shows equal gaps while dragging, persists the exact spacing and undoes the whole gesture", async () => {
    equalSpacingFixture();
    await open();
    const drag = (dragging: boolean) =>
      flow.props.onNodesChange!([
        {
          type: "position",
          id: "middle",
          position: { x: 154, y: 100 },
          dragging,
        },
      ]);
    await act(async () => drag(true));
    expect(
      flow.props.nodes!.find((node) => node.id === "middle")!.position,
    ).toEqual({ x: 150, y: 100 });
    expect(host.querySelectorAll(".board-spacing-guide")).toHaveLength(2);
    expect(
      [...host.querySelectorAll(".board-spacing-guide > line:first-child")].map(
        (line) =>
          Number(line.getAttribute("x2")) - Number(line.getAttribute("x1")),
      ),
    ).toEqual([50, 50]);
    expect(host.querySelector(".board-spacing-guide text")).toBeNull();
    await act(async () => {
      drag(false);
      await vi.advanceTimersByTimeAsync(10_200);
    });
    expect(boards[0].document.nodes.map((node) => node.position.x)).toEqual([
      0, 150, 300,
    ]);
    expect(host.querySelector(".board-alignment-guides")).toBeNull();
    await act(async () => {
      history();
      await vi.advanceTimersByTimeAsync(10_200);
    });
    expect(boards[0].document.nodes.map((node) => node.position.x)).toEqual([
      0, 180, 300,
    ]);
  });

  it("disables equal-spacing hints and snapping with Alt during an existing drag", async () => {
    equalSpacingFixture();
    await open();
    await act(async () =>
      flow.props.onNodesChange!([
        {
          type: "position",
          id: "middle",
          position: { x: 154, y: 100 },
          dragging: true,
        },
      ]),
    );
    expect(host.querySelectorAll(".board-spacing-guide")).toHaveLength(2);
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Alt", altKey: true }),
      );
      flow.props.onNodesChange!([
        {
          type: "position",
          id: "middle",
          position: { x: 154, y: 100 },
          dragging: true,
        },
      ]);
    });
    expect(
      flow.props.nodes!.find((node) => node.id === "middle")!.position.x,
    ).toBe(154);
    expect(flow.props.nodes).toHaveLength(3);
    expect(host.querySelector(".board-alignment-guides")).toBeNull();
  });

  const resizeStart = { x: 100, y: 200, width: 400, height: 300 };
  function resizeFixture(
    view: "chart" | "custom" | "table" | "note" = "chart",
  ) {
    const node = boards[0].document.nodes[0];
    node.position = { x: resizeStart.x, y: resizeStart.y };
    node.width = resizeStart.width;
    node.height = resizeStart.height;
    node.data =
      view === "note"
        ? { kind: "note", title: "Note" }
        : {
            kind: "result",
            title: "Chart",
            view,
            resultSetId: "result",
            source: { connectionId: "connection", sql: "select 1" },
          };
    return node;
  }
  async function resizeMove(
    raw: ResizeParams,
    shiftKey: boolean,
    altKey = false,
    tableSize?: { width: number; height: number },
  ) {
    await act(async () => {
      window.dispatchEvent(new MouseEvent("mousemove", { shiftKey, altKey }));
      // XYFlow adds this non-geometric array to onResize, but not onResizeEnd.
      const movingRaw: ResizeParams & { direction: [number, number] } = {
        ...raw,
        direction: [1, 1],
      };
      flow.actions!.resize("note", movingRaw, true, tableSize);
      flow.props.onNodesChange?.([
        { type: "position", id: "note", position: { x: raw.x, y: raw.y } },
        {
          type: "dimensions",
          id: "note",
          dimensions: { width: raw.width, height: raw.height },
          resizing: true,
          setAttributes: true,
        },
      ]);
    });
  }
  async function resizeEnd(raw: ResizeParams) {
    await act(async () => {
      // Mouseup may arrive after Shift was released. Keep the last displayed
      // rectangle instead of applying the now-unconstrained raw dimensions.
      window.dispatchEvent(new MouseEvent("mouseup"));
      flow.actions!.resize("note", raw, false);
      flow.props.onNodesChange?.([
        {
          type: "dimensions",
          id: "note",
          dimensions: { width: raw.width, height: raw.height },
          resizing: false,
        },
      ]);
    });
  }

  it.each(["chart", "custom"] as const)(
    "preserves %s corner ratio through release, save and one undo step",
    async (view) => {
      const original = structuredClone(resizeFixture(view));
      // This nearby target would otherwise independently snap the width to600.
      boards[0].document.nodes.push({
        id: "target",
        type: "artifact",
        position: { x: 700, y: 900 },
        width: 400,
        height: 300,
        data: { kind: "note", title: "Target" },
      });
      await open();
      await act(async () =>
        flow.actions!.resizeStart(
          "note",
          { right: true, bottom: true },
          resizeStart,
        ),
      );
      await resizeMove({ ...resizeStart, width: 500, height: 330 }, true);
      expect(flow.props.nodes![0]).toMatchObject({ width: 500, height: 375 });
      const end = { ...resizeStart, width: 596, height: 330 };
      await resizeMove(end, true);
      expect(flow.props.nodes![0]).toMatchObject({
        width: 596,
        height: 447,
        position: original.position,
      });
      expect(host.querySelector(".board-alignment-guides")).toBeNull();
      await resizeEnd(end);
      await act(async () => project.prepare());
      expect(boards[0].document.nodes[0]).toMatchObject({
        width: 596,
        height: 447,
      });
      await act(async () => history());
      expect(flow.props.nodes![0]).toMatchObject(original);
      await expectNoUndo();
      await act(async () => history(true));
      expect(flow.props.nodes![0]).toMatchObject({ width: 596, height: 447 });
      await act(async () => project.prepare());
      expect(boards[0].document.nodes[0]).toMatchObject({
        width: 596,
        height: 447,
      });
    },
  );

  it("tracks Shift during corner movement and combines it with Alt without creating a copy", async () => {
    resizeFixture();
    await open();
    await act(async () =>
      flow.actions!.resizeStart("note", { left: true, top: true }, resizeStart),
    );
    await resizeMove({ x: 0, y: 170, width: 500, height: 330 }, false);
    expect(flow.props.nodes![0]).toMatchObject({
      position: { x: 0, y: 170 },
      width: 500,
      height: 330,
    });
    await resizeMove({ x: 0, y: 170, width: 500, height: 330 }, true, true);
    expect(flow.props.nodes![0]).toMatchObject({
      position: { x: 0, y: 125 },
      width: 500,
      height: 375,
    });
    await resizeMove({ x: -20, y: 150, width: 520, height: 350 }, false);
    expect(flow.props.nodes![0]).toMatchObject({
      position: { x: -20, y: 150 },
      width: 520,
      height: 350,
    });
    expect(flow.props.nodes).toHaveLength(1);
    await resizeEnd({ x: -20, y: 150, width: 520, height: 350 });
    expect(flow.props.nodes![0]).toMatchObject({ width: 520, height: 350 });
  });

  it("uses Shift on a side handle to turn an existing ellipse into a circle", async () => {
    resizeFixture().data = { kind: "shape", title: "", shape: { type: "ellipse" } };
    await open();
    await act(async () => flow.actions!.resizeStart("note", { left: true }, resizeStart));
    const raw = { ...resizeStart, x: 180, width: 320 };
    await resizeMove(raw, true);
    await resizeEnd(raw);
    expect(flow.props.nodes![0]).toMatchObject({
      position: { x: 180, y: 190 },
      width: 320,
      height: 320,
    });
  });

  it.each(["table", "note"] as const)(
    "keeps Shift corner resizing of %s free",
    async (view) => {
      resizeFixture(view);
      await open();
      await act(async () =>
        flow.actions!.resizeStart(
          "note",
          { right: true, bottom: true },
          resizeStart,
        ),
      );
      const raw = { ...resizeStart, width: 500, height: 330 };
      await resizeMove(raw, true);
      await resizeEnd(raw);
      expect(flow.props.nodes![0]).toMatchObject({ width: 500, height: 330 });
    },
  );

  it("limits table width and stretches rows through release, save and undo", async () => {
    const original = structuredClone(resizeFixture("table"));
    await open();
    await act(async () =>
      flow.actions!.resizeStart(
        "note",
        { right: true, bottom: true },
        resizeStart,
        { width: 455, height: 512 },
      ),
    );
    await resizeMove({ ...resizeStart, width: 600, height: 650 }, false);
    expect(flow.props.nodes![0]).toMatchObject({
      position: original.position,
      width: 455,
      height: 650,
      data: { tableFillHeight: true },
    });
    const raw = { ...resizeStart, width: 600, height: 700 };
    await resizeMove(raw, false, false, { width: 440, height: 497 });
    expect(flow.props.nodes![0]).toMatchObject({
      position: original.position,
      width: 440,
      height: 700,
    });
    await resizeEnd(raw);
    await act(async () => project.prepare());
    expect(boards[0].document.nodes[0]).toMatchObject({
      position: original.position,
      width: 440,
      height: 700,
      data: { tableFillHeight: true },
    });
    await act(async () => history());
    expect(flow.props.nodes![0]).toMatchObject(original);
    expect(flow.props.nodes![0].data.tableFillHeight).toBeUndefined();
    await expectNoUndo();
  });

  it("keeps the saved auto-fit height when only width changes on a short table", async () => {
    const original = structuredClone(resizeFixture("table"));
    await open();
    const visible = { ...resizeStart, height: 112 };
    await act(async () =>
      flow.actions!.resizeStart("note", { right: true }, visible, {
        width: 700,
        height: 112,
      }),
    );
    const raw = { ...visible, width: 450 };
    await resizeMove(raw, false);
    await resizeEnd(raw);
    await act(async () => project.prepare());
    expect(boards[0].document.nodes[0]).toMatchObject({ ...original, width: 450 });
    expect(boards[0].document.nodes[0].data.tableFillHeight).toBeUndefined();
  });

  it("persists fitting a table's height as one undoable change", async () => {
    const node = resizeFixture("table");
    node.data.tableFillHeight = true;
    const original = structuredClone(node);
    await open();
    await act(async () => flow.actions!.fitTableHeight?.("note", 512));
    await act(async () => project.prepare());
    expect(boards[0].document.nodes[0]).toMatchObject({
      position: original.position,
      width: 400,
      height: 512,
    });
    expect(boards[0].document.nodes[0].data.tableFillHeight).toBeUndefined();
    await act(async () => history());
    expect(flow.props.nodes![0]).toMatchObject(original);
    await expectNoUndo();
  });

  it("keeps chart edge resizing free while Shift is held", async () => {
    resizeFixture();
    await open();
    await act(async () =>
      flow.actions!.resizeStart("note", { right: true }, resizeStart),
    );
    const raw = { ...resizeStart, width: 500 };
    await resizeMove(raw, true);
    await resizeEnd(raw);
    expect(flow.props.nodes![0]).toMatchObject({ width: 500, height: 300 });
  });

  it("keeps the board snapshot when an older session left an SQL run pending", async () => {
    const node = resizeFixture("table");
    const saved = structuredClone(node.data);
    localStorage.setItem(
      "miracle:board-refreshes:workspace-a",
      JSON.stringify([
        {
          runId: "legacy-run",
          boardId: "first",
          nodeId: node.id,
          title: saved.title,
          sourceRevision: 0,
          resultSetId: saved.resultSetId,
        },
      ]),
    );
    const fetchBoard = globalThis.fetch;
    const fetch = vi.fn((path: string, options?: RequestInit) =>
      path === "/api/query-runs/legacy-run"
        ? Promise.resolve(
            response({
              id: "legacy-run",
              status: "completed",
              resultSetId: "later-result",
            }),
          )
        : fetchBoard(path, options),
    );
    vi.stubGlobal("fetch", fetch);
    await open();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_200);
    });
    expect(flow.props.nodes![0].data).toMatchObject(saved);
    expect(
      fetch.mock.calls.some(([url]) => url === "/api/query-runs/legacy-run"),
    ).toBe(false);
    expect(patches).toEqual([]);
  });

  it("keeps the recovery copy dialog and its error details available after a board conflict", async () => {
    await open();
    const originalFetch = globalThis.fetch;
    vi.stubGlobal("fetch", (path: string, options: RequestInit = {}) =>
      options.method === "POST"
        ? Promise.resolve(
            new Response(
              JSON.stringify({
                error: "Не удалось сохранить доску",
                details: "SQLITE_BUSY: board write locked",
              }),
              {
                status: 503,
                headers: { "Content-Type": "application/json" },
              },
            ),
          )
        : originalFetch(path, options),
    );
    await act(async () => flow.actions!.update("note", { title: "Local edit" }));
    const remote = structuredClone(boards[0]);
    remote.revision++;
    remote.document.nodes[0].data.title = "Remote edit";
    await act(async () =>
      project.emit({ id: 4, type: "board.updated", data: remote }),
    );
    const copy = [...host.querySelectorAll<HTMLButtonElement>(".board-conflict button")]
      .find(button => button.textContent === "Сохранить копию");
    expect(copy).toBeDefined();
    await act(async () => copy!.click());
    const dialog = document.querySelector('[role="dialog"]')!;
    await act(async () =>
      dialog
        .querySelector("form")!
        .dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        ),
    );
    const alert = dialog.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Не удалось сохранить копию");
    const details = alert?.querySelector<HTMLDetailsElement>("details");
    expect(details).not.toBeNull();
    expect(details?.open).toBe(false);
    expect(details?.querySelector("pre")?.textContent).toContain(
      "SQLITE_BUSY: board write locked",
    );
    expect(dialog.querySelector<HTMLInputElement>("input")?.value).toBe(
      "first — копия",
    );
    expect(
      dialog.querySelector<HTMLButtonElement>('button[type="submit"]')
        ?.disabled,
    ).toBe(false);
    expect(boards).toHaveLength(2);
  });

  it("does not dirty, save or add undo history for navigation or initial measurements", async () => {
    await open();
    expect(status()).toBe("Сохранено");
    await act(async () =>
      flow.props.onNodesChange?.([
        { type: "select", id: "note", selected: true },
        {
          type: "dimensions",
          id: "note",
          dimensions: { width: 360, height: 260 },
        },
      ]),
    );
    // Pan, zoom and minimap/fit all finish through this callback.
    for (const viewport of [
      { x: 140, y: 80, zoom: 1 },
      { x: 140, y: 80, zoom: 0.6 },
      { x: -80, y: -45, zoom: 0.8 },
    ]) {
      await move(viewport);
      expect(status()).toBe("Сохранено");
    }
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_100);
      await project.prepare();
    });
    expect(patches).toEqual([]);
    expect(boards[0].revision).toBe(3);
    expect(boards[0].document.viewport).toEqual({ x: 10, y: 20, zoom: 1 });
    expect(
      localStorage.getItem("miracle:board-draft:workspace-a:first"),
    ).toBeNull();
    await expectNoUndo();
  });

  it("uses the saved overview immediately on large boards and resets it when switching to a smaller board", async () => {
    boards[0].document.nodes = Array.from({ length: 21 }, (_, i) => ({
      id: `chart-${i}`,
      type: "artifact",
      position: { x: i * 600, y: 0 },
      data: {
        kind: "result",
        view: "chart",
        resultSetId: `snapshot-${i}`,
        title: "Доход",
      },
    }));
    boards[1].document.nodes = boards[0].document.nodes.slice(0, 20);
    for (const board of boards) {
      localStorage.setItem(
        `miracle:board-viewport:workspace-a:${board.id}`,
        JSON.stringify({ x: 30, y: 50, zoom: 0.42 }),
      );
    }
    await open();
    expect(flow.detail).toBe("overview");
    await open("workspace-a", "second");
    expect(flow.detail).toBe("full");
    await open();
    expect(flow.detail).toBe("overview");
    expect(patches).toEqual([]);
  });

  it("restores the local camera independently for each board and workspace", async () => {
    await open();
    await move({ x: 140, y: 80, zoom: 0.6 });
    await open("workspace-a", "second");
    expect(flow.viewport).toEqual({ x: 10, y: 20, zoom: 1 });
    await move({ x: -50, y: -20, zoom: 0.8 });
    await open();
    expect(flow.viewport).toEqual({ x: 140, y: 80, zoom: 0.6 });
    await open("workspace-b");
    expect(flow.viewport).toEqual({ x: 10, y: 20, zoom: 1 });
    await open("workspace-a", "second");
    expect(flow.viewport).toEqual({ x: -50, y: -20, zoom: 0.8 });
    expect(patches).toEqual([]);
  });

  it("accepts a remote edit during viewing without a conflict, write-back or camera reset", async () => {
    await open();
    await move({ x: 140, y: 80, zoom: 0.6 });
    const restoresBefore = flow.restored.length;
    boards[0] = {
      ...boards[0],
      revision: 4,
      document: {
        ...boards[0].document,
        nodes: boards[0].document.nodes.map((node) => ({
          ...node,
          data: { ...node.data, text: "agent edit" },
        })),
        viewport: { x: 500, y: 500, zoom: 2 },
      },
    };
    await act(async () =>
      project.emit({
        id: 4,
        type: "board.updated",
        data: structuredClone(boards[0]),
      }),
    );
    expect(flow.props.nodes?.[0].data.text).toBe("agent edit");
    expect(host.querySelector(".board-conflict")).toBeNull();
    expect(status()).toBe("Сохранено");
    expect(flow.restored).toHaveLength(restoresBefore);
    expect(flow.viewport).toEqual({ x: 140, y: 80, zoom: 0.6 });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_100);
      await project.prepare();
    });
    expect(patches).toEqual([]);
    expect(boards[0].revision).toBe(4);
    expect(
      localStorage.getItem("miracle:board-draft:workspace-a:first"),
    ).toBeNull();
  });

  it("keeps selection and opening Markdown or edge properties outside document edits", async () => {
    boards[0].document.nodes[0].data = {
      kind: "markdown",
      title: "Markdown",
      text: "First block",
    };
    boards[0].document.nodes.push({
      id: "other-note",
      type: "artifact",
      position: { x: 400, y: 0 },
      data: { kind: "note", title: "Other note", text: "second block" },
    });
    boards[0].document.edges.push({
      id: "edge",
      source: "note",
      target: "other-note",
      label: "Related",
    });
    const originalDocument = structuredClone(boards[0].document);
    await open();
    await act(async () =>
      flow.props.onNodesChange?.([
        { type: "select", id: "note", selected: true },
      ]),
    );
    expect(
      flow.props.nodes?.filter((node) => node.selected).map((node) => node.id),
    ).toEqual(["note"]);
    await act(async () =>
      flow.props.onNodesChange?.([
        { type: "select", id: "other-note", selected: true },
        {
          type: "dimensions",
          id: "note",
          dimensions: { width: 360, height: 260 },
        },
      ]),
    );
    expect(
      flow.props.nodes?.filter((node) => node.selected).map((node) => node.id),
    ).toEqual(["note", "other-note"]);

    await act(async () => flow.actions!.inspect("note"));
    const title = host.querySelector<HTMLInputElement>(".board-inspector input")!;
    expect(title.value).toBe("");
    expect(title.placeholder).toBe("Без заголовка");
    expect(flow.props.nodes![0].data.title).toBe("Markdown");
    await act(async () =>
      host
        .querySelector<HTMLButtonElement>('[aria-label="Закрыть свойства"]')!
        .click(),
    );
    expect(host.querySelector(".board-inspector")).toBeNull();
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[aria-label="Свойства"]')!.click(),
    );
    expect(host.querySelector(".board-inspector")).not.toBeNull();
    await act(async () =>
      flow.props.onPaneClick?.(new MouseEvent("click") as never),
    );
    expect(host.querySelector(".board-inspector")).toBeNull();
    expect(flow.props.nodes?.some((node) => node.selected)).toBe(false);

    await act(async () => {
      flow.props.onEdgesChange?.([
        { type: "select", id: "edge", selected: true },
      ]);
    });
    expect(flow.props.edges![0].selected).toBe(true);
    await act(async () => {
      flow.props.onEdgeClick?.(
        new MouseEvent("click") as never,
        flow.props.edges![0],
      );
    });
    await act(async () => arrowData().onEdit());
    expect(arrowData().editing).toBe(true);
    await act(async () => arrowData().onFinishEdit());
    await act(async () => arrowData().onClose());
    expect(flow.props.edges![0].selected).toBe(false);
    expect(status()).toBe("Сохранено");
    expect(
      localStorage.getItem("miracle:board-draft:workspace-a:first"),
    ).toBeNull();
    await expectNoUndo();
    const leaving = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(false);

    boards[0] = {
      ...boards[0],
      revision: 4,
      document: {
        ...originalDocument,
        nodes: originalDocument.nodes.map((node) => ({
          ...node,
          data: { ...node.data, title: "Updated by agent" },
        })),
      },
    };
    await act(async () =>
      project.emit({
        id: 4,
        type: "board.updated",
        data: structuredClone(boards[0]),
      }),
    );
    expect(flow.props.nodes?.[0].data.title).toBe("Updated by agent");
    expect(host.querySelector(".board-conflict")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_100);
      await project.prepare();
    });
    expect(patches).toEqual([]);
    expect(boards[0].revision).toBe(4);
    expect(
      localStorage.getItem("miracle:board-draft:workspace-a:first"),
    ).toBeNull();
  });

  it("saves inline edge edits while preserving unrelated appearance fields", async () => {
    boards[0].document.nodes.push({
      id: "other-note",
      type: "artifact",
      position: { x: 400, y: 0 },
      data: { kind: "note", title: "Other note", text: "second block" },
    });
    boards[0].document.edges.push({
      id: "edge",
      source: "note",
      target: "other-note",
      label: "Related",
      appearance: { color: "#91cbb3", width: 2 },
    });
    await open();
    await act(async () => {
      arrowData().onChange({ label: "Related" });
      await project.prepare();
    });
    expect(patches).toEqual([]);
    await act(async () => {
      arrowData().onChange({ label: "Next step" });
      arrowData().onChange({ appearance: { line: "dashed" } });
      await project.prepare();
    });
    expect(patches).toHaveLength(1);
    expect(boards[0].document.edges).toEqual([
      {
        id: "edge",
        source: "note",
        target: "other-note",
        label: "Next step",
        appearance: { color: "#91cbb3", width: 2, line: "dashed" },
      },
    ]);
    const remove = flow.props.onEdgesChange!;
    await act(async () => {
      flow.actions!.update("note", { title: "Latest title" });
      remove([{ type: "remove", id: "edge" }]);
      await project.prepare();
    });
    expect(boards[0].document.nodes[0].data.title).toBe("Latest title");
    expect(boards[0].document.edges).toEqual([]);
  });

  it("selects text without opening properties and still allows opening them explicitly", async () => {
    boards[0].document.nodes[0].data = { kind: "text", title: "Заголовок", text: "Текст" };
    await open();
    await act(async () => {
      flow.props.onNodesChange!([{ type: "select", id: "note", selected: true }]);
      flow.props.onNodeClick!({ target: host } as any, flow.props.nodes![0]);
    });
    expect(flow.props.nodes![0].selected).toBe(true);
    expect(host.querySelector(".board-inspector")).toBeNull();
    await act(async () => flow.actions!.inspect("note"));
    expect(host.querySelector(".board-inspector")).not.toBeNull();
  });

  describe("inspector color history", () => {
    async function inspectColor(label: string) {
      await open();
      await act(async () => flow.actions!.inspect("note"));
      const trigger = host.querySelector<HTMLButtonElement>(
        `.board-inspector button[aria-label="${label}"]`,
      )!;
      async function choose(name: string) {
        const button = [...document.querySelectorAll<HTMLButtonElement>(".miracle-color-picker button")]
          .find(item => (item.getAttribute("aria-label") ?? item.textContent?.trim()) === name);
        expect(button, name).toBeDefined();
        await act(async () => button!.click());
      }
      return {
        open: () => act(async () => trigger.click()),
        choose,
        async close() {
          await choose("Закрыть выбор цвета");
          // Radix restores focus after the portal unmounts.
          await act(async () => vi.advanceTimersByTimeAsync(0));
          expect(document.activeElement).toBe(trigger);
        },
        async history(redo = false) {
          await act(async () => {
            expect(pressCanvasHistory(trigger, redo).defaultPrevented).toBe(true);
          });
        },
      };
    }

    it("changes only the selected fill and restores its theme reference on undo", async () => {
      const shape = { type: "rectangle" as const, fill: "role:card", stroke: "role:border" };
      boards[0].document.nodes[0].data = { kind: "shape", title: "Box", shape };
      const picker = await inspectColor("Цвет · Заливка");
      try {
        await picker.open();
        await picker.choose("Базовый цвет #3B82F6");
        await picker.close();
        await act(async () => { saveAppearance("material-light"); });
        await act(async () => project.prepare());
        expect(boards[0].document.nodes[0].data.shape).toEqual({ ...shape, fill: "#3b82f6" });
        await picker.history();
        expect(flow.props.nodes![0].data.shape).toEqual(shape);
      } finally {
        await act(async () => { saveAppearance("miracle"); });
      }
    });

    it("undoes all live fill choices in one Cmd+Z on the trigger, even across a save", async () => {
      const shape = { type: "rectangle" as const, fill: "#123456", stroke: "#654321" };
      boards[0].document.nodes[0].data = { kind: "shape", title: "Box", shape };
      const picker = await inspectColor("Цвет · Заливка");
      const current = () => flow.props.nodes![0].data.shape;
      await picker.open();
      await picker.choose("Базовый цвет #3B82F6");
      expect(current()).toEqual({ ...shape, fill: "#3b82f6" });
      await act(async () => project.prepare());
      expect(boards[0].document.nodes[0].data.shape?.fill).toBe("#3b82f6");
      await picker.choose("Без заливки");
      expect(current()).toEqual({ ...shape, fill: "transparent" });
      await picker.choose("Базовый цвет #EF4444");
      const final = { ...shape, fill: "#ef4444" };
      expect(current()).toEqual(final);
      await picker.close();
      await picker.history();
      expect(current()).toEqual(shape);
      // Opening and closing without choosing a color keeps the redo branch.
      await picker.open();
      await picker.close();
      await picker.history(true);
      expect(current()).toEqual(final);
    });

    it("starts a separate step on reopening the same picker and includes the Auto reset", async () => {
      resizeFixture("table").data.titleColor = "#123456";
      const picker = await inspectColor("Цвет заголовка");
      const color = () => flow.props.nodes![0].data.titleColor;
      await picker.open();
      await picker.choose("Базовый цвет #3B82F6");
      await picker.close();
      await picker.open();
      await picker.choose("Базовый цвет #EF4444");
      expect(color()).toBe("#ef4444");
      await picker.choose("Авто");
      expect(color()).toBeUndefined();
      await picker.close();
      await picker.history();
      expect(color()).toBe("#3b82f6");
      await picker.history();
      expect(color()).toBe("#123456");
    });

    it("preserves redo when the last swatch restores the original fill", async () => {
      const shape = { type: "rectangle" as const, fill: "#dbeafe", stroke: "#000000" };
      boards[0].document.nodes[0].data = { kind: "shape", title: "Box", shape };
      const picker = await inspectColor("Цвет · Заливка");
      await picker.open();
      await picker.choose("Базовый цвет #EF4444");
      await picker.close();
      await picker.history();
      await picker.open();
      await picker.choose("Базовый цвет #22C55E");
      await picker.choose("Базовый цвет #DBEAFE");
      await picker.close();
      expect(flow.props.nodes![0].data.shape).toEqual(shape);
      await picker.history(true);
      expect(flow.props.nodes![0].data.shape).toEqual({ ...shape, fill: "#ef4444" });
    });
  });

  it("keeps the same dots in Blueprint and adjusts their contrast for a custom board color", async () => {
    await open();
    const canvas = host.querySelector<HTMLElement>(".board-canvas")!;
    const grid = canvas.querySelector<SVGElement>(".react-flow__background")!;
    const color = () => grid.style.getPropertyValue("--xy-background-pattern-color-props");
    const dots = grid.querySelector("pattern")!;
    const pattern = dots.outerHTML;
    expect(dots.querySelector("circle")).not.toBeNull();
    try {
      await act(async () => { saveAppearance("blueprint"); });
      expect(grid.querySelector("pattern")?.outerHTML).toBe(pattern);
      const ink = flow.actions!.canvasInk;
      expect(color()).toContain(ink);
      await act(async () => { saveBoardBackground("#ffffff"); });
      expect(flow.actions!.canvasInk).not.toBe(ink);
      expect(color()).toContain(flow.actions!.canvasInk);
      await act(async () => { saveAppearance("miracle"); });
      expect(color()).not.toContain(flow.actions!.canvasInk);
      expect(canvas.style.getPropertyValue("--xy-background-color")).toBe("#ffffff");
      await act(async () => { await project.prepare(); });
      expect(patches).toEqual([]);
    } finally {
      await act(async () => { saveAppearance("miracle"); saveBoardBackground(); });
    }
  });

  it("changes the canvas and its ink without dirtying the board", async () => {
    await open();
    const canvas = host.querySelector<HTMLElement>(".board-canvas")!;
    const ink = () => canvas.style.getPropertyValue("--canvas-text");
    await act(async () => { saveBoardBackground("#ffffff"); });
    expect(canvas.style.getPropertyValue("--xy-background-color")).toBe("#ffffff");
    const darkInk = ink();
    expect(darkInk).toBeTruthy();
    await act(async () => { saveBoardBackground("#000000"); });
    expect(ink()).not.toBe(darkInk);
    expect(flow.actions!.canvasInk).toBe(ink());
    await act(async () => { saveBoardBackground(); });
    expect(canvas.style.getPropertyValue("--xy-background-color")).toBe("");
    await act(async () => { await project.prepare(); });
    expect(patches).toEqual([]);
  });

  it("keeps sticky notes out of the inspector through actions, toolbar and selection", async () => {
    boards[0].document.nodes.push({
      id: "markdown",
      type: "artifact",
      position: { x: 400, y: 0 },
      data: { kind: "markdown", title: "Наблюдения", text: "Second block" },
    });
    await open();
    await act(async () =>
      flow.props.onNodesChange?.([
        { type: "select", id: "note", selected: true },
      ]),
    );
    await act(async () => flow.actions!.inspect("note"));
    expect(host.querySelector(".board-inspector")).toBeNull();

    const properties = host.querySelector<HTMLButtonElement>(
      '[aria-label="Свойства"]',
    )!;
    expect(properties.disabled).toBe(true);
    expect(properties.getAttribute("aria-pressed")).toBe("false");
    await act(async () => properties.click());
    expect(host.querySelector(".board-inspector")).toBeNull();

    await act(async () => flow.actions!.inspect("markdown"));
    expect(
      host.querySelector<HTMLInputElement>(".board-inspector input")?.value,
    ).toBe("Наблюдения");
    expect(properties.disabled).toBe(false);

    await act(async () =>
      flow.props.onNodesChange?.([
        { type: "select", id: "markdown", selected: false },
        { type: "select", id: "note", selected: true },
      ]),
    );
    expect(host.querySelector(".board-inspector")).toBeNull();
    expect(properties.disabled).toBe(true);
    expect(properties.getAttribute("aria-pressed")).toBe("false");
  });

  it("still saves an actual edit made in Markdown properties", async () => {
    boards[0].document.nodes[0].data = {
      kind: "markdown",
      title: "Markdown",
      text: "First block",
    };
    await open();
    await act(async () => flow.actions!.inspect("note"));
    const title = host.querySelector<HTMLInputElement>(
      ".board-inspector input",
    )!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(title, "Renamed Markdown");
      title.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(status()).toBe("Изменения…");
    await act(async () => history());
    expect(flow.props.nodes![0].data.title).not.toBe("Renamed Markdown");
    await act(async () => history(true));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_100);
      await project.prepare();
    });
    expect(patches).toHaveLength(1);
    expect(boards[0].document.nodes[0].data.title).toBe("Renamed Markdown");
    expect(boards[0].revision).toBe(4);
    expect(status()).toBe("Сохранено");
  });

  it("keeps free-arrow anchor nodes out of documents, selection and history", async () => {
    boards[0].document.edges = [
      {
        id: "free",
        sourcePoint: { x: 80, y: 100 },
        targetPoint: { x: 340, y: 240 },
      },
    ];
    await open();
    const edge = flow.props.edges![0];
    expect(typeof edge.source).toBe("string");
    expect(typeof edge.target).toBe("string");
    const anchors = flow.props.nodes!.filter(
      (node) => node.type === "edge-anchor",
    );
    expect(anchors).toHaveLength(2);
    expect(
      anchors.every(
        (node) => node.hidden && !node.selectable && !node.draggable,
      ),
    ).toBe(true);
    await act(async () => {
      flow.props.onNodesChange?.([
        { type: "select", id: anchors[0].id, selected: true },
        { type: "position", id: anchors[0].id, position: { x: 999, y: 999 } },
        { type: "remove", id: anchors[1].id },
        {
          type: "add",
          item: {
            id: "runtime-extra",
            type: "edge-anchor",
            position: { x: 0, y: 0 },
            data: {},
          },
        },
      ]);
      await project.prepare();
    });
    expect(status()).toBe("Сохранено");
    expect(patches).toEqual([]);
    await expectNoUndo();
    await act(async () => {
      flow.actions!.update("note", { title: "Updated title" });
      await project.prepare();
    });
    expect(boards[0].document.nodes.map((node) => node.id)).toEqual(["note"]);
    expect(boards[0].document.edges).toEqual([
      {
        id: "free",
        sourcePoint: { x: 80, y: 100 },
        targetPoint: { x: 340, y: 240 },
      },
    ]);
  });

  it("commits an arrow drag as one undo step while preserving adjacent edits", async () => {
    boards[0].document.nodes.push({
      id: "other-note",
      type: "artifact",
      position: { x: 600, y: 0 },
      data: { kind: "note", title: "Other", text: "" },
    });
    boards[0].document.edges = [
      { id: "edge", source: "note", target: "other-note", label: "Related" },
    ];
    await open();
    const beforeDrag = arrowData().edge;
    await act(async () => {
      arrowData().onChange({ appearance: { color: "#91cbb3" } });
      flow.actions!.update("note", { title: "Latest title" });
      await project.prepare();
    });
    await act(async () => {
      arrowData().onGeometryChange(
        {
          source: undefined,
          target: undefined,
          sourcePoint: { x: 200, y: 150 },
          targetPoint: { x: 750, y: 150 },
        },
        beforeDrag,
      );
      await project.prepare();
    });
    expect(patches).toHaveLength(2);
    expect(boards[0].document.edges[0]).toEqual({
      id: "edge",
      label: "Related",
      appearance: { color: "#91cbb3" },
      sourcePoint: { x: 200, y: 150 },
      targetPoint: { x: 750, y: 150 },
    });
    expect(boards[0].document.nodes[0].data.title).toBe("Latest title");
    await act(async () => history());
    await act(async () => project.prepare());
    expect(boards[0].document.edges[0]).toEqual({
      ...beforeDrag,
      appearance: { color: "#91cbb3" },
    });
    expect(boards[0].document.nodes[0].data.title).toBe("Latest title");
    await act(async () => history(true));
    await act(async () => project.prepare());
    expect(boards[0].document.edges[0].sourcePoint).toEqual({ x: 200, y: 150 });
    expect(boards[0].document.edges[0].source).toBeUndefined();
  });

  it("discards stale arrow gestures and connections to removed nodes", async () => {
    boards[0].document.edges = [
      {
        id: "edge",
        sourcePoint: { x: 100, y: 100 },
        targetPoint: { x: 600, y: 100 },
      },
    ];
    await open();
    const beforeDrag = arrowData().edge;
    const finishDrag = arrowData().onGeometryChange;
    boards[0] = {
      ...boards[0],
      revision: 4,
      document: {
        ...boards[0].document,
        edges: [{ ...beforeDrag, sourcePoint: { x: 200, y: 300 } }],
      },
    };
    await act(async () =>
      project.emit({
        id: 4,
        type: "board.updated",
        data: structuredClone(boards[0]),
      }),
    );
    await act(async () => {
      finishDrag({ sourcePoint: { x: 999, y: 999 } }, beforeDrag);
      arrowData().onGeometryChange(
        { target: "removed-node", targetPoint: undefined },
        arrowData().edge,
      );
      await project.prepare();
    });
    expect(patches).toEqual([]);
    expect(status()).toBe("Сохранено");
    expect(arrowData().edge.sourcePoint).toEqual({ x: 200, y: 300 });
    expect(arrowData().edge.target).toBeUndefined();
  });

  it("does not show the empty-board prompt when only free arrows remain", async () => {
    boards[0].document.nodes = [];
    boards[0].document.edges = [
      {
        id: "edge",
        sourcePoint: { x: 100, y: 100 },
        targetPoint: { x: 600, y: 100 },
      },
    ];
    await open();
    expect(host.querySelector(".board-canvas-empty")).toBeNull();
  });

  it("saves a manual bend and path together without losing appearance or accepting stale bends", async () => {
    const original = {
      id: "edge",
      sourcePoint: { x: 100, y: 100 },
      targetPoint: { x: 600, y: 100 },
      label: "Related",
      appearance: {
        path: "straight" as const,
        color: "#91cbb3",
        line: "dashed" as const,
        width: 2 as const,
      },
    };
    boards[0].document.edges = [original];
    await open();
    await act(async () => {
      arrowData().onGeometryChange(
        { bend: { x: 40, y: 90 }, appearance: { path: "bezier" } },
        original,
      );
      await project.prepare();
    });
    expect(patches).toHaveLength(1);
    expect(boards[0].document.edges[0]).toEqual({
      ...original,
      bend: { x: 40, y: 90 },
      appearance: { ...original.appearance, path: "bezier" },
    });
    const stale = { ...arrowData().edge, bend: undefined };
    await act(async () => {
      arrowData().onGeometryChange({ labelPosition: 0.8 }, stale);
      await project.prepare();
    });
    expect(patches).toHaveLength(1);
    await act(async () => history());
    await act(async () => project.prepare());
    expect(boards[0].document.edges[0]).toEqual(original);
  });
});
