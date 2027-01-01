import { expect, it, vi } from "vitest";
import Fastify from "fastify";
import {
  createBoardFragment,
  pasteBoardFragment,
} from "../src/client/board/clipboard";
import { boardDocumentSchema } from "../src/shared/board-schema";
import { mergeBoardDocuments } from "../src/shared/board-merge";
import { createEmptyVisualTable, createResultVisualTable } from "../src/shared/visual-table";
import {
  chartNodes,
  compactChart,
  detachChart,
  hiddenSource,
  linkedGridLayout,
  removeUnusedSources,
} from "../src/shared/linked-charts";
import type {
  Board,
  BoardNode,
  Cell,
  ChartSpec,
  ResultSet,
} from "../src/shared/types";
import { prepareTableData, createTableSpec } from "../src/shared/tableModel";
import {
  projectChart,
  registerChartDataRoutes,
} from "../src/server/chart-data-routes";
import { registerResourceRoutes } from "../src/server/resource-routes";
import { tableChartSeries } from "../src/client/board/chartTableModel";

const owner: BoardNode = {
  id: "table",
  type: "artifact",
  position: { x: 0, y: 0 },
  data: {
    kind: "table",
    title: "Продажи",
    visualTable: createEmptyVisualTable(),
  },
};
const link: BoardNode = {
  id: "plot",
  type: "artifact",
  position: { x: 600, y: 0 },
  data: {
    kind: "table",
    view: "chart",
    linkedTableId: "table",
    title: "Сумма",
  },
};
const second = { ...link, id: "second", position: { x: 600, y: 400 } };
function board(nodes: BoardNode[], id = "board"): Board {
  return {
    id,
    name: "Test",
    revision: 1,
    updatedAt: new Date().toISOString(),
    document: { schemaVersion: 1, nodes, edges: [] },
  };
}

it("keeps local filters and pivot on a linked table while following source edits and rows", () => {
  const grid = owner.data.visualTable!;
  const [a, b, c] = grid.columns;
  const local = {
    table: {
      ...createTableSpec([]),
      reshape: { kind: "pivot" as const, rows: [a.id], column: b.id, value: c.id },
    },
    grid: linkedGridLayout(grid, {
      ...grid,
      filters: [{ columnId: a.id, op: "notNull" }],
      columns: [{ ...a, width: 64 }, b, c],
    }),
  };
  const table: BoardNode = { ...link, data: { ...link.data, view: "table", linkedView: local } };
  const doc = board([owner, table, second]).document;
  expect(boardDocumentSchema.safeParse(doc).success).toBe(true);
  const [source, view, unchanged] = chartNodes(doc.nodes);
  expect(compactChart(view)).toEqual(table);
  expect(view.data.visualTable?.rows).toBe(source.data.visualTable?.rows);
  expect(view.data.visualTable?.columns[0].width).toBe(64);
  expect(view.data.visualTable?.filters).toEqual(local.grid.filters);
  expect(view.data.table?.reshape).toEqual(local.table.reshape);
  expect(unchanged.data.visualTable).toBe(grid);
  expect(unchanged.data.visualTable?.filters).toBeUndefined();
  const edited = structuredClone(owner);
  edited.data.visualTable!.rows = [{ id: "next", values: { [a.id]: "Москва" } }];
  const next = chartNodes([edited, table])[1];
  expect(next.data.visualTable?.rows).toBe(edited.data.visualTable!.rows);
  expect(next.data.visualTable?.filters).toEqual(local.grid.filters);
  expect(detachChart(next).data).not.toHaveProperty("linkedView");
  const invalid = structuredClone(doc);
  Object.assign(invalid.nodes[1].data.linkedView!.grid!, { rows: [] });
  expect(boardDocumentSchema.safeParse(invalid).success).toBe(false);
});

it("reuses linked cards during drags and refreshes them on source edits", () => {
  const [, chart] = chartNodes([owner, link]);
  const moved = { ...owner, position: { x: 41, y: 7 } };
  expect(chartNodes([moved, link])[1]).toBe(chart);
  const movedLink = { ...link, position: { x: 100, y: 300 } };
  const next = chartNodes([owner, movedLink])[1];
  expect(next.position).toEqual(movedLink.position);
  expect(next.data).toBe(chart.data);
  const edited = { ...moved, data: { ...owner.data, visualTable: createEmptyVisualTable() } };
  const refreshed = chartNodes([edited, link])[1];
  expect(refreshed).not.toBe(chart);
  expect(refreshed.data.visualTable).toBe(edited.data.visualTable);
});

it("resolves links by identity, not copies, and rejects broken or cyclic links", () => {
  const doc = board([owner, link, second]).document;
  expect(boardDocumentSchema.safeParse(doc).success).toBe(true);
  for (const nodes of [
    [link],
    [
      link,
      {
        ...second,
        id: "table",
        data: { ...link.data, linkedTableId: link.id },
      },
    ],
    [
      owner,
      {
        ...link,
        data: { ...link.data, visualTable: createEmptyVisualTable() },
      },
    ],
  ])
    expect(boardDocumentSchema.safeParse(board(nodes).document).success).toBe(
      false,
    );
  const [, a, b] = chartNodes(doc.nodes);
  expect(a.data.visualTable).toBe(owner.data.visualTable);
  expect(a.data.visualTable).toBe(b.data.visualTable);
  expect(compactChart(a)).toEqual(link);
  expect(detachChart(a).data.linkedTableId).toBeUndefined();
  expect(
    boardDocumentSchema.safeParse(board([detachChart(a)]).document).success,
  ).toBe(true);
  expect(
    removeUnusedSources(board([hiddenSource(owner)]).document).nodes,
  ).toHaveLength(0);
  const merged = mergeBoardDocuments(
    board([owner]).document,
    doc,
    board([]).document,
  );
  expect(merged.conflicts).toContainEqual({ kind: "node", id: "table" });
  expect(merged.document.nodes).toEqual([]);
});

it("keeps a shared family on paste, copying exactly one source across boards", () => {
  const current = board([owner, link, second]);
  const fragment = createBoardFragment(
    current,
    "project",
    new Set(["plot", "second"]),
  )!;
  expect(
    fragment.document.nodes.filter((n) => n.data.visualTable),
  ).toHaveLength(1);
  const paste = (target: Board, payload = fragment) =>
    pasteBoardFragment(payload, target, { x: 300, y: 300 }, 0);
  const same = paste(current);
  expect(same.document.nodes.filter((n) => n.data.visualTable)).toHaveLength(1);
  expect(same.document.nodes.at(-1)?.data.linkedTableId).toBe(owner.id);
  const other = paste(board([], "other"));
  expect(other.ids.size).toBe(2);
  const source = other.document.nodes.find((n) => n.data.sourceOnly)!;
  expect(source.id).not.toBe(owner.id);
  expect(
    other.document.nodes.filter((n) => n.data.linkedTableId === source.id),
  ).toHaveLength(2);
  const family = createBoardFragment(
    current,
    "project",
    new Set(["table", "plot", "second"]),
  )!;
  const group = paste(current, family);
  expect(group.ids.size).toBe(3);
  expect(group.document.nodes.at(-1)?.data.linkedTableId).toBe(
    group.document.nodes[3].id,
  );
});

const result: ResultSet = {
  id: crypto.randomUUID(),
  source: { sql: "select a,b,c", connectionId: crypto.randomUUID() },
  createdAt: "2026-01-01",
  rowCount: 40000,
  byteCount: 1000000,
  columns: [
    { id: "date", name: "Дата", type: "Date" },
    { id: "n", name: "Цена", type: "Decimal" },
    { id: "district", name: "Район", type: "String" },
  ],
};
const spec: ChartSpec = {
  kind: "bar",
  x: "date",
  y: ["n"],
  legend: true,
  analysis: {
    month: true,
    aggregate: "median",
    filter: { column: "district", value: "A" },
  },
};
it("preserves a link's SQL filters when the owner enables an editable sheet", () => {
  const grid = createResultVisualTable(result);
  const source: BoardNode = { ...owner, data: {
    kind: "result", title: "SQL", resultSetId: result.id, source: result.source, visualTable: grid,
  } };
  const table = createTableSpec(result.columns);
  table.filters = [{ column: "district", op: "neq", value: "A" }];
  table.sort = {
    column: "n", direction: "asc",
    thenBy: [{ column: "date", direction: "desc" }, { column: "district", direction: "asc" }],
  };
  table.columns = { district: { dataType: "date" } };
  const child = { ...link, data: { ...link.data, linkedView: { table } } };
  const [, view] = chartNodes([source, child]);
  expect(view.data.visualTable?.filters).toEqual([
    { columnId: "district", op: "neq", value: "A", includeNull: true },
  ]);
  expect(view.data.visualTable?.sort).toEqual({
    columnId: "n", direction: "asc",
    thenBy: [
      { columnId: "date", direction: "desc", semanticType: "date" },
      { columnId: "district", direction: "asc", semanticType: "date" },
    ],
  });
  expect(source.data.visualTable?.filters).toBeUndefined();
  expect(source.data.visualTable?.sort).toBeUndefined();
});
it("keeps surviving sort keys in priority order when a link loses its primary column", () => {
  const grid = owner.data.visualTable!;
  const [a, b, c] = grid.columns;
  const local = linkedGridLayout(grid, {
    ...grid,
    sort: {
      columnId: b.id, direction: "asc",
      thenBy: [{ columnId: c.id, direction: "desc" }, { columnId: a.id, direction: "asc" }],
    },
  });
  const linkedView = { table: createTableSpec([]), grid: local };
  const child = { ...link, data: { ...link.data, linkedView } };
  expect(chartNodes([owner, child])[1].data.visualTable?.sort).toEqual(local.sort);
  const source = { ...owner, data: { ...owner.data, visualTable: { ...grid, columns: [a, c] } } };
  expect(chartNodes([source, child])[1].data.visualTable?.sort).toEqual({
    columnId: c.id, direction: "desc", thenBy: [{ columnId: a.id, direction: "asc" }],
  });
  expect(local.sort?.columnId).toBe(b.id);
});
it("keeps labels aligned after filtering and drops ambiguous group labels without splitting the metrics", () => {
  const data = prepareTableData(result.columns, [
    ["2025-01-03", 2, "A"],
    ["2025-01-04", 5, "A"],
    ["2025-02-01", 3, "A"],
    ["2025-02-02", 8, "B"],
    ["2025-02-03", 1, "A"],
  ]);
  const labeled = { ...spec, labelColumn: "district" };
  const aggregate = { ...labeled, analysis: { month: true, aggregate: "sum" as const } };
  expect(projectChart(data, { ...labeled, analysis: { filter: spec.analysis!.filter } })).toMatchObject({
    indexes: [0, 1, 2],
    rows: [
      ["2025-01-03", 2, "A"], ["2025-01-04", 5, "A"],
      ["2025-02-01", 3, "A"], ["2025-02-03", 1, "A"],
    ],
  });
  expect(projectChart(data, aggregate)).toMatchObject({
    indexes: [0, 1, 2],
    rows: [["2025-01-01", "7", "A"], ["2025-02-01", "12", null]],
  });
  expect(projectChart(data, { ...aggregate, countRows: true, y: [] })).toMatchObject({
    indexes: [0, 2],
    rows: [["2025-01-01", "A"], ["2025-02-01", null]],
    groupCounts: [2, 3],
  });
  for (const labelColumn of ["date", "n"]) {
    expect(projectChart(data, { ...aggregate, labelColumn })).toMatchObject({
      indexes: [0, 1], rows: [["2025-01-01", "7"], ["2025-02-01", "12"]],
    });
  }
  expect(projectChart(data, { ...aggregate, labelColumn: "missing" })).toMatchObject({
    rows: [], message: expect.stringContaining("подписей"),
  });
});

it("applies common filters first, exact local grouping next, and reports overflow instead of truncating", () => {
  const common = createTableSpec(result.columns);
  common.filters = [{ column: "date", op: "gte", value: "2025-01-03" }];
  const rows: Cell[][] = [
    ["2025-01-03", "9007199254740993", "A"],
    ["2025-01-04", "9007199254740994", "A"],
    ["2025-01-05", null, "A"],
    ["2025-01-05", 8, "B"],
    ["2025-01-02", 1, "A"],
  ];
  const data = prepareTableData(result.columns, rows, common);
  const projected = projectChart(data, spec);
  expect(projected.rows).toEqual([["2025-01-01", "9007199254740993.5"]]);
  expect(projected.indexes).toEqual([0, 1]);
  const counts = projectChart(data, { ...spec, countRows: true, y: [] });
  expect(counts).toMatchObject({ groupCounts: [3] });
  expect(
    tableChartSeries(counts, { ...spec, countRows: true, y: [] })[0].data[0][1],
  ).toBe(3);
  expect(
    projectChart(
      { ...data, rows: Array(6000).fill(rows[0]) },
      { ...spec, analysis: {} },
    ),
  ).toMatchObject({ rows: [], message: expect.stringContaining("5 000") });
  expect(data.rows).toEqual(rows.slice(0, 4));
});

it("counts linked calendar events by UTC day before applying the point limit", async () => {
  const rows = Array.from({ length: 6000 }, (_, i) => [
    new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
    i,
    "A",
  ]);
  rows[0][0] = "2026-01-02T00:05:00+02:00";
  const app = Fastify();
  registerChartDataRoutes(
    app,
    () => {},
    async () => ({ ...result, rowCount: rows.length }),
    async () => rows,
  );
  try {
    for (const heatmapLayout of ["matrix", "week", "month", "year"] as const) {
      const query: ChartSpec = {
        ...spec,
        kind: "heatmap",
        heatmapLayout,
        countRows: true,
        y: [],
        analysis: {},
      };
      const response = await app.inject({
        method: "POST",
        url: "/api/chart-data",
        payload: { query, resultSetId: result.id },
      });
      expect(response.statusCode, response.body).toBe(200);
      const data = response.json();
      if (heatmapLayout === "matrix") {
        expect(data.message).toContain("5 000");
      } else {
        expect(data.groupCounts).toEqual([6000]);
        expect(tableChartSeries(data, query)[0].data).toEqual([
          ["2026-01-01", 6000],
        ]);
      }
    }
  } finally {
    await app.close();
  }
});

it("aggregates a calendar metric across timestamps in the same UTC day", () => {
  const query: ChartSpec = {
    ...spec,
    kind: "heatmap",
    heatmapLayout: "month",
    analysis: { aggregate: "sum" },
  };
  const data = prepareTableData(result.columns, [
    ["2026-01-01T04:30:00Z", 5, "A"],
    ["2026-01-02T00:05:00+02:00", 7, "B"],
    ["2026-01-02T00:00:00Z", 4, "A"],
  ]);
  expect(tableChartSeries(projectChart(data, query), query)[0].data).toEqual([
    ["2026-01-01", 12],
    ["2026-01-02", 4],
  ]);
});

it("reports invalid dates and excessive calendar spans after filtering", () => {
  const query: ChartSpec = {
    ...spec,
    kind: "heatmap",
    heatmapLayout: "week",
    countRows: true,
    y: [],
    analysis: { filter: { column: "district", value: "A" } },
  };
  const data = prepareTableData(result.columns, [
    ["2026-01-01", 1, "A"],
    [null, 2, "B"],
  ]);
  expect(projectChart(data, query)).toMatchObject({ groupCounts: [1] });
  for (const [value, message] of [
    [null, "корректная дата"],
    ["2026-02-29", "корректная дата"],
    ["2000-01-01", "5 000 днями"],
  ] as const) {
    const rows = [...data.rows, [value, 3, "A"]];
    expect(projectChart({ ...data, rows }, query)).toMatchObject({
      rows: [],
      message: expect.stringContaining(message),
    });
  }
});

it("plots an average with repeating decimals without mutating its precise value or accepting unsafe raw input", () => {
  const data = prepareTableData(result.columns, [
    ["2026-01-01", "324279.338177014531", "A"],
  ]);
  expect(
    tableChartSeries(data, { ...spec, analysis: { aggregate: "avg" } })[0]
      .data[0][1],
  ).toBe(324279.338177015);
  expect(data.rows[0][1]).toBe("324279.338177014531");
  expect(() => tableChartSeries(data, { ...spec, analysis: {} })).toThrow(
    /15 значащих/,
  );
});
it("shares the source for 40k rows, reuses projections, invalidates a growing snapshot and rejects mismatched grids", async () => {
  const app = Fastify();
  const read = vi.fn(async () =>
    Array.from({ length: result.rowCount }, (_, i) => [
      "2026-01-01",
      i,
      i % 2 ? "A" : "B",
    ]),
  );
  const guard = vi.fn();
  registerChartDataRoutes(app, guard, async () => result, read);
  const post = (query: ChartSpec) =>
    app.inject({
      method: "POST",
      url: "/api/chart-data",
      payload: { query, resultSetId: result.id },
    });
  try {
    const [median, count] = await Promise.all([
      post(spec),
      post({ ...spec, countRows: true, y: [] }),
    ]);
    expect(median.statusCode, median.body).toBe(200);
    expect(median.json().rows).toEqual([["2026-01-01", "20000"]]);
    expect(count.json().groupCounts).toEqual([20000]);
    expect(median.body.length).toBeLessThan(1024);
    expect(read).toHaveBeenCalledOnce();
    const labeled = await post({ ...spec, labelColumn: "district" });
    expect(labeled.json()).toMatchObject({
      indexes: [0, 1, 2], rows: [["2026-01-01", "20000", "A"]],
    });
    await post(spec);
    expect(read).toHaveBeenCalledOnce();
    result.rowCount++;
    await post(spec);
    expect(read).toHaveBeenCalledTimes(2);
    const bad = await app.inject({
      method: "POST",
      url: "/api/chart-data",
      payload: {
        resultSetId: result.id,
        query: spec,
        visualTable: createEmptyVisualTable(),
      },
    });
    expect(bad.statusCode).toBe(422);
    expect(guard).toHaveBeenCalledTimes(6);
  } finally {
    result.rowCount = 40000;
    await app.close();
  }
});

it("recomputes linked manual charts from the edited formula and shared filters", async () => {
  const app = Fastify();
  const read = vi.fn(async () => []);
  registerChartDataRoutes(
    app,
    () => {},
    async () => result,
    read,
  );
  const visualTable = createEmptyVisualTable();
  visualTable.columns = [
    { id: "city", name: "Город", type: "text" },
    { id: "qty", name: "Количество", type: "number" },
    {
      id: "cost",
      name: "Стоимость",
      type: "number",
      formula: "Количество * 2",
    },
  ];
  visualTable.rows = [
    { id: "one", values: { city: "Москва", qty: 3 } },
    { id: "two", values: { city: "Москва", qty: 5 } },
    { id: "three", values: { city: "Пермь", qty: 1 } },
  ];
  visualTable.filters = [{ columnId: "qty", op: "gt", value: "1" }];
  const load = async (aggregate: string) => {
    const r = await app.inject({
      method: "POST",
      url: "/api/chart-data",
      payload: {
        visualTable,
        query: { kind: "bar", x: "city", y: ["cost"], analysis: { aggregate } },
      },
    });
    expect(r.statusCode, r.body).toBe(200);
    return r.json();
  };
  try {
    const total = await load("sum");
    expect(total.rows).toEqual([["Москва", "16"]]);
    expect(total.indexes).toEqual([0, 2]);
    expect(
      tableChartSeries(total, {
        kind: "bar",
        x: "city",
        y: ["cost"],
        legend: false,
      })[0].data[0][1],
    ).toBe(16);
    expect((await load("avg")).rows).toEqual([["Москва", "8"]]);
    visualTable.columns[2].formula = "Количество * 3";
    expect((await load("sum")).rows).toEqual([["Москва", "24"]]);
    expect(read).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});

it("samples resources only on demand without exposing data or caching", async () => {
  const app = Fastify();
  const guard = vi.fn();
  const query = vi.fn((sql: string) => ({
    rows: [
      sql.includes("result_sets")
        ? { count: 3, bytes: 42 }
        : { activeTurns: 2 },
    ],
  }));
  registerResourceRoutes(app, { db: { query } } as never, guard, () => 1);
  expect(query).not.toHaveBeenCalled();
  try {
    const response = await app.inject("/api/settings/resources");
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.json()).toMatchObject({
      activeRuns: 1,
      activeTurns: 2,
      results: { count: 3, bytes: 42 },
      tables: { active: 0, queued: 0 },
      memory: { pressure: expect.any(Boolean), budget: expect.any(Number), queued: 0, reserved: 0 },
    });
    expect(response.json().rss).toBeGreaterThan(0);
    expect(guard).toHaveBeenCalledOnce();
  } finally {
    await app.close();
  }
});
