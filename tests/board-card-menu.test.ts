// @vitest-environment jsdom
import {
  act,
  createElement,
  useContext,
  type ContextType,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ReactFlow } from "@xyflow/react";
import ArtifactNode, { BoardActions } from "../src/client/board/ArtifactNode";
import { canvasTextEditEvent } from "../src/client/board/canvas-text-edit";
import BoardCardMenu from "../src/client/board/BoardCardMenu";
import { toBoardFlow } from "../src/client/board/edge-flow";
import {
  preserveTableTextMenu,
  useBoardTableMenu,
  type BoardTableMenuItem,
} from "../src/client/board/board-table-menu";
import type { BoardDocument, BoardNodeData } from "../src/shared/types";

let host: HTMLDivElement;
let root: Root;
const inspect = vi.fn(),
  openSource = vi.fn(),
  remove = vi.fn();
const id = "price-distribution";

type CardProps = Partial<ContextType<typeof BoardActions>> & {
  data?: BoardNodeData;
  contents?: ReactNode;
  slideText?: boolean;
};
function Card({ data, contents, slideText, ...overrides }: CardProps) {
  const actions = {
    ...useContext(BoardActions),
    editable: true,
    inspect,
    openSource,
    remove,
    ...overrides,
  };
  return createElement(BoardCardMenu, {
    slideText,
    children: createElement("article", {}, createElement("svg"), contents),
    id,
    data: data ?? {
      kind: "result",
      view: "chart",
      title: "Цены",
      source: { connectionId: "demo", sql: "SELECT price" },
    },
    actions,
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  host = document.body.appendChild(document.createElement("div"));
  host.className = "board-workspace";
  const node = host.appendChild(document.createElement("div"));
  node.className = "react-flow__node";
  node.tabIndex = 0;
  root = createRoot(node);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function rightClick(target: Element) {
  const event = new MouseEvent("contextmenu", {
    button: 2,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => target.dispatchEvent(event));
  return event;
}

async function open(overrides: CardProps = {}) {
  await act(async () => root.render(createElement(Card, overrides)));
  expect((await rightClick(host.querySelector("svg")!)).defaultPrevented).toBe(
    true,
  );
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
}

const nodeTypes = { artifact: ArtifactNode };
const framedTable: BoardDocument = {
  schemaVersion: 1,
  edges: [],
  nodes: [
    {
      id: "frame",
      type: "artifact",
      position: { x: 0, y: 0 },
      width: 480,
      height: 300,
      data: {
        kind: "frame",
        title: "Каталог на доске",
        frame: {
          layout: "free",
          childIds: ["table"],
          padding: 20,
          gap: 0,
          background: "#ffffff",
        },
      },
    },
    {
      id: "table",
      type: "artifact",
      position: { x: 20, y: 20 },
      width: 400,
      height: 230,
      data: { kind: "table", title: "Каталог" },
    },
  ],
};

async function renderFrameCanvas(
  overrides: Partial<ContextType<typeof BoardActions>> = {},
) {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  function Canvas() {
    return createElement(
      BoardActions.Provider,
      {
        value: {
          ...useContext(BoardActions),
          editable: true,
          inspect,
          remove,
          ...overrides,
        },
      },
      createElement(ReactFlow, {
        nodes: toBoardFlow(framedTable, new Set()).nodes,
        width: 800,
        height: 600,
        nodeTypes,
      }),
    );
  }
  await act(async () => root.render(createElement(Canvas)));
}

it.each([false, true])(
  "opens the frame menu independently of a member card (presentation=%s)",
  async (presentation) => {
    await renderFrameCanvas({ presentation });
    const frame = host.querySelector(".board-artifact-frame")!;
    expect((await rightClick(frame)).defaultPrevented).toBe(true);
    const frameMenu = document.querySelector('[role="menu"]')!;
    expect(frameMenu.getAttribute("aria-label")).toBe("Действия с фреймом");
    const [properties, removeFrame] = frameMenu.querySelectorAll<HTMLElement>(
      '[role="menuitem"]',
    );
    expect(properties.textContent).toBe("Свойства фрейма");
    expect(removeFrame.textContent).toBe("Удалить фрейм");
    expect(removeFrame.querySelector("svg")).toBeNull();
    await act(async () => properties.click());
    expect(inspect).toHaveBeenLastCalledWith("frame");

    const table = host.querySelector(".board-artifact-table")!;
    await rightClick(table);
    const tableMenu = document.querySelector('[role="menu"]')!;
    const tableProperties =
      tableMenu.querySelector<HTMLElement>('[role="menuitem"]')!;
    await act(async () => tableProperties.click());
    expect(inspect).toHaveBeenLastCalledWith("table");
  },
);

it("offers both table shortcuts on editable boards and falls back to direct creation without placement", async () => {
  const createLinkedChart = vi.fn();
  const createFilteredTable = vi.fn();
  const actions = { createLinkedChart, createFilteredTable };
  await renderFrameCanvas(actions);
  const shortcut = ".board-artifact-table .board-table-shortcuts button";
  const buttons = host.querySelectorAll<HTMLButtonElement>(shortcut);
  expect(buttons).toHaveLength(2);
  for (const button of buttons) {
    expect(button.textContent).toBe("");
    expect(button.querySelector("svg")).not.toBeNull();
    await act(async () => button.click());
  }
  expect(createLinkedChart).toHaveBeenCalledExactlyOnceWith("table");
  expect(createFilteredTable).toHaveBeenCalledExactlyOnceWith("table");
  await renderFrameCanvas({ ...actions, editable: false });
  expect(host.querySelector(shortcut)).toBeNull();
  await renderFrameCanvas({ ...actions, canEditNode: () => false });
  expect(host.querySelector(shortcut)).toBeNull();
  await renderFrameCanvas({ ...actions, presentation: true });
  expect(host.querySelector(shortcut)).toBeNull();
});

const tableShortcuts = [
  ["chart", "Создать связанный график"],
  ["filtered-table", "Создать таблицу с фильтрами"],
] as const;

it.each(tableShortcuts)(
  "starts %s placement once per pointer press or keyboard activation",
  async (kind, label) => {
    const startCardPlacement = vi.fn();
    const createLinkedChart = vi.fn();
    const createFilteredTable = vi.fn();
    await renderFrameCanvas({
      startCardPlacement,
      createLinkedChart,
      createFilteredTable,
    });
    const button = host.querySelector<HTMLButtonElement>(
      `.board-table-shortcuts button[aria-label="${label}"]`,
    )!;
    const pointer = {
      bubbles: true,
      cancelable: true,
      pointerId: 1,
      pointerType: "mouse",
      isPrimary: true,
    };
    await act(async () => {
      button.dispatchEvent(
        new PointerEvent("pointerdown", { ...pointer, buttons: 1 }),
      );
      button.dispatchEvent(new PointerEvent("pointerup", pointer));
      button.dispatchEvent(
        new MouseEvent("click", { bubbles: true, detail: 1 }),
      );
    });
    expect(startCardPlacement).toHaveBeenCalledExactlyOnceWith(
      "table",
      kind,
      expect.objectContaining({ type: "pointerdown" }),
    );
    await act(async () => button.click());
    expect(startCardPlacement).toHaveBeenCalledTimes(2);
    expect(startCardPlacement).toHaveBeenLastCalledWith(
      "table",
      kind,
      expect.objectContaining({ type: "click" }),
    );
    expect(createLinkedChart).not.toHaveBeenCalled();
    expect(createFilteredTable).not.toHaveBeenCalled();
  },
);

it("keeps frame properties available on a read-only board", async () => {
  await renderFrameCanvas({ editable: false });
  await rightClick(host.querySelector(".board-artifact-frame")!);
  const items = [...document.querySelectorAll('[role="menuitem"]')];
  expect(items.map((item) => item.textContent)).toEqual(["Свойства фрейма"]);
});

it("keeps frame editing actions out of presentation playback", async () => {
  await renderFrameCanvas({ editable: false, presentation: true });
  await rightClick(host.querySelector(".board-artifact-frame")!);
  expect(document.querySelector('[role="menu"]')).toBeNull();
});

it("disables frame deletion while a member prevents removal", async () => {
  await renderFrameCanvas({ canRemoveNode: (id) => id !== "frame" });
  await rightClick(host.querySelector(".board-artifact-frame")!);
  const items = [...document.querySelectorAll('[role="menuitem"]')];
  expect(
    items
      .filter((item) => item.getAttribute("aria-disabled") === "true")
      .map((item) => item.textContent),
  ).toEqual(["Удалить фрейм"]);
});

it.each([
  ["Свойства графика", inspect],
  ["Открыть исходный SQL", openSource],
  ["Удалить блок", remove],
] as const)(
  "routes %s to the chart under the pointer",
  async (label, action) => {
    const items = await open();
    await act(async () =>
      items.find((item) => item.textContent === label)!.click(),
    );
    expect(action).toHaveBeenCalledExactlyOnceWith(id);
    expect(document.querySelector('[role="menu"]')).toBeNull();
  },
);

it("keeps inspection and SQL available when the card cannot be deleted", async () => {
  const items = await open({
    canRemoveNode: () => false,
  });
  expect(
    items
      .filter((item) => item.getAttribute("aria-disabled") === "true")
      .map((item) => item.textContent),
  ).toEqual(["Удалить блок"]);
});

it("exposes only inspection and source in a read-only workspace", async () => {
  const items = await open({ editable: false });
  expect(items.map((item) => item.textContent)).toEqual([
    "Свойства графика",
    "Открыть исходный SQL",
  ]);
});

it("focuses the title when properties are already open for a different chart", async () => {
  const fields = host.appendChild(document.createElement("div"));
  fields.className = "board-card-heading-fields";
  const title = fields.appendChild(document.createElement("input"));
  const items = await open();
  await act(async () => items[0].click());
  await vi.waitFor(() => expect(document.activeElement).toBe(title));
});

const manualTable: BoardNodeData = { kind: "table", title: "Каталог" };

it.each(tableShortcuts)(
  "creates a %s directly from the context menu when shortcuts support placement",
  async (kind, label) => {
    const startCardPlacement = vi.fn();
    const createLinkedChart = vi.fn();
    const createFilteredTable = vi.fn();
    const items = await open({
      data: manualTable,
      startCardPlacement,
      createLinkedChart,
      createFilteredTable,
    });
    const action = items.find((item) => item.textContent === label)!;
    await act(async () => action.click());
    const create = kind === "chart" ? createLinkedChart : createFilteredTable;
    expect(create).toHaveBeenCalledExactlyOnceWith(id);
    expect(startCardPlacement).not.toHaveBeenCalled();
  },
);

function Commands({ items }: { items: BoardTableMenuItem[] }) {
  useBoardTableMenu(items);
  return null;
}
it("exposes manual and snapshot table actions, including legacy results without a view", async () => {
  const items = await open({ data: manualTable });
  expect(items.map((item) => item.textContent)).toEqual([
    "Свойства таблицы",
    "Удалить таблицу",
  ]);
  await act(async () => items[0].click());
  expect(inspect).toHaveBeenCalledExactlyOnceWith(id);
  const snapshot = await open({
    data: {
      kind: "result",
      title: "Каталог",
      source: { connectionId: "demo", sql: "select 1" },
    },
    canEditNode: () => false,
  });
  expect(snapshot.map((item) => item.textContent)).toEqual([
    "Свойства таблицы",
    "Открыть исходный SQL",
    "Удалить таблицу",
  ]);
  expect(
    snapshot
      .slice(2)
      .every((item) => item.getAttribute("aria-disabled") === "true"),
  ).toBe(true);
});

it.each(["table", "chart"] as const)(
  "switches a manual card from %s using the context menu",
  async (view) => {
    const switchView = vi.fn();
    const items = await open({ data: { ...manualTable, view }, switchView });
    const label =
      view === "table" ? "Показать как график" : "Показать как таблицу";
    const action = items.find((item) => item.textContent === label);
    expect(action).toBeDefined();
    await act(async () => action!.click());
    expect(switchView).toHaveBeenCalledExactlyOnceWith(
      id,
      view === "table" ? "chart" : "table",
    );
  },
);

it("updates registered table commands as the grid changes, including submenus and toggles", async () => {
  const select = vi.fn();
  function contents(redo: boolean) {
    return [
      createElement(Commands, {
        key: "wrapper",
        items: [{ label: "Фильтры таблицы", checked: true }],
      }),
      createElement(Commands, {
        key: "grid",
        items: [
          { label: "Повторить", disabled: !redo },
          {
            label: "Столбцы",
            children: [{ label: "Цена", onSelect: () => select(redo) }],
          },
        ],
      }),
    ];
  }
  await open({ data: manualTable, contents: contents(false) });
  expect(
    document
      .querySelector('[role="menuitemcheckbox"]')
      ?.getAttribute("aria-checked"),
  ).toBe("true");
  const command = (label: string) =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent === label,
    )!;
  expect(command("Повторить").getAttribute("aria-disabled")).toBe("true");
  await act(async () =>
    root.render(
      createElement(Card, { data: manualTable, contents: contents(true) }),
    ),
  );
  expect(command("Повторить").hasAttribute("aria-disabled")).toBe(false);
  await act(async () => command("Столбцы").click());
  await act(async () => command("Цена").click());
  expect(select).toHaveBeenCalledExactlyOnceWith(true);
});

it("leaves native text editing and expanded table portals alone while opening on a grid cell", async () => {
  const overlay = host.appendChild(document.createElement("div"));
  const contents = createElement(
    "section",
    { onContextMenu: preserveTableTextMenu },
    createElement("input"),
    createElement("span", null, "Строка"),
    createPortal(createElement("button", {}, "Настройки"), overlay),
  );
  await act(async () =>
    root.render(createElement(Card, { data: manualTable, contents })),
  );
  expect(
    (await rightClick(host.querySelector("input")!)).defaultPrevented,
  ).toBe(false);
  expect(
    (await rightClick(overlay.querySelector("button")!)).defaultPrevented,
  ).toBe(false);
  const cell = host.querySelector("section span")!;
  const selection = document.getSelection()!;
  selection.selectAllChildren(cell);
  expect((await rightClick(cell)).defaultPrevented).toBe(false);
  selection.removeAllRanges();
  expect(document.querySelector('[role="menu"]')).toBeNull();
  expect((await rightClick(cell)).defaultPrevented).toBe(true);
  expect(
    document.querySelector('[aria-label="Действия с таблицей"]'),
  ).not.toBeNull();
});

it("keeps keyboard focus in the form opened by a table command", async () => {
  const filter = host.appendChild(document.createElement("select"));
  host.querySelector<HTMLElement>(".react-flow__node")!.focus();
  const items = await open({
    data: manualTable,
    contents: createElement(Commands, {
      items: [{ label: "Фильтры", onSelect: () => filter.focus() }],
    }),
  });
  await act(async () =>
    items.find((item) => item.textContent === "Фильтры")!.click(),
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(document.activeElement).toBe(filter);
});

it("returns keyboard focus to the chart when the menu is dismissed with Escape", async () => {
  await open();
  const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
  await act(async () =>
    menu.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  await vi.waitFor(() =>
    expect(document.activeElement).toBe(
      host.querySelector(".react-flow__node"),
    ),
  );
});

it("keeps the Markdown card properties and duplicate action in its board menu", async () => {
  const duplicate = vi.fn();
  const items = await open({ duplicate, data: { kind: "markdown", title: "" } });
  expect(items.map(item => item.textContent)).toEqual(["Свойства блока", "Дублировать", "Удалить блок"]);
  await act(async () => items[1].click());
  expect(duplicate).toHaveBeenCalledExactlyOnceWith(id);
});

it.each(["text", "shape", "frame", "image", "note", "markdown"] as const)(
  "duplicates a presentation %s through its own menu",
  async (kind) => {
    const duplicate = vi.fn();
    const items = await open({
      presentation: true,
      duplicate,
      data: { kind, title: "" } as BoardNodeData,
    });
    expect(items.map((item) => item.textContent)).toEqual([
      kind === "frame" ? "Свойства фрейма" : "Свойства блока",
      "Дублировать",
      kind === "frame" ? "Удалить фрейм" : "Удалить блок",
    ]);
    await act(async () => items[1].click());
    expect(duplicate).toHaveBeenCalledExactlyOnceWith(id);
  },
);

it.each([false, true])("moves the right-clicked object one step (presentation=%s)", async presentation => {
  const move = vi.fn();
  const layerMove = vi.fn((_kind: string, _id: string, direction: string) =>
    direction === "up" ? move : undefined);
  const items = await open({ presentation, layerMove, data: { kind: "text", title: "" } });
  const forward = items.find(item => item.textContent === "На слой вперёд")!;
  expect(layerMove).toHaveBeenCalledWith("node", id, "up");
  expect(items.map(item => item.textContent)).not.toContain("На слой назад");
  await act(async () => forward.click());
  expect(move).toHaveBeenCalledOnce();
  expect(document.querySelector('[role="menu"]')).toBeNull();
});

it("offers only a backward step for the frontmost object", async () => {
  const items = await open({ layerMove: (_kind, _id, direction) =>
    direction === "down" ? vi.fn() : undefined });
  expect(items.map(item => item.textContent).filter(label => label?.startsWith("На слой")))
    .toEqual(["На слой назад"]);
});

it("omits both moves when a note is the only object", async () => {
  const items = await open({ data: { kind: "note", title: "" }, layerMove: () => undefined });
  expect(items.map(item => item.textContent)).toEqual(["Удалить блок"]);
});

it("offers ordering without a properties command for board notes", async () => {
  const items = await open({ data: { kind: "note", title: "" }, layerMove: () => vi.fn() });
  expect(items.map(item => item.textContent)).toEqual([
    "На слой вперёд", "На слой назад", "Удалить блок",
  ]);
});

it("requests slide text editing after dismissing the menu", async () => {
  const items = await open({
    presentation: true,
    slideText: true,
    data: { kind: "text", title: "" },
    contents: createElement("div", { "data-editable-text": true, tabIndex: -1 }),
  });
  const startEditing = vi.fn();
  host.querySelector("[data-editable-text]")!.addEventListener(canvasTextEditEvent, startEditing);
  await act(async () =>
    items.find((item) => item.textContent === "Редактировать текст")!.click(),
  );
  await vi.waitFor(() => expect(startEditing).toHaveBeenCalledOnce());
});

it("disables presentation mutations on a locked shape", async () => {
  const items = await open({
    presentation: true,
    canEditNode: () => false,
    duplicate: vi.fn(),
    data: { kind: "shape", title: "" },
  });
  expect(
    items
      .filter((item) => item.getAttribute("aria-disabled") === "true")
      .map((item) => item.textContent),
  ).toEqual(["Дублировать", "Удалить блок"]);
});

it("addresses the selected slide element to the existing agent composer", async () => {
  const discuss = vi.fn();
  const items = await open({
    presentation: true,
    discuss,
    data: { kind: "text", title: "" },
  });
  await act(async () =>
    items.find((item) => item.textContent === "Обсудить с агентом")!.click(),
  );
  await vi.waitFor(() => expect(discuss).toHaveBeenCalledExactlyOnceWith(id));
  expect(document.querySelector('[role="menu"]')).toBeNull();
});
