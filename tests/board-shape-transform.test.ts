// @vitest-environment jsdom
import { pressCanvasHistory } from "./helpers/canvas-history";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  createElement,
  useContext,
  type ChangeEvent,
  type ComponentProps,
  type ContextType,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ReactFlowProps, Viewport } from "@xyflow/react";
import type { Board, BoardNode } from "../src/shared/types";
import BoardWorkspace from "../src/client/board/BoardWorkspace";
import {
  BoardActions,
  type ArtifactFlowNode,
} from "../src/client/board/ArtifactNode";
import { lineEndpointPatch } from "../src/client/board/LineTransformControls";
import { getLineGeometry } from "../src/client/board/shape-geometry";
import { rotatePoint } from "../src/client/board/shape-rotation";
import type { Select } from "../src/client/components/Select";
import {
  ProjectSync,
  ProjectSyncContext,
} from "../src/client/agents/ProjectSync";

// Keep the real workspace, history, drafts and synchronization. Only replace
// canvas measurement and the portal selector, which jsdom cannot lay out.
const flow = vi.hoisted(() => ({
  props: {} as ReactFlowProps,
  viewport: { x: 0, y: 0, zoom: 1 } as Viewport,
  actions: undefined as ContextType<typeof BoardActions> | undefined,
}));
vi.mock("@xyflow/react", async (original) => {
  const actual = await original<typeof import("@xyflow/react")>();
  const controller = {
    setViewport: async (viewport: Viewport) => {
      flow.viewport = viewport;
      flow.props.onMoveEnd?.(null, viewport);
      return true;
    },
    fitView: async () => true,
    getZoom: () => flow.viewport.zoom,
  };
  return {
    ...actual,
    ReactFlow: (props: ReactFlowProps) => {
      flow.props = props;
      flow.actions = useContext(BoardActions);
      return props.children;
    },
    useReactFlow: () => controller,
    useViewport: () => flow.viewport,
    Background: () => null,
    Controls: () => null,
    MiniMap: () => null,
  };
});
vi.mock("../src/client/components/Select", () => ({
  Select: (props: ComponentProps<typeof Select>) =>
    createElement(
      "select",
      {
        "aria-label": props["aria-label"],
        value: props.value,
        disabled: props.disabled,
        onChange: (event: ChangeEvent<HTMLSelectElement>) =>
          props.onValueChange?.(event.currentTarget.value),
      },
      props.options.map((option) =>
        createElement(
          "option",
          { key: option.value, value: option.value, disabled: option.disabled },
          option.label,
        ),
      ),
    ),
}));

const response = (value: unknown) =>
  new Response(JSON.stringify(value), {
    headers: { "Content-Type": "application/json" },
  });

describe("shape transform gestures in the board workspace", () => {
  let host: HTMLDivElement;
  let root: Root;
  let project: ProjectSync;
  let boards: Board[];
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
    flow.props = {};
    flow.actions = undefined;
    flow.viewport = { x: 0, y: 0, zoom: 1 };
    notify.mockClear();
    boards = ["first", "second"].map((id, index) => ({
      id,
      name: id,
      revision: 3,
      updatedAt: "2026-11-01T00:00:00.000Z",
      document: {
        schemaVersion: 1,
        nodes: [
          {
            id: "shape",
            type: "artifact",
            position: { x: 10, y: 20 },
            width: 200,
            height: 100,
            data: {
              kind: "shape",
              title: "Shape",
              shape: { type: "rectangle", rotation: index ? 90 : 30 },
            },
          },
          {
            id: "note",
            type: "artifact",
            position: { x: 400, y: 20 },
            data: { kind: "note", title: "Note", text: "Original" },
          },
          {
            id: "chart",
            type: "artifact",
            position: { x: 400, y: 200 },
            data: { kind: "result", title: "Chart", view: "chart" },
          },
        ],
        edges: [],
        viewport: { x: 10, y: 20, zoom: 1 },
      },
    }));
    vi.stubGlobal("fetch", async (path: string, options: RequestInit = {}) => {
      if (path === "/api/boards")
        return response(boards.map(({ document, ...summary }) => summary));
      const board = boards.find((item) => path === `/api/boards/${item.id}`);
      if (!board) throw new Error(`Unexpected request: ${path}`);
      if (options.method === "PATCH") {
        board.document = JSON.parse(options.body as string).document;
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

  async function open(documentId?: string) {
    await act(async () =>
      root.render(
        createElement(
          ProjectSyncContext.Provider,
          { value: project },
          createElement(BoardWorkspace, {
            workspaceId: "workspace",
            documentId,
            onOpenSource() {},
            onNotify: notify,
          }),
        ),
      ),
    );
  }
  const node = (id = "shape") =>
    flow.props.nodes!.find((item) => item.id === id)! as BoardNode;
  async function history(redo = false) {
    await act(async () =>
      pressCanvasHistory(host.querySelector<HTMLElement>(".board-workspace")!, redo),
    );
  }
  async function expectNoHistory(redo = false) {
    const unchanged = flow.props.nodes;
    await history(redo);
    expect(flow.props.nodes).toEqual(unchanged);
  }
  async function start(id = "shape") {
    let accepted = false;
    await act(async () => {
      accepted = flow.actions!.shapeTransformStart!(id);
    });
    return accepted;
  }
  async function end(cancelled = false) {
    await act(async () => flow.actions!.shapeTransformEnd!("shape", cancelled));
  }
  async function lock(id: string, eventId = 10) {
    await act(async () =>
      project.emit({
        id: eventId,
        type: "agent.work",
        data: {
          locks: [
            {
              target: { kind: "board-node", boardId: "first", id },
              turnId: "turn",
              chatId: "chat",
              startedAt: "now",
            },
          ],
        },
      }),
    );
  }

  it("disables the whole batch when an agent locks one of the selected objects", async () => {
    await open();
    await act(async () => flow.props.onNodesChange?.([
      { type: "select", id: "shape", selected: true },
      { type: "select", id: "note", selected: true },
    ]));
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Общие свойства"]')!.click());
    const color = () => host.querySelector<HTMLInputElement>('[aria-label="HEX · Текст"]')!;
    expect(color().disabled).toBe(false);
    await lock("note");
    expect(color().disabled).toBe(true);
    expect(host.querySelector<HTMLButtonElement>('[aria-label="Цвет · Обводка"]')!.disabled).toBe(true);
    await act(async () => project.emit({ id: 11, type: "agent.work", data: { locks: [] } }));
    expect(color().disabled).toBe(false);
    await expectNoHistory();
  });

  it.each([false, true])(
    "applies each shared shape property to the whole selection in one undo step (saved group: %s)",
    async (grouped) => {
      const membership = grouped ? { groupId: "pair" } : {};
      boards[0].document.nodes = [
        {
          ...membership, id: "box", type: "artifact", position: { x: 10, y: 20 }, width: 200, height: 100,
          data: {
            kind: "shape", title: "First", text: "Alpha",
            shape: {
              type: "rectangle", rotation: 30, fill: "#123456", stroke: "#005599",
              strokeWidth: 1, strokeStyle: "dashed", fontSize: 16, bold: true,
            },
          },
        },
        {
          ...membership, id: "oval", type: "artifact", position: { x: 320, y: 90 }, width: 140, height: 72,
          data: {
            kind: "shape", title: "Second", text: "Beta",
            shape: {
              type: "ellipse", opacity: 0.6, fill: "#ffeedc", stroke: "#992200",
              strokeWidth: 3, fontSize: 24, italic: true, textAlign: "right",
            },
          },
        },
        boards[0].document.nodes[0],
      ];
      const original = structuredClone(boards[0].document.nodes);
      await open();
      const ids = grouped ? ["box"] : ["box", "oval"];
      await act(async () => flow.props.onNodesChange?.(
        ids.map(id => ({ type: "select", id, selected: true })),
      ));
      const properties = host.querySelector<HTMLButtonElement>('button[aria-label="Свойства"]')!;
      expect(properties.disabled).toBe(false);
      await act(async () => properties.click());
      const inspector = host.querySelector('aside[aria-label="Общие свойства"]');
      expect(inspector).not.toBeNull();
      expect(inspector!.querySelector('[aria-label="Цвет · Обводка"]')?.getAttribute("aria-description"))
        .toBe("Разные цвета");
      expect(inspector!.querySelector<HTMLInputElement>('[aria-label="HEX · Обводка"]')?.value).toBe("");
      expect(inspector!.querySelector('[aria-label="Жирный"]')?.getAttribute("aria-pressed")).toBe("mixed");
      const edit = async (label: string, value: string) => {
        const input = inspector!.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
        await act(async () => {
          input.focus();
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
          input.dispatchEvent(new Event("input", { bubbles: true }));
          input.dispatchEvent(new Event("change", { bubbles: true }));
        });
        await act(async () => input.blur());
      };
      await edit("Толщина обводки", "5");
      await edit("Размер текста", "32");
      await act(async () => project.prepare());
      const withStroke = structuredClone(original);
      for (const shape of withStroke.slice(0, 2)) shape.data.shape!.strokeWidth = 5;
      const withText = structuredClone(withStroke);
      for (const shape of withText.slice(0, 2)) shape.data.shape!.fontSize = 32;
      expect(boards[0].document.nodes).toEqual(withText);

      const expectShapes = (expected: BoardNode[]) => {
        for (const item of expected) expect(node(item.id).data.shape).toEqual(item.data.shape);
      };
      await history();
      expectShapes(withStroke);
      await history();
      expectShapes(original);
      await history(true);
      expectShapes(withStroke);
      await history(true);
      expectShapes(withText);
    },
  );

  describe("shared formatting in the selection toolbar", () => {
    async function select(...ids: string[]) {
      await open();
      await act(async () => flow.props.onNodesChange?.(
        ids.map(id => ({ type: "select", id, selected: true })),
      ));
    }

    function toolbar() {
      expect(host.querySelector('aside[aria-label="Общие свойства"]')).toBeNull();
      const bars = host.querySelectorAll<HTMLElement>('[role="toolbar"].board-alignment-toolbar');
      expect(bars).toHaveLength(1);
      return bars[0];
    }

    const control = (label: string) =>
      toolbar().querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

    it.each([false, true])(
      "formats both shapes directly and restores both with one Ctrl+Z (saved group: %s)",
      async grouped => {
        const [box, note] = boards[0].document.nodes;
        box.data.text = "Alpha";
        const oval: BoardNode = {
          id: "oval", type: "artifact", position: { x: 260, y: 20 }, width: 120, height: 100,
          data: {
            kind: "shape", title: "Oval", text: "Beta", shape: { type: "ellipse", fill: "#ffaa00" },
            textRuns: [{ start: 0, end: 2, bold: true, underline: true }],
          },
        };
        if (grouped) box.groupId = oval.groupId = "pair";
        boards[0].document.nodes = [box, oval, note];
        const original = structuredClone(boards[0].document.nodes);
        await select(...(grouped ? ["shape"] : ["shape", "oval"]));
        expect(control(grouped ? "Разгруппировать" : "Сгруппировать")).toBeTruthy();
        expect(control("Тип фигуры")?.getAttribute("aria-description")).toBe("Разные типы");
        expect(control("Стиль обводки")).toBeTruthy();
        expect(control("Заливка")?.getAttribute("aria-description")).toBe("Разные цвета");
        expect(control("Жирный")?.getAttribute("aria-pressed")).toBe("mixed");

        await act(async () => control("Жирный")!.click());
        expect(control("Жирный")?.getAttribute("aria-pressed")).toBe("true");
        await act(async () => project.prepare());
        const edited = structuredClone(original);
        for (const item of edited.slice(0, 2)) item.data.shape!.bold = true;
        edited[1].data.textRuns = [{ start: 0, end: 2, underline: true }];
        expect(boards[0].document.nodes).toEqual(edited);

        await act(async () => {
          const canvas = host.querySelector<HTMLElement>(".board-workspace")!;
          canvas.focus();
          canvas.dispatchEvent(new KeyboardEvent("keydown", {
            key: "z", code: "KeyZ", ctrlKey: true, bubbles: true, cancelable: true,
          }));
        });
        await act(async () => project.prepare());
        expect(boards[0].document.nodes).toEqual(original);
      },
    );

    it("shows only common controls for a mixed group and hides them while one member is locked", async () => {
      const [shape, note] = boards[0].document.nodes;
      shape.groupId = note.groupId = "pair";
      await select("shape");
      expect(control("Разгруппировать")).toBeTruthy();
      expect(control("Курсив")).toBeTruthy();
      expect(control("Размер текста")).toBeTruthy();
      expect(control("Стиль обводки")).toBeNull();
      expect(control("Выравнивание текста")).toBeNull();

      await lock("note");
      expect(control("Разгруппировать")?.disabled).toBe(true);
      expect(control("Курсив")).toBeNull();
      expect(control("Размер текста")).toBeNull();
      expect(control("Цвет текста")).toBeNull();
      await act(async () => project.emit({ id: 11, type: "agent.work", data: { locks: [] } }));
      expect(control("Курсив")).toBeTruthy();
      await expectNoHistory();
    });

    it("keeps selection actions without partial formatting for a shape and a chart", async () => {
      await select("shape", "chart");
      expect(control("Сгруппировать")).toBeTruthy();
      expect(control("Стиль обводки")).toBeNull();
      expect(control("Заливка")).toBeNull();
      expect(control("Жирный")).toBeNull();
      expect(control("Цвет текста")).toBeNull();
    });

    it.each(["shape", "image"])("shares border and radius but no crop for an image and a %s", async kind => {
      vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
      const photo: BoardNode = {
        id: "photo", type: "artifact", position: { x: 400, y: 120 }, width: 180, height: 100,
        data: { kind: "image", title: "Лес", image: {
          id: "a".repeat(64), name: "forest.png", mimeType: "image/png", size: 125, cornerRadius: 4,
        } },
      };
      const peer = kind === "image" ? {
        ...photo, id: "peer", position: { x: 100, y: 120 },
        data: { ...photo.data, image: { ...photo.data.image!, cornerRadius: { percent: 30 } } },
      } : boards[0].document.nodes[0];
      boards[0].document.nodes = [photo, peer];
      await select(photo.id, peer.id);
      expect(control("Граница")).toBeTruthy();
      expect(control("Обрезать изображение")).toBeNull();
      expect(control("Заменить изображение")).toBeNull();
      expect(control("Цвет текста")).toBeNull();
      const radius = control("Скругление углов")!;
      expect(radius.getAttribute("aria-description")).toBe("Разные радиусы");
      await act(async () => {
        radius.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
      });
      const menu = document.getElementById(radius.getAttribute("aria-controls")!)!;
      const input = menu.querySelector<HTMLInputElement>('input[type="number"]')!;
      expect(input.value).toBe("");
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "20");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(node(photo.id).data.image?.cornerRadius).toBe(20);
      if (kind === "image") expect(node(peer.id).data.image?.cornerRadius).toBe(20);
      else expect(node(peer.id).data.shape?.cornerRadius).toBe(20);
    });
  });

  it.each(["rectangle", "line"] as const)(
    "batches several %s rotation previews into one saved undo and redo step",
    async (type) => {
      boards[0].document.nodes[0].data.shape!.type = type;
      await open();
      expect(await start()).toBe(true);
      for (const rotation of [45, 75, 105]) {
        await act(async () =>
          flow.actions!.shapeTransform!("shape", { rotation }),
        );
        expect(node().data.shape!.rotation).toBe(rotation);
        await expectNoHistory();
      }
      await end();
      await act(async () => project.prepare());
      expect(boards[0].document.nodes[0].data.shape!.rotation).toBe(105);

      await history();
      expect(node().data.shape!.rotation).toBe(30);
      await expectNoHistory();
      await history(true);
      expect(node().data.shape!.rotation).toBe(105);
      await expectNoHistory(true);
    },
  );

  it("rotates a cropped image as one edit while keeping the local frame, crop and border", async () => {
    const image = {
      id: "c".repeat(64), name: "view.png", size: 125, mimeType: "image/png" as const,
      crop: { x: 0.1, y: 0.2, width: 0.4, height: 0.4 }, cornerRadius: 16, borderWidth: 3,
    };
    const source = boards[0].document.nodes[0];
    source.data = { kind: "image", image, title: "Снимок" };
    await open();
    expect(await start()).toBe(true);
    for (const rotation of [15, 60, 90])
      await act(async () => flow.actions!.shapeTransform!("shape", { rotation }));
    await end();
    expect(node()).toMatchObject({
      position: { x: 60, y: -30 }, width: 100, height: 200,
      data: { image, rotation: 90, shapeFrame: { x: -50, y: 50, width: 200, height: 100 } },
    });
    await act(async () => project.prepare());
    expect(boards[0].document.nodes[0]).toEqual({
      ...source, data: { ...source.data, rotation: 90 },
    });
    await history();
    expect(node().data).toEqual(source.data);
    await expectNoHistory();
    await history(true);
    expect(node().data.rotation).toBe(90);
    expect(await start()).toBe(true);
    await act(async () => flow.actions!.shapeTransform!("shape", { rotation: 135 }));
    await end(true);
    expect(node().data.rotation).toBe(90);
    expect(node().data.image).toEqual(image);
  });

  it("records a text rotation as one edit and preserves the local size and text through undo", async () => {
    const text = boards[0].document.nodes[0];
    text.data = { kind: "text", title: "", text: "Текст", textStyle: { fontSize: 16, sizing: "auto" } };
    text.height = 20;
    await open();
    expect(await start()).toBe(true);
    for (const rotation of [20, 45, 90])
      await act(async () => flow.actions!.shapeTransform!("shape", { rotation }));
    await end();
    expect(node().data.rotation).toBe(90);
    expect(node().width).toBe(20);
    await act(async () => project.prepare());
    expect(boards[0].document.nodes[0]).toMatchObject({
      position: { x: 10, y: 20 }, width: 200, height: 20,
      data: { kind: "text", rotation: 90, text: "Текст" },
    });
    expect(boards[0].document.nodes[0].data).not.toHaveProperty("shapeFrame");
    await history();
    expect(node().data.rotation).toBeUndefined();
    await expectNoHistory();
    await history(true);
    expect(node().data.rotation).toBe(90);
    expect(await start()).toBe(true);
    await act(async () => flow.actions!.shapeTransform!("shape", { rotation: 180 }));
    await end(true);
    expect(node().data.rotation).toBe(90);
    expect(await start()).toBe(true);
    await act(async () => flow.actions!.shapeTransform!("shape", {
      rectangle: { x: 5, y: 25, width: 210, height: 20 }, sides: { right: true },
    }));
    await end();
    expect(node().height).toBe(210);
    expect(node().data.textStyle?.sizing).toBe("height");
    await history();
    expect(node().data.textStyle?.sizing).toBe("auto");
    expect(node().height).toBe(200);
  });

  it("cancels only rotation and geometry, retaining unrelated edits", async () => {
    await open();
    const original = structuredClone(node());
    expect(await start()).toBe(true);
    await act(async () =>
      flow.actions!.shapeTransform!("shape", {
        rotation: 75,
        rectangle: { x: -20, y: 30, width: 300, height: 150 },
      }),
    );
    await act(async () => {
      flow.actions!.update("note", { text: "Changed independently" });
      flow.actions!.update("shape", {
        shape: { ...node().data.shape!, fill: "#123456" },
      });
    });
    await end(true);
    expect(node().position).toEqual(original.position);
    expect(node().width).toBe(original.width);
    expect(node().height).toBe(original.height);
    expect(node().data.shape!.rotation).toBe(30);
    expect(node().data.shape!.fill).toBe("#123456");
    expect(node("note").data.text).toBe("Changed independently");
    await act(async () => {
      flow.actions!.shapeTransform!("shape", { rotation: 180 });
      flow.actions!.shapeTransformEnd!("shape", false);
    });
    expect(node().data.shape!.rotation).toBe(30);
    await act(async () => project.prepare());
    expect(boards[0].document.nodes[0].data.shape!.rotation).toBe(30);
    expect(boards[0].document.nodes[1].data.text).toBe("Changed independently");
  });

  it("does not create an undo step when a gesture is cancelled", async () => {
    await open();
    expect(await start()).toBe(true);
    await act(async () =>
      flow.actions!.shapeTransform!("shape", { rotation: 180 }),
    );
    await end(true);
    expect(node().data.shape!.rotation).toBe(30);
    await expectNoHistory();
    await expectNoHistory(true);
  });

  it("keeps line endpoint direction changes in the same cancellable undo step", async () => {
    boards[0].document.nodes[0].data.shape = {
      type: "line",
      lineDirection: "vertical",
      rotation: 30,
    };
    await open();
    expect(await start()).toBe(true);
    await act(async () =>
      flow.actions!.shapeTransform!("shape", {
        lineDirection: "horizontal",
        rotation: 120,
        rectangle: { x: 15, y: 25, width: 220, height: 100 },
      }),
    );
    expect(node().data.shape!.lineDirection).toBe("horizontal");
    await end(true);
    expect(node().data.shape!.lineDirection).toBe("vertical");
    expect(node().data.shape!.rotation).toBe(30);
    await expectNoHistory();
    expect(await start()).toBe(true);
    await act(async () =>
      flow.actions!.shapeTransform!("shape", {
        lineDirection: "horizontal",
        rotation: 120,
        rectangle: { x: 15, y: 25, width: 220, height: 100 },
      }),
    );
    await end();
    await history();
    expect(node().data.shape!.lineDirection).toBe("vertical");
    await history(true);
    expect(node().data.shape!.lineDirection).toBe("horizontal");
    await act(async () => project.prepare());
    expect(boards[0].document.nodes[0].data.shape!.lineDirection).toBe(
      "horizontal",
    );
  });

  it.each(["vertical", "diagonal-up", "diagonal-down"] as const)(
    "restores a %s line when its endpoint is dragged away and back",
    async (lineDirection) => {
      boards[0].document.nodes[0].data.shape = {
        type: "line",
        lineDirection,
        rotation: 30,
      };
      const original = structuredClone(boards[0].document.nodes[0]);
      const shape = original.data.shape!;
      const rectangle = {
        ...original.position,
        width: original.width!,
        height: original.height!,
      };
      const localEnd = getLineGeometry(
        shape,
        rectangle.width,
        rectangle.height,
      ).end;
      const rotatedEnd = rotatePoint(
        localEnd,
        { x: rectangle.width / 2, y: rectangle.height / 2 },
        shape.rotation!,
      );
      const originalEnd = {
        x: rectangle.x + rotatedEnd.x,
        y: rectangle.y + rotatedEnd.y,
      };
      await open();
      expect(await start()).toBe(true);
      for (const requested of [
        { x: originalEnd.x + 30, y: originalEnd.y + 20 },
        originalEnd,
      ]) {
        await act(async () =>
          flow.actions!.shapeTransform!(
            "shape",
            lineEndpointPatch(shape, rectangle, "end", requested),
          ),
        );
      }
      await end();
      await act(async () => project.prepare());
      expect(boards[0].document.nodes[0]).toEqual(original);
      await expectNoHistory();
    },
  );

  it("undoes the transform without reverting edits made during its preview", async () => {
    await open();
    expect(await start()).toBe(true);
    await act(async () =>
      flow.actions!.shapeTransform!("shape", { rotation: 75 }),
    );
    await act(async () => {
      flow.actions!.update("note", { text: "Changed independently" });
      flow.actions!.update("shape", {
        shape: { ...node().data.shape!, fill: "#123456" },
      });
    });
    await end();
    await history();
    expect(node().data.shape!.rotation).toBe(30);
    expect(node().data.shape!.fill).toBe("#123456");
    expect(node("note").data.text).toBe("Changed independently");
    await history(true);
    expect(node().data.shape!.rotation).toBe(75);
    expect(node().data.shape!.fill).toBe("#123456");
    expect(node("note").data.text).toBe("Changed independently");
  });

  it("saves a resize of a rotated shape as one undoable change", async () => {
    await open();
    const original = structuredClone(node());
    expect(await start()).toBe(true);
    for (const width of [240, 280, 320])
      await act(async () =>
        flow.actions!.shapeTransform!("shape", {
          rectangle: { x: -15, y: 45, width, height: 160 },
        }),
      );
    await end();
    await act(async () => project.prepare());
    expect(boards[0].document.nodes[0]).toMatchObject({
      position: { x: -15, y: 45 },
      width: 320,
      height: 160,
      data: { shape: { rotation: 30 } },
    });
    await history();
    expect(node().position).toEqual(original.position);
    expect(node().width).toBe(original.width);
    expect(node().height).toBe(original.height);
    await expectNoHistory();
    await history(true);
    const rendered = node() as ArtifactFlowNode;
    const frame = rendered.data.shapeFrame!;
    expect(rendered.position.x + frame.x).toBeCloseTo(-15);
    expect(rendered.position.y + frame.y).toBeCloseTo(45);
    expect(frame.width).toBe(320);
    expect(frame.height).toBe(160);
    expect(node().data.shape!.rotation).toBe(30);
  });

  it("leaves a conflicted draft unchanged", async () => {
    const draft = structuredClone(boards[0].document);
    draft.nodes[0].data.shape!.rotation = 60;
    localStorage.setItem(
      "miracle:board-draft:workspace:first",
      JSON.stringify({ baseRevision: 2, document: draft }),
    );
    await open();
    expect(await start()).toBe(false);
    await act(async () => {
      flow.actions!.shapeTransform!("shape", { rotation: 180 });
      flow.actions!.shapeTransformEnd!("shape", false);
    });
    expect(node().data.shape!.rotation).toBe(60);
    await expectNoHistory();
  });

  it("rejects charts, notes, missing nodes and agent-locked shapes", async () => {
    await open();
    for (const id of ["chart", "note", "missing"])
      expect(await start(id)).toBe(false);
    await lock("shape");
    expect(await start()).toBe(false);
    await act(async () => {
      flow.actions!.shapeTransform!("shape", { rotation: 180 });
      flow.actions!.shapeTransformEnd!("shape", false);
    });
    expect(node().data.shape!.rotation).toBe(30);
    await expectNoHistory();
  });

  it("ignores stale gesture events when an agent takes ownership", async () => {
    await open();
    expect(await start()).toBe(true);
    await act(async () =>
      flow.actions!.shapeTransform!("shape", { rotation: 120 }),
    );
    await lock("shape");
    expect(node().data.shape!.rotation).toBe(30);
    await act(async () => {
      flow.actions!.shapeTransform!("shape", { rotation: 180 });
      flow.actions!.shapeTransformEnd!("shape", false);
    });
    expect(node().data.shape!.rotation).toBe(30);
    await expectNoHistory();
    await act(async () =>
      project.emit({ id: 11, type: "agent.work", data: { locks: [] } }),
    );
    expect(await start()).toBe(true);
    await end(true);
  });

  it("does not apply events from the previous board to an identical node id", async () => {
    await open("first");
    expect(await start()).toBe(true);
    const previousActions = flow.actions!;
    await act(async () =>
      previousActions.shapeTransform!("shape", { rotation: 120 }),
    );
    await open("second");
    expect(flow.actions!.boardId).toBe("second");
    expect(node().data.shape!.rotation).toBe(90);
    await act(async () => {
      previousActions.shapeTransform!("shape", { rotation: 180 });
      previousActions.shapeTransformEnd!("shape", false);
    });
    expect(node().data.shape!.rotation).toBe(90);
    await expectNoHistory();
    expect(await start()).toBe(true);
    await end(true);
  });
});
