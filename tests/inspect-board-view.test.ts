// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { inspectBoardView } from "../src/client/agents/inspect-board-view";
import {
  agentNodeObservation,
  type AgentWindow,
} from "../src/shared/agent-windows";

const board: AgentWindow = {
  windowId: "canvas:one",
  documentId: "one",
  name: "One",
  kind: "board",
  pane: "board",
  visible: true,
  focused: false,
};

function node(id: string, contents = "", rect = "100,100,200,100") {
  return (
    '<div class="react-flow__node" data-id="' +
    id +
    '" data-rect="' +
    rect +
    '">' +
    '<article class="board-artifact"><div class="board-node-body">' +
    contents +
    "</div></article></div>"
  );
}

function canvas(nodes: string, id = board.windowId) {
  return (
    '<div data-agent-window="' +
    id +
    '"><section class="board-workspace">' +
    '<div class="board-canvas" data-rect="60,60,450,300">' +
    '<div class="react-flow"><div class="react-flow__nodes">' +
    nodes +
    "</div></div></div></section></div>"
  );
}

function dimensions(selector: string, sizes: Record<string, number>) {
  const element = document.querySelector(selector)!;
  for (const [key, value] of Object.entries(sizes))
    Object.defineProperty(element, key, { value });
}

beforeEach(() => {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      const rect = this.getAttribute("data-rect") ?? "100,100,50,24";
      return new DOMRect(...rect.split(",").map(Number));
    },
  );
});
afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

it("inspects only the requested visible window, without focusing or revealing a slide", () => {
  const item: AgentWindow = {
    ...board,
    kind: "presentation",
    pane: "presentation",
  };
  document.body.innerHTML =
    "<button>Focus</button>" +
    canvas(node("foreign"), "canvas:two") +
    canvas(
      node("seen", "", "42,100,200.3,100.8") +
        node("off", "", "530,70,100,80") +
        node("hidden") +
        '<div class="react-flow presentation-readonly-flow"><div class="react-flow__nodes">' +
        node("thumbnail") +
        "</div></div>",
    );
  const button = document.querySelector("button")!;
  document.querySelector<HTMLElement>('[data-id="hidden"]')!.style.display =
    "none";
  button.focus();
  const host = document.querySelector<HTMLElement>(
    '[data-agent-window="canvas:one"]',
  )!;
  host.scrollTop = 42;
  const injected = 'x"], [data-id="seen';
  const unavailable = ["foreign", "off", "hidden", "thumbnail", injected];
  expect(inspectBoardView("one", ["seen", ...unavailable], [item])).toEqual([
    {
      nodeId: "seen",
      observed: true,
      width: 200,
      height: 101,
      partlyOutside: true,
    },
    ...unavailable.map((nodeId) => ({ nodeId, observed: false })),
  ]);
  expect(document.activeElement).toBe(button);
  expect(host.scrollTop).toBe(42);
  const missing = [{ nodeId: "seen", observed: false }];
  for (const change of [
    { visible: false },
    { documentId: "other" },
    { windowId: "canvas:two" },
    { kind: "sql" as const },
  ]) {
    expect(inspectBoardView("one", ["seen"], [{ ...item, ...change }])).toEqual(
      missing,
    );
  }
  host.hidden = true;
  expect(inspectBoardView("one", ["seen"], [item])).toEqual(missing);
});

it("reports text geometry and only visible axis labels, with the wire limits", () => {
  const long = "x".repeat(90);
  document.body.innerHTML = canvas(
    node(
      "chart",
      '<div class="board-chart bk-chart"><div class="bk-plot"><svg role="img">' +
        '<text>private tick</text><text class="bk-axis-name" style="opacity:0">hidden</text>' +
        '<text class="bk-axis-name" data-rect="700,10,20,20">offscreen</text>' +
        '<text class="bk-axis-name"> День </text><text class="bk-axis-name">Доход</text>' +
        '<text class="bk-axis-name">' +
        long +
        '</text><text class="bk-axis-name">extra</text>' +
        "</svg></div></div>",
    ) +
      node(
        "copy",
        '<div class="board-text-content"><div class="board-text-value">private copy</div></div>',
      ) +
      node(
        "editing",
        '<div class="board-text-content"><textarea>private draft</textarea></div>',
      ),
  );
  dimensions(".board-text-content", { clientHeight: 40 });
  dimensions(".board-text-value", { scrollHeight: 54 });
  const result = inspectBoardView("one", ["chart", "copy", "editing"], [board]);
  const geometry = {
    observed: true,
    width: 200,
    height: 100,
    partlyOutside: false,
  };
  expect(result.map((entry) => agentNodeObservation.parse(entry))).toEqual([
    {
      ...geometry,
      nodeId: "chart",
      chart: { axisNames: ["День", "Доход", long.slice(0, 80)] },
    },
    { ...geometry, nodeId: "copy", textOverflow: true },
    { ...geometry, nodeId: "editing" },
  ]);
});

it("measures sticky text against the scrollable note even when the inner text grows", () => {
  document.body.innerHTML = canvas(
    node(
      "note",
      '<div class="board-note-text"><div class="board-text-content"><div class="board-text-value">private copy</div></div></div>',
    ),
  );
  dimensions(".board-note-text", { clientHeight: 40 });
  dimensions(".board-text-content", { clientHeight: 80 });
  dimensions(".board-text-value", { scrollHeight: 80 });
  expect(inspectBoardView("one", ["note"], [board])).toMatchObject([
    { nodeId: "note", observed: true, textOverflow: true },
  ]);
});

it("distinguishes virtual AG Grid headers from column count and samples only reliable colors", () => {
  document.body.innerHTML = canvas(
    node(
      "table",
      '<div class="board-sql-table"><div class="sql-table-grid" data-visible-column-count="20">' +
        '<div class="ag-grid-viewport" aria-colcount="42">' +
        '<div class="ag-header-cell" role="columnheader" style="background:white">' +
        '<button class="sql-table-column-name" style="color:#eee">private header</button></div>' +
        '<div class="ag-header-cell" role="columnheader">second</div>' +
        '<div class="ag-cell" style="background:black;color:white">private value</div>' +
        '<div class="ag-cell" style="background:rgba(255,255,255,.7);color:white">unsure</div>' +
        '<div class="ag-cell ag-cell-inline-editing" style="background:white;color:white">edit</div>' +
        "</div></div></div>",
    ),
  );
  dimensions(".ag-grid-viewport", { clientWidth: 180, scrollWidth: 2400 });
  dimensions(".sql-table-column-name", { clientWidth: 60, scrollWidth: 120 });
  expect(inspectBoardView("one", ["table"], [board])).toEqual([
    {
      nodeId: "table",
      observed: true,
      width: 200,
      height: 100,
      partlyOutside: false,
      table: {
        columnCount: 20,
        renderedHeaders: 2,
        clippedHeaders: 1,
        horizontalOverflow: true,
        lowContrastSamples: 1,
      },
    },
  ]);
});

it("measures HTML header labels independently of horizontal scrolling and omits uncertain contrast", () => {
  document.body.innerHTML = canvas(
    node(
      "table",
      '<div class="board-table-scroll"><table><thead><tr>' +
        '<th><button class="table-header-sort"><span style="color:rgba(0,0,0,.5)">Name</span></button></th>' +
        '<th>Count</th></tr></thead><tbody><tr class="table-view-row"><td>private</td></tr></tbody></table></div>',
    ),
  );
  dimensions(".board-table-scroll", { clientWidth: 180, scrollWidth: 180 });
  dimensions(".table-header-sort > span", {
    clientWidth: 60,
    scrollWidth: 100,
  });
  expect(inspectBoardView("one", ["table"], [board])).toEqual([
    {
      nodeId: "table",
      observed: true,
      width: 200,
      height: 100,
      partlyOutside: false,
      table: {
        columnCount: 2,
        renderedHeaders: 2,
        clippedHeaders: 1,
        horizontalOverflow: false,
      },
    },
  ]);
});
