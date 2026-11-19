// @vitest-environment jsdom
import { act, createElement, useContext, type ContextType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BoardActions } from "../src/client/board/ArtifactNode";
import ChartCardMenu from "../src/client/board/ChartCardMenu";

let host: HTMLDivElement;
let root: Root;
const inspect = vi.fn(),
  openSource = vi.fn(),
  refresh = vi.fn(),
  remove = vi.fn();
const id = "price-distribution";

function Card(overrides: Partial<ContextType<typeof BoardActions>>) {
  const actions = {
    ...useContext(BoardActions),
    editable: true,
    inspect,
    openSource,
    refresh,
    remove,
    ...overrides,
  };
  return createElement(ChartCardMenu, {
    enabled: true,
    children: createElement("article", {}, createElement("svg")),
    id,
    data: {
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

async function open(overrides: Partial<ContextType<typeof BoardActions>> = {}) {
  await act(async () => root.render(createElement(Card, overrides)));
  const event = new MouseEvent("contextmenu", {
    button: 2,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => host.querySelector("svg")!.dispatchEvent(event));
  expect(event.defaultPrevented).toBe(true);
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
}

it.each([
  ["Свойства графика", inspect],
  ["Открыть исходный SQL", openSource],
  ["Обновить снимок", refresh],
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

it("keeps inspection and SQL available while refresh and deletion are blocked", async () => {
  const items = await open({
    busy: { [id]: true },
    canRemoveNode: () => false,
  });
  expect(
    items
      .filter((item) => item.getAttribute("aria-disabled") === "true")
      .map((item) => item.textContent),
  ).toEqual(["Обновление снимка…", "Удалить блок"]);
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
  fields.className = "board-chart-heading-fields";
  const title = fields.appendChild(document.createElement("input"));
  const items = await open();
  await act(async () => items[0].click());
  await vi.waitFor(() => expect(document.activeElement).toBe(title));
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
