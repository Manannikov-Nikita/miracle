// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { inspectBoardView, inspectReadyBoardView } from "../src/client/agents/inspect-board-view";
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

const rendered = {
  status: "rendered",
  axisNames: [],
  plotScroll: { horizontal: false, vertical: false },
  legendScroll: null,
};

function mountChart(contents: string, view: "chart" | "custom" = "chart") {
  document.body.innerHTML = canvas(node("chart", contents));
  document.querySelector<HTMLElement>(".board-node-body")!.dataset.chartView = view;
}

function chartObservation() {
  const [result] = inspectBoardView("one", ["chart"], [board]);
  return agentNodeObservation.parse(result);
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
      '<div class="board-chart bk-chart"><div class="bk-plot" data-rect="100,100,200,100"><svg role="img">' +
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
      chart: { ...rendered, axisNames: ["День", "Доход", long.slice(0, 80)] },
    },
    { ...geometry, nodeId: "copy", textOverflow: true },
    { ...geometry, nodeId: "editing" },
  ]);
});

function inspectLabels(labels: string, rect = "100,100,200,100") {
  document.body.innerHTML = canvas(
    node(
      "chart",
      `<div class="board-chart bk-chart"><div class="bk-plot" data-rect="${rect}">` +
        `<svg role="img" data-rect="${rect}">${labels}</svg></div></div>`,
      rect,
    ),
  );
  return chartObservation();
}

it("counts distinct overlapping and truncated chart labels without exposing values or titles", () => {
  const result = inspectLabels(`
    <text class="bk-axis-name" data-rect="102,100,30,12">Месяц</text>
    <text class="bk-value" data-rect="102,100,30,12">secret</text>
    <text class="bk-value" data-rect="115,105,30,12">secret</text>
    <text class="bk-value" data-rect="127,110,30,12">secret</text>
    <text class="bk-inside bk-stack-value" data-rect="150,140,35,12">42 ш…<title>42 шт.</title></text>
    <text class="bk-stack-total" data-rect="185,140,35,12">secret<title>secret…</title></text>
    <text class="bk-value" data-rect="275,150,40,12">secret</text>
    <text class="bk-value" data-rect="330,150,40,12">outside</text>
    <text class="bk-inside" style="opacity:0">hidden</text>
    <g style="display:none"><text class="bk-value">hidden</text></g>
  `);
  expect(result).toHaveProperty("chart", {
    ...rendered,
    axisNames: ["Месяц"],
    labelsChecked: 6,
    overlappingLabels: 3,
    truncatedLabels: 2,
  });
  expect(JSON.stringify(result)).not.toMatch(/secret|42|hidden|outside/);
});

it("reports abbreviated axis names separately from point labels and ignores tooltip text", () => {
  const result = inspectLabels(`
    <text class="bk-axis-name" data-rect="102,100,30,12">Выручка…<title>Полное имя</title></text>
    <text class="bk-axis-name" data-rect="102,116,30,12">Период<title>Скрыто…</title></text>
    <text class="bk-axis-name" data-rect="325,116,30,12">Невидимая…</text>
    <text class="bk-value" data-rect="150,140,35,12">15,3%</text>
  `);
  expect(result).toHaveProperty("chart", {
    ...rendered, axisNames: ["Выручка…", "Период"], truncatedAxisNames: 1,
    labelsChecked: 1, overlappingLabels: 0, truncatedLabels: 0,
  });
});

it("excludes unseen labels and distinguishes panning from chart clipping", () => {
  expect(
    inspectLabels(
      '<text class="matrix-value" data-rect="30,110,40,10">a</text>' +
        '<text class="matrix-value" data-rect="30,110,15,10">b</text>',
      "20,100,200,100",
    ),
  ).toMatchObject({
    partlyOutside: true,
    chart: { labelsChecked: 1, overlappingLabels: 0, truncatedLabels: 0 },
  });
  expect(
    inspectLabels('<text class="bk-value" style="visibility:hidden">a</text>'),
  ).toHaveProperty("chart", rendered);
});

it("uses the SVG of each visible sparkline for clipping", () => {
  const result = inspectLabels(`
    <text class="trend-value" data-rect="102,105,30,12">one</text>
    </svg><svg role="img" data-rect="100,150,80,40">
    <text class="trend-value" data-rect="160,162,30,12">two</text>
  `);
  expect(result).toHaveProperty("chart", {
    ...rendered,
    labelsChecked: 2,
    overlappingLabels: 0,
    truncatedLabels: 1,
  });
});

it("bounds geometry reads on dense charts and indicates sampled counts", () => {
  const result = inspectLabels(
    '<text class="bk-value" data-rect="140,120,20,10">one</text>'.repeat(500),
  );
  expect(result).toHaveProperty("chart", {
    ...rendered,
    labelsChecked: 160,
    overlappingLabels: 160,
    truncatedLabels: 0,
    labelsSampled: true,
  });
  expect(
    vi.mocked(Element.prototype.getBoundingClientRect).mock.calls.length,
  ).toBeLessThan(170);
});

it("reports plot and legend scrolling independently without moving the chart", () => {
  mountChart(`
    <div class="board-chart bk-chart">
      <div class="bk-legend" style="overflow:auto" data-rect="100,100,200,20">private legend</div>
      <div class="bk-plot" data-rect="100,120,200,80">
        <div class="trend-scroll" style="overflow:auto" data-rect="100,120,200,80">
          <svg role="img" data-rect="100,40,200,80"></svg>
          <svg role="img" data-rect="100,120,200,80"></svg>
        </div>
      </div>
    </div>`);
  dimensions(".trend-scroll", { clientWidth: 200, scrollWidth: 201, clientHeight: 80, scrollHeight: 240 });
  dimensions(".bk-legend", { clientWidth: 200, scrollWidth: 340, clientHeight: 20, scrollHeight: 21 });
  const plot = document.querySelector(".trend-scroll")!;
  const legend = document.querySelector(".bk-legend")!;
  plot.scrollTop = 80;
  legend.scrollLeft = 32;
  expect(chartObservation()).toHaveProperty("chart", {
    ...rendered,
    plotScroll: { horizontal: false, vertical: true },
    legendScroll: { horizontal: true, vertical: false },
  });
  expect(plot.scrollTop).toBe(80);
  expect(legend.scrollLeft).toBe(32);
});

it("distinguishes a legend that fits from a missing legend", () => {
  mountChart(`
    <div class="board-chart bk-chart">
      <div class="bk-legend" data-rect="100,100,200,20"></div>
      <div class="bk-plot" data-rect="100,120,200,80">
        <svg role="img" data-rect="100,120,200,80"></svg>
      </div>
    </div>`);
  dimensions(".bk-legend", { clientWidth: 200, scrollWidth: 200, clientHeight: 20, scrollHeight: 20 });
  expect(chartObservation()).toHaveProperty("chart", {
    ...rendered,
    legendScroll: { horizontal: false, vertical: false },
  });
});

const plotWithData = `<div class="bk-plot" data-rect="100,100,200,100">
  <svg role="img" data-rect="100,100,200,100"><text class="bk-axis-name">private axis</text></svg>
</div>`;

const action = { id: "one", nodeIds: ["chart"], revision: 15 };
function mountRevision(revision: number, loading = false) {
  mountChart(`<div class="chart-load-content" aria-busy="${loading}">
    <div class="board-chart bk-chart">${plotWithData}</div>
  </div>`);
  document.querySelector<HTMLElement>(".board-canvas")!.dataset.boardRevision = String(revision);
}

it("waits for the saved revision and then for its new plot instead of returning the old SVG", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  try {
    mountRevision(14);
    const finished = vi.fn();
    const result = inspectReadyBoardView(action, () => [board], 2000, new AbortController().signal)
      .then(reply => { finished(); return reply; });
    await vi.advanceTimersByTimeAsync(60);
    expect(finished).not.toHaveBeenCalled();
    mountRevision(15, true);
    await vi.advanceTimersByTimeAsync(200);
    expect(finished).not.toHaveBeenCalled();
    mountRevision(15);
    document.querySelector(".bk-axis-name")!.textContent = "Месяц";
    await vi.advanceTimersByTimeAsync(400);
    await expect(result).resolves.toMatchObject({
      revision: 15,
      nodes: [{ observed: true, nodeId: "chart", chart: { ...rendered, axisNames: ["Месяц"] } }],
    });
  } finally {
    vi.useRealTimers();
  }
});

it("never attributes a newer, stale or disappeared canvas to the requested revision", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  try {
    const inspect = () => inspectReadyBoardView(action, () => [board], 800, new AbortController().signal);
    const unavailable = { nodes: [{ nodeId: "chart", observed: false }] };
    mountRevision(14);
    const stale = inspect();
    await vi.advanceTimersByTimeAsync(800);
    await expect(stale).resolves.toEqual(unavailable);
    mountRevision(15, true);
    const replaced = inspect();
    mountRevision(16);
    await vi.advanceTimersByTimeAsync(800);
    await expect(replaced).resolves.toEqual(unavailable);
    mountRevision(15, true);
    const gone = inspect();
    document.body.replaceChildren();
    await vi.advanceTimersByTimeAsync(800);
    await expect(gone).resolves.toEqual(unavailable);
  } finally {
    vi.useRealTimers();
  }
});

it("returns a pending chart at the deadline without claiming any scroll measurements", async () => {
  mountRevision(15, true);
  await expect(inspectReadyBoardView(action, () => [board], 100, new AbortController().signal))
    .resolves.toEqual({
      revision: 15,
      nodes: [{
        nodeId: "chart", observed: true, width: 200, height: 100, partlyOutside: false,
        chart: { status: "loading", axisNames: [] },
      }],
    });
});

it.each([
  ["loading", `<div class="chart-load-content" aria-busy="true" aria-hidden="true" inert>
    <div class="board-chart bk-chart">${plotWithData}</div></div>`],
  ["preview", `<div class="board-chart bk-chart" data-detail="thumbnail">${plotWithData}</div>`],
  ["error", '<div class="board-error">private exception</div>'],
  ["empty", '<div class="chart-load-content"><div class="board-loading">private message</div></div>'],
  ["empty", '<div class="board-chart bk-chart"><div class="bk-plot"><div class="bk-no-series"></div></div></div>'],
  ["not_visible", `<div class="board-chart bk-chart">
    <div class="bk-legend"><svg role="img"></svg></div>
    <div class="bk-plot" data-rect="100,120,200,80"><svg role="img" style="display:none"></svg></div>
  </div>`],
])("distinguishes %s from a rendered plot and omits unmeasured scroll", (status, contents) => {
  mountChart(contents);
  expect(chartObservation()).toHaveProperty("chart", { status, axisNames: [] });
});

it("does not claim that a chart outside the canvas was rendered", () => {
  mountChart(`<div class="board-chart bk-chart">${plotWithData}</div>`);
  document.querySelector(".react-flow__node")!.setAttribute("data-rect", "530,70,100,80");
  expect(chartObservation()).toEqual({ nodeId: "chart", observed: false });
});

it("reports custom chart initialization and only the scroll measured inside its iframe", () => {
  mountChart(`
    <div class="custom-chart" data-chart-status="rendered" data-frame-width="200" data-frame-height="100"
      data-scroll-x="false" data-scroll-y="true" data-rect="100,100,100,50">
      <iframe style="display:none"></iframe><iframe title="private title"></iframe>
    </div>`, "custom");
  dimensions(".custom-chart", { clientWidth: 200, clientHeight: 100 });
  expect(chartObservation()).toHaveProperty("chart", {
    status: "initialized",
    axisNames: [],
    plotScroll: { horizontal: false, vertical: true },
  });
});

it("waits for the resized custom frame before reporting its scroll state", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  try {
    mountChart(`
      <div class="custom-chart" data-chart-status="rendered" data-frame-width="150" data-frame-height="75"
        data-scroll-x="true" data-scroll-y="true"><iframe></iframe></div>`, "custom");
    dimensions(".custom-chart", { clientWidth: 200, clientHeight: 100 });
    document.querySelector<HTMLElement>(".board-canvas")!.dataset.boardRevision = "15";
    const frame = document.querySelector<HTMLElement>(".custom-chart")!.dataset;
    expect(chartObservation()).toHaveProperty("chart", { status: "loading", axisNames: [] });
    const result = inspectReadyBoardView(action, () => [board], 2000, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(120);
    frame.frameWidth = "200";
    expect(chartObservation()).toHaveProperty("chart", { status: "loading", axisNames: [] });
    frame.frameHeight = "100";
    delete frame.scrollX;
    delete frame.scrollY;
    await vi.advanceTimersByTimeAsync(100);
    frame.scrollX = "false";
    frame.scrollY = "false";
    await vi.advanceTimersByTimeAsync(400);
    await expect(result).resolves.toMatchObject({
      revision: 15,
      nodes: [{ chart: { status: "initialized", plotScroll: { horizontal: false, vertical: false } } }],
    });
  } finally {
    vi.useRealTimers();
  }
});

it("reports Markdown overflow only from a visible editor without reading its contents", () => {
  const editor = '<div class="board-markdown-editor"><div class="cm-scroller">private text</div></div>';
  document.body.innerHTML = canvas(
    node("short", editor) + node("tall", editor) + node("preview", '<div hidden>' + editor + '</div>') +
    node("other", '<div class="cm-scroller">unrelated</div>'),
  );
  for (const id of ["short", "tall", "preview", "other"])
    dimensions(`[data-id="${id}"] .cm-scroller`, {
      clientWidth: 300, scrollWidth: 300, clientHeight: id === "tall" ? 80 : 50, scrollHeight: 70,
    });
  const observed = inspectBoardView("one", ["short", "tall", "preview", "other"], [board]);
  expect(observed.map(item => item.observed && item.textOverflow)).toEqual([true, false, undefined, undefined]);
  expect(JSON.stringify(observed)).not.toContain("private text");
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

it("reports expansion in document pixels and clipped cell samples without exposing values", () => {
  document.body.innerHTML = canvas(node("table",
    '<div class="board-sql-table"><div class="sql-table-grid"><div class="ag-grid-viewport">' +
    '<div class="ag-cell"><span class="ag-cell-value">private p value</span></div></div></div></div>'));
  const element = document.querySelector<HTMLElement>(".react-flow__node")!;
  element.style.cssText = "width:792px;height:180px";
  dimensions(".react-flow__node", { offsetWidth: 1122, offsetHeight: 213 });
  dimensions(".ag-cell-value", { clientWidth: 85, scrollWidth: 129 });
  const observed = inspectBoardView("one", ["table"], [board])[0];
  expect(agentNodeObservation.parse(observed)).toMatchObject({
    width: 200, height: 100,
    table: { expandedWidth: 1122, expandedHeight: 213, clippedCellSamples: 1, horizontalOverflow: false },
  });
  expect(JSON.stringify(observed)).not.toContain("private");
  element.style.cssText = "width:1122px;height:213px";
  expect(inspectBoardView("one", ["table"], [board])[0]).not.toHaveProperty("table.expandedWidth");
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
