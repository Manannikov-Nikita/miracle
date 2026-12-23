// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { act, createElement, useState } from "react";
import { getGridApi } from "ag-grid-community";
import { createRoot, type Root } from "react-dom/client";
import ResultView, { ChartSettings } from "../src/client/board/ResultView";
import { ChartWarningScope } from "../src/client/board/ChartDataWarning";
import {
  createTableSpec,
  tableReshapeIds,
} from "../src/client/board/tableModel";
import type { ResultSet, TableSpec } from "../src/shared/types";
import { api, evaluateVisualTable, getResultRows } from "../src/client/api";
import {
  BoardTableMenuContext,
  createTableMenuRegistry,
} from "../src/client/board/board-table-menu";
import {
  createResultVisualTable,
  type VisualTableSpec,
  VISUAL_TABLE_VALUE_UNSUPPORTED,
} from "../src/shared/visual-table";
import * as clipboard from "../src/client/clipboard-text";
import { defaultChart } from "../src/client/board/model";
import MarkdownResultBlock from "../src/client/board/MarkdownResultBlock";
import { chartTableData } from "../src/client/board/chartTableModel";

vi.mock("../src/client/api", () => ({
  api: vi.fn(),
  getResultRows: vi.fn(),
  evaluateVisualTable: vi.fn(),
}));
vi.mock("../src/client/components/Select", () => ({
  Select: (props: any) =>
    createElement(
      "select",
      {
        "aria-label": props["aria-label"],
        value: props.value,
        onChange: (event: any) => props.onValueChange(event.target.value),
      },
      props.options.map((option: any) =>
        createElement(
          "option",
          {
            key: option.value,
            value: option.value,
          },
          option.label,
        ),
      ),
    ),
}));

let root: Root;
let host: HTMLDivElement;
let result: ResultSet;
const rows = [
  ["B", 20, 200],
  ["A", 10, 100],
  ["C", 30, 300],
];
const chart = {
  kind: "bar" as const,
  x: "city",
  y: ["jan"],
  legend: true,
  showLabels: true,
};
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  result = {
    id: crypto.randomUUID(),
    columns: [
      { id: "city", name: "Город", type: "String" },
      { id: "jan", name: "Январь", type: "UInt64" },
      { id: "feb", name: "Февраль", type: "UInt64" },
    ],
    rowCount: 3,
    byteCount: 100,
    createdAt: "2026-11-05",
    source: { connectionId: "connection", sql: "select city, jan, feb" },
  };
  vi.mocked(getResultRows)
    .mockReset()
    .mockResolvedValue({ result, rows: rows.slice(0, 1), offset: 0, total: 3 });
  vi.mocked(api).mockReset().mockResolvedValue({ result, rows });
  vi.mocked(evaluateVisualTable).mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
async function render(table: TableSpec, onMetadata = vi.fn()) {
  await act(async () =>
    root.render(
      createElement(ResultView, {
        id: result.id,
        view: "chart",
        chart,
        table,
        onMetadata,
      }),
    ),
  );
}
it("keeps a selected pivot metric when reopening a Markdown chart", async () => {
  const table: TableSpec = {
    ...createTableSpec(result.columns),
    reshape: { kind: "pivot", rows: ["jan"], column: "city", value: "feb" },
  };
  const columns = chartTableData(result.columns, rows, table).columns;
  const metric = columns[2];
  const saved = { ...chart, x: columns[0].id, y: [metric.id] };
  const onChange = vi.fn();
  await act(async () => root.render(createElement(MarkdownResultBlock, {
    block: { resultSetId: result.id, view: "chart", table, chart: saved },
    readOnly: false, onChange, onSource: vi.fn(),
  })));
  expect(host.querySelector(".bk-legend")).toBeNull();
  const plot = host.querySelector('.bk-chart svg[role="img"]');
  expect(plot?.getAttribute("aria-label")?.split(" · ")).toContain(metric.name);
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Построить график"]')!.click());
  expect(onChange.mock.lastCall?.[0].chart.y).toEqual([metric.id]);
});

async function markdownEditor(view: "chart" | "table") {
  await import("../src/client/board/SnapshotTableGrid");
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  Object.defineProperty(HTMLElement.prototype, "scrollTo", {
    configurable: true, value: vi.fn(),
  });
  onTestFinished(() => Reflect.deleteProperty(HTMLElement.prototype, "scrollTo"));
  const block = { resultSetId: result.id, view, chart };
  const onChange = vi.fn(), onSource = vi.fn();
  const render = async (readOnly: boolean) => {
    await act(async () => root.render(createElement(MarkdownResultBlock, {
      block, readOnly, onChange, onSource,
    })));
  };
  await render(false);
  const open = async () => {
    const trigger = host.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!;
    expect(trigger.getAttribute("aria-label")).toBe(
      view === "chart" ? "Настройки графика" : "Настройки таблицы",
    );
    await act(async () => trigger.click());
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Редактор результата SQL");
    expect(host.contains(dialog)).toBe(false);
    const click = async (label: string) => {
      const button = [...dialog.querySelectorAll("button")].find(
        item => item.textContent?.trim() === label || item.getAttribute("aria-label") === label,
      );
      expect(button).toBeDefined();
      await act(async () => button!.click());
    };
    return { trigger, dialog, click };
  };
  return { open, render, block, onChange, onSource };
}

it("previews both Markdown result modes and applies their settings in a single change", async () => {
  const { open, onChange, block } = await markdownEditor("table");
  const { dialog, click } = await open();
  const wraps = (element: HTMLElement) =>
    getGridApi(element.querySelector<HTMLElement>(".ag-root-wrapper")!)!
      .getColumn("city")!.getColDef().wrapText;
  await vi.waitFor(() => expect(dialog.querySelector(".ag-root-wrapper")).not.toBeNull());
  expect(dialog.querySelector('[aria-label="Параметры таблицы"]')).not.toBeNull();
  await click("Вид");
  const wrap = [...dialog.querySelectorAll("label")].find(
    label => label.textContent?.includes("Переносить текст"),
  )!.querySelector("input")!;
  await act(async () => wrap.click());
  expect(wraps(dialog)).toBe(true);
  expect(wraps(host)).toBeFalsy();
  await click("График");
  expect(dialog.querySelector('[aria-label="Параметры графика"]')).not.toBeNull();
  expect(dialog.querySelector(".bk-chart")).not.toBeNull();
  const axis = () => dialog.querySelector<HTMLInputElement>('[aria-label="Показывать ось X"]')!;
  await act(async () => axis().click());
  await click("Таблица");
  expect(wraps(dialog)).toBe(true);
  await click("График");
  expect(axis().checked).toBe(false);
  expect(onChange).not.toHaveBeenCalled();
  await click("Применить");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(onChange).toHaveBeenCalledExactlyOnceWith({
    resultSetId: block.resultSetId, view: "chart",
    table: expect.objectContaining({ wrap: true }),
    chart: { ...chart, showXAxis: false },
  });
  expect(block).toEqual({ resultSetId: result.id, view: "table", chart });
});

it("closes metric choices with Escape before dismissing the chart draft", async () => {
  const { open, onChange } = await markdownEditor("chart");
  const { dialog, click } = await open();
  await act(async () => dialog.querySelector<HTMLElement>('summary[aria-label="Ось Y"]')!.click());
  await click("Добавить метрику");
  const escape = () => act(async () => {
    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  });
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Добавить · Февраль");
  await escape();
  expect(dialog.isConnected).toBe(true);
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Добавить метрику");
  expect(dialog.querySelector('[aria-label="Добавить · Февраль"]')).toBeNull();
  await escape();
  expect(dialog.isConnected).toBe(false);
  expect(onChange).not.toHaveBeenCalled();
});

it.each(["Отмена", "Закрыть", "Escape"])(
  "discards a Markdown chart draft on %s and restores focus",
  async action => {
    const { open, onChange } = await markdownEditor("chart");
    const { trigger, dialog, click } = await open();
    await act(async () => dialog.querySelector<HTMLInputElement>('[aria-label="Показывать ось X"]')!.click());
    if (action === "Escape") {
      await act(async () => {
        dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      });
    } else await click(action);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await vi.waitFor(() => expect(document.activeElement).toBe(trigger));
    const reopened = await open();
    expect(reopened.dialog.querySelector<HTMLInputElement>('[aria-label="Показывать ось X"]')!.checked).toBe(true);
    await reopened.click("Применить");
    expect(onChange).not.toHaveBeenCalled();
  },
);

it("prevents a malformed threshold from detaching the Markdown snapshot", async () => {
  const { open, onChange } = await markdownEditor("table");
  const { dialog, click } = await open();
  await click("Порог");
  const field = dialog.querySelector<HTMLInputElement>('[aria-label="Порог 1 · от"]')!;
  const setThreshold = async (value: string) => {
    await act(async () => {
      field.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => field.blur());
  };
  await setThreshold("1e-1001");
  expect(dialog.querySelector('.modal-actions [role="alert"]')?.textContent).toContain("пороги");
  await click("Применить");
  expect(onChange).not.toHaveBeenCalled();
  await setThreshold("100");
  await click("Применить");
  expect(onChange).toHaveBeenCalledOnce();
});

it("drops a Markdown draft when the document becomes read-only", async () => {
  const { render, open, onChange, onSource } = await markdownEditor("chart");
  const { click } = await open();
  await click("Таблица");
  await render(true);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(host.querySelector('[aria-haspopup="dialog"]')).toBeNull();
  expect(host.querySelector('[aria-label="Редактировать Markdown блока"]')).toBeNull();
  for (const label of ["Показать таблицу", "Построить график"]) {
    expect(host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.disabled).toBe(true);
  }
  await render(false);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(onChange).not.toHaveBeenCalled();
  expect(onSource).not.toHaveBeenCalled();
});

const pointValues = () =>
  [...host.querySelectorAll(".bk-value")].map((node) =>
    Number(node.textContent),
  );
const axisColor = () =>
  host
    .querySelector<HTMLElement>(".bk-chart")
    ?.style.getPropertyValue("--bk-muted");
const markColors = () =>
  [...host.querySelectorAll(".bk-bar")].map((node) =>
    node.getAttribute("fill"),
  );

it.each(["chart", "table"] as const)(
  "keeps the saved formula grid active in the %s view of a legacy pivot",
  async (view) => {
    const grid = createResultVisualTable({
      ...result,
      id: crypto.randomUUID(),
    });
    vi.mocked(evaluateVisualTable).mockResolvedValue({
      columns: grid.columns,
      rows: [],
      summaries: {},
      sourceRowCount: 0,
      totalRowCount: 0,
      offset: 0,
      limit: 500,
      sql: "",
      parameters: [],
      elapsedMs: 1,
    });
    await act(async () =>
      root.render(
        createElement(ResultView, {
          id: result.id,
          view,
          visualTable: grid,
          table: {
            ...createTableSpec(result.columns),
            pivot: {
              row: "city",
              column: "jan",
              value: "feb",
              aggregate: "sum",
            },
          },
        }),
      ),
    );
    const open = [...host.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Использовать новый снимок",
    );
    expect(open).toBeUndefined();
    expect(evaluateVisualTable).toHaveBeenCalledWith(
      expect.objectContaining({
        table: expect.objectContaining({
          sourceResultSetId: grid.sourceResultSetId,
        }),
      }),
      expect.anything(),
    );
  },
);

it("charts categorical events as row counts without a numeric source column", async () => {
  const columns = [
    { id: "event_id", name: "event_id", type: "UUID" },
    { id: "category", name: "Категория", type: "String" },
    { id: "active", name: "active", type: "Bool" },
  ];
  const source = { ...result, columns };
  const events = [
    ["a", "view", true],
    ["b", "click", true],
    ["c", "view", false],
  ];
  vi.mocked(getResultRows).mockResolvedValue({
    result: source,
    rows: events,
    offset: 0,
    total: 3,
  });
  vi.mocked(api).mockResolvedValue({ result: source, rows: events });
  const spec = { ...defaultChart(columns), showLabels: true };
  await act(async () =>
    root.render([
      createElement(ResultView, {
        key: "plot",
        view: "chart",
        id: source.id,
        chart: spec,
      }),
      createElement(ChartSettings, {
        key: "settings",
        result: source,
        spec,
        onChange: vi.fn(),
      }),
    ]),
  );
  expect(pointValues()).toEqual([2, 1]);
  expect(
    host.querySelector('summary[aria-label="Ось Y"]')?.textContent,
  ).toContain("Количество строк");
  expect(
    host.querySelector<HTMLSelectElement>('select[aria-label="Ось X"]')?.value,
  ).toBe("category");
  expect(host.querySelector("[role=alert]")).toBeNull();
});

it("plots all evaluated rows and offers the same edited fields in chart settings", async () => {
  const grid = createResultVisualTable(result);
  grid.columns.push({
    id: "twice",
    name: "Двойные продажи",
    type: "number",
    formula: "[Январь] * 2",
  });
  const evaluated = [
    { id: "a", values: { city: "B", jan: 20, feb: 200, twice: "40" } },
    { id: "b", values: { city: "C", jan: 30, feb: 300, twice: "60" } },
  ];
  vi.mocked(evaluateVisualTable).mockImplementation(async ({ offset = 0 }) => ({
    columns: grid.columns,
    rows: evaluated.slice(offset, offset + 1),
    summaries: {},
    sourceRowCount: 3,
    totalRowCount: 2,
    offset,
    limit: 1,
    sql: "",
    parameters: [],
    elapsedMs: 1,
  }));
  const spec = { ...chart, y: ["twice"] };
  await act(async () =>
    root.render([
      createElement(ResultView, {
        key: "plot",
        id: result.id,
        view: "chart",
        chart: spec,
        visualTable: grid,
      }),
      createElement(ChartSettings, {
        key: "settings",
        result,
        spec,
        visualTable: grid,
        onChange: vi.fn(),
      }),
    ]),
  );
  expect(pointValues()).toEqual([40, 60]);
  expect(
    host.querySelector('select[aria-label="Ось X"]')?.textContent,
  ).toContain("Двойные продажи");
  expect(
    vi.mocked(evaluateVisualTable).mock.calls.map(([page]) => page.offset),
  ).toEqual([0, 1]);
  expect(api).not.toHaveBeenCalled();
});

it.each([false, true])(
  "loads a chart from one compact table snapshot or falls back to paging (oversized: %s)",
  async (oversized) => {
    const client =
      await vi.importActual<typeof import("../src/client/api")>(
        "../src/client/api",
      );
    vi.mocked(evaluateVisualTable).mockImplementation(
      client.evaluateVisualTable,
    );
    const grid = createResultVisualTable(result);
    const requests: { snapshot?: boolean; offset?: number }[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      const request = JSON.parse(String(init.body));
      requests.push(request);
      if (request.snapshot)
        return oversized
          ? Response.json(
              { code: "VISUAL_TABLE_SNAPSHOT_TOO_LARGE" },
              { status: 422 },
            )
          : Response.json({ rows });
      const { offset } = request;
      const [city, jan, feb] = rows[offset];
      return Response.json({
        rows: [{ id: String(offset), values: { city, jan, feb } }],
        offset,
        totalRowCount: rows.length,
      });
    });
    const plot = (visualTable: VisualTableSpec) =>
      act(async () =>
        root.render(
          createElement(ResultView, {
            id: result.id,
            view: "chart",
            chart,
            visualTable,
          }),
        ),
      );
    await plot(grid);
    expect(pointValues()).toEqual([20, 10, 30]);
    expect(requests[0]).toEqual({ table: grid, snapshot: true });
    expect(requests.slice(1).map((page) => page.offset)).toEqual(
      oversized ? [0, 1, 2] : [],
    );
    await plot({
      ...grid,
      columns: grid.columns.map((column) => ({ ...column, width: 200 })),
    });
    expect(pointValues()).toEqual([20, 10, 30]);
    expect(requests).toHaveLength(oversized ? 4 : 1);
  },
);

it("edits an original SQL cell from a reshaped table and restores the projection over that edit", async ({
  onTestFinished,
}) => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Object.defineProperty(HTMLElement.prototype, "scrollTo", {
    configurable: true,
    value: vi.fn(),
  });
  onTestFinished(() =>
    Reflect.deleteProperty(HTMLElement.prototype, "scrollTo"),
  );
  const table: TableSpec = {
    ...createTableSpec(result.columns),
    reshape: {
      kind: "melt",
      columns: ["jan", "feb"],
      keyName: "Месяц",
      valueName: "Продажи",
    },
  };
  const registry = createTableMenuRegistry();
  const command = (label: string) =>
    registry.getItems().find((item) => item.label === label);
  const select = async (label: string) => {
    expect(command(label)).toBeDefined();
    await act(async () => command(label)?.onSelect?.());
  };
  vi.mocked(evaluateVisualTable)
    .mockReset()
    .mockImplementation(async ({ table }) => {
      const evaluated = rows.map(([city, jan, feb], i) => {
        const id = `${result.id}:${i}`;
        return {
          id,
          values: {
            city,
            jan:
              table.edits.find(
                (edit) => edit.rowId === id && edit.columnId === "jan",
              )?.value ?? jan,
            feb,
          },
        };
      });
      return {
        columns: table.columns,
        rows: evaluated,
        sourceRowCount: rows.length,
        totalRowCount: rows.length,
        summaries: {},
        offset: 0,
        limit: 500,
        elapsedMs: 0,
        sql: "",
        parameters: [],
      };
    });
  function Card() {
    const [grid, setGrid] = useState<VisualTableSpec>();
    return createElement(
      BoardTableMenuContext.Provider,
      { value: registry },
      createElement(ResultView, {
        view: "table",
        id: result.id,
        table,
        visualTable: grid,
        onVisualTableChange: setGrid,
      }),
    );
  }
  await act(async () => {
    await Promise.all([
      import("../src/client/board/SnapshotTableGrid"),
      import("../src/client/board/SqlTableView"),
    ]);
    root.render(createElement(Card));
  });
  await vi.waitFor(() => expect(host.textContent).toContain("Месяц"));
  expect(evaluateVisualTable).not.toHaveBeenCalled();
  await select("Редактировать исходные строки");
  await vi.waitFor(() =>
    expect(host.querySelector('.sql-table-grid-frame [aria-label="Редактируемая таблица"]')).not.toBeNull(),
  );
  expect(command("Добавить строку")).toBeDefined();
  expect(host.querySelector('[aria-label="Добавить строку"]')).toBeNull();
  const api = getGridApi(host.querySelector<HTMLElement>(".ag-root-wrapper")!)!;
  await vi.waitFor(() => expect(api.getDisplayedRowAtIndex(0)).toBeDefined());
  const row = api.getDisplayedRowAtIndex(0)!;
  expect(row.data.values.jan).toBe(20);
  await act(async () => api.setFocusedCell(0, "jan"));
  const paste = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(paste, "clipboardData", {
    value: { getData: () => "42" },
  });
  await act(async () =>
    host.querySelector(".board-sql-table")!.dispatchEvent(paste),
  );
  expect(api.getDisplayedRowAtIndex(0)?.data.values.jan).toBe("42");
  await select("Вернуться к преобразованной таблице");
  await vi.waitFor(() => expect(host.textContent).toContain("Месяц"));
  const projected = getGridApi(
    host.querySelector<HTMLElement>(".ag-root-wrapper")!,
  )!;
  await vi.waitFor(() =>
    expect(projected.getDisplayedRowAtIndex(0)?.data).toContain("42"),
  );
});

it.each(["board", "slide", "slideshow"])(
  "keeps selected SQL columns in order alongside a styled layout on a %s",
  async (mode) => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    Object.defineProperty(HTMLElement.prototype, "scrollTo", {
      configurable: true,
      value: vi.fn(),
    });
    onTestFinished(() => {
      Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
    });
    result.columns = Array.from({ length: 10 }, (_, i) => ({
      id: String(i),
      name: "field_" + i,
      type: i === 0 ? "VARCHAR" : "DOUBLE",
    }));
    result.rowCount = 1;
    const row = ["New", 15, 32, 3, 4, 5, 6.42, 7, 8, 9];
    vi.mocked(getResultRows).mockResolvedValue({
      result,
      rows: [row],
      offset: 0,
      total: 1,
    });
    vi.mocked(evaluateVisualTable).mockImplementation(async ({ table }) => ({
      columns: table.columns,
      rows: [
        { id: result.id + ":0", values: Object.fromEntries(row.entries()) },
      ],
      summaries: {},
      sql: "SELECT * FROM source",
      parameters: [],
      sourceRowCount: 1,
      totalRowCount: 1,
      offset: 0,
      limit: 500,
      elapsedMs: 1,
    }));
    const table: TableSpec = {
      ...createTableSpec(result.columns),
      columns: {
        "0": { label: "Рынок", width: 125 },
        "1": { label: "Сделок", width: 105 },
        "2": { label: "Срок", width: 135 },
        "6": { label: "Скидка", width: 135, format: "number", decimals: 2 },
      },
    };
    const visibleColumns = ["0", "6", "1", "2"];
    await act(async () => {
      if (mode !== "slideshow") await import("../src/client/board/SqlTableView");
      root.render(
        createElement(ResultView, {
          id: result.id,
          view: "table",
          visibleColumns,
          table,
          presentationBackground: mode === "board" ? undefined : "#fff",
          onVisualTableChange: mode === "slideshow" ? undefined : vi.fn(),
        }),
      );
    });
    const names = ["Рынок", "Скидка", "Сделок", "Срок"];
    if (mode === "slideshow") {
      await vi.waitFor(() =>
        expect(
          [...host.querySelectorAll("thead th button span")].map(
            (e) => e.textContent,
          ),
        ).toEqual(names),
      );
      return;
    }
    await vi.waitFor(() =>
      expect(host.querySelector(".ag-root-wrapper")).not.toBeNull(),
    );
    const grid = getGridApi(
      host.querySelector<HTMLElement>(".ag-root-wrapper")!,
    )!;
    const displayed = grid.getAllDisplayedColumns();
    expect(displayed.map((c) => c.getColId())).toEqual(visibleColumns);
    expect(displayed.map((c) => c.getColDef().headerName)).toEqual(names);
    expect(displayed.map((c) => c.getActualWidth())).toEqual([
      125, 135, 105, 135,
    ]);
    expect(grid.getColumns()).toHaveLength(10);
    expect(host.querySelector(".sql-table-grid")?.getAttribute("data-visible-column-count")).toBe("4");
  },
);

it.each([undefined, "#ffffff"])("opens an unsaved SQL snapshot in the editable grid on background %s", async (presentationBackground) => {
  Object.defineProperty(HTMLElement.prototype, "scrollTo", {
    configurable: true,
    value: vi.fn(),
  });
  onTestFinished(() => {
    Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.mocked(evaluateVisualTable).mockImplementation(async ({ table }) => ({
    columns: table.columns,
    rows: rows.map(([city, jan, feb], index) => ({
      id: `${result.id}:${index}`,
      values: { city, jan, feb },
    })),
    summaries: {},
    sql: "SELECT * FROM source",
    parameters: [],
    sourceRowCount: result.rowCount,
    totalRowCount: result.rowCount,
    offset: 0,
    limit: 500,
    elapsedMs: 1,
  }));
  const registry = createTableMenuRegistry();
  const save = vi.fn(),
    capability = vi.fn();
  const commands = () => registry.getItems().map((item) => item.label);
  const copy = "Скопировать таблицу в Markdown";
  await act(async () => {
    await import("../src/client/board/SqlTableView");
    root.render(
      createElement(
        BoardTableMenuContext.Provider,
        { value: registry },
        createElement(ResultView, {
          id: result.id,
          view: "table",
          visualTableEnabled: false,
          onVisualTableChange: save,
          presentationBackground,
          onSourceCapability: capability,
        }),
      ),
    );
  });
  await vi.waitFor(() =>
    expect(host.querySelector(".ag-root-wrapper")).not.toBeNull(),
  );
  expect(save).not.toHaveBeenCalled();
  expect(capability).toHaveBeenCalledWith(result.id, true);
  expect(host.querySelector('[data-column-name="jan"]')?.tagName).toBe("BUTTON");
  expect(host.querySelector('[data-column-formula="jan"]')).not.toBeNull();
  const grid = getGridApi(host.querySelector<HTMLElement>(".ag-root-wrapper")!)!;
  await act(async () => grid.setFocusedCell(0, "jan"));
  const paste = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(paste, "clipboardData", { value: { getData: () => "73" } });
  await act(async () => host.querySelector(".board-sql-table")!.dispatchEvent(paste));
  expect(save).toHaveBeenCalledWith(expect.objectContaining({
    edits: [expect.objectContaining({ rowId: result.id + ":0", columnId: "jan", value: "73" })],
  }));
  expect(commands().includes("Добавить столбец")).toBe(!presentationBackground);
  expect(!!host.querySelector('[aria-label="Добавить столбец"]')).toBe(!!presentationBackground);
  expect(commands()).not.toContain(copy);
  const more = registry.getItems().find((item) => item.label === "Ещё");
  const copyItem = more?.children?.find((item) => item.label === copy);
  expect(copyItem?.disabled).toBe(false);
  expect(commands()).not.toContain("Формулы");
  expect(commands()).not.toContain("Обычный вид");
  expect(host.querySelector(".sql-table-toolbar")).toBeNull();
  expect(host.querySelector(".sql-table-source-legend")).toBeNull();
  const write = vi.spyOn(clipboard, "writeClipboardText").mockResolvedValue();
  try {
    await act(async () => copyItem!.onSelect!());
    expect(write).toHaveBeenCalledOnce();
    expect(await write.mock.calls[0][0]).toContain(
      "| Город | Январь | Февраль |",
    );
    expect(await write.mock.calls[0][0]).toContain("| C | 30 | 300 |");
  } finally {
    write.mockRestore();
  }
});

it("reads an incompatible source as a snapshot and keeps errors on a saved grid with edits", async ({
  onTestFinished,
}) => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Object.defineProperty(HTMLElement.prototype, "scrollTo", {
    configurable: true,
    value: vi.fn(),
  });
  onTestFinished(() =>
    Reflect.deleteProperty(HTMLElement.prototype, "scrollTo"),
  );
  const error = Object.assign(new Error("Неподдерживаемая точность"), {
    code: VISUAL_TABLE_VALUE_UNSUPPORTED,
  });
  const capability = vi.fn(),
    save = vi.fn();
  let reject: (err: Error) => void;
  vi.mocked(evaluateVisualTable)
    .mockRejectedValue(error)
    .mockImplementationOnce(
      () =>
        new Promise((_, no) => {
          reject = no;
        }),
    );
  await act(async () => {
    await import("../src/client/board/SqlTableView");
    root.render(
      createElement(ResultView, {
        id: result.id,
        view: "table",
        onSourceCapability: capability,
        onVisualTableChange: save,
      }),
    );
  });
  await vi.waitFor(() => expect(evaluateVisualTable).toHaveBeenCalled());
  expect(
    host.querySelector('[aria-label^="Переименовать столбец"]'),
  ).toBeNull();
  const pendingGrid = getGridApi(
    host.querySelector<HTMLElement>(".ag-root-wrapper")!,
  )!;
  await act(async () =>
    pendingGrid.setColumnWidths(
      [{ key: "city", newWidth: 150 }],
      true,
      "uiColumnResized",
    ),
  );
  expect(save).not.toHaveBeenCalled();
  await act(async () => reject!(error));
  await act(async () => {
    await import("../src/client/board/SnapshotTableGrid");
  });
  await vi.waitFor(() =>
    expect(
      host.querySelector(
        '[aria-label="Таблица результата SQL"] .ag-root-wrapper',
      ),
    ).not.toBeNull(),
  );
  expect(host.textContent).not.toContain(error.message);
  expect(capability).toHaveBeenCalledWith(result.id, false);
  expect(capability).not.toHaveBeenCalledWith(result.id, true);
  const saved = createResultVisualTable(result);
  saved.columns.push({
    id: "double",
    name: "Удвоенная",
    type: "number",
    formula: "[Январь] * 2",
  });
  await act(async () =>
    root.render(
      createElement(ResultView, {
        id: result.id,
        view: "table",
        visualTableEnabled: false,
        visualTable: saved,
      }),
    ),
  );
  await vi.waitFor(() => expect(host.textContent).toContain(error.message));
  expect(
    host.querySelector('[aria-label="Таблица результата SQL"]'),
  ).toBeNull();
  expect(vi.mocked(evaluateVisualTable).mock.lastCall?.[0].table).toEqual(
    saved,
  );
});

it("updates presentation chart contrast when the slide background changes without rereading data", async () => {
  const table = createTableSpec(result.columns);
  const show = async (presentationBackground: string) =>
    act(async () =>
      root.render(
        createElement(ResultView, {
          id: result.id,
          view: "chart",
          chart,
          table,
          presentationBackground,
        }),
      ),
    );
  await show("#ffffff");
  expect(axisColor()).toBe("#475569");
  const reads = vi.mocked(api).mock.calls.length;
  const resultReads = vi.mocked(getResultRows).mock.calls.length;
  const seriesColors = markColors();
  await show("#202124");
  expect(axisColor()).toBe("#a9adb1");
  expect(markColors()).toEqual(seriesColors);
  expect(api).toHaveBeenCalledTimes(reads);
  expect(getResultRows).toHaveBeenCalledTimes(resultReads);
});

it("charts the filtered and sorted complete table, then updates without rereading the snapshot", async () => {
  const table: TableSpec = {
    ...createTableSpec(result.columns),
    filters: [{ column: "jan", op: "gte", value: "20" }],
    sort: { column: "jan", direction: "desc" },
  };
  const onMetadata = vi.fn();
  await render(table, onMetadata);
  expect(pointValues()).toEqual([30, 20]);
  expect(api).toHaveBeenCalledWith(
    expect.stringMatching(/\/table$/),
    expect.anything(),
  );
  expect(onMetadata).toHaveBeenCalledWith(result);
  const reads = vi.mocked(api).mock.calls.length;
  await render({
    ...table,
    filters: [{ column: "city", op: "eq", value: "A" }],
  });
  expect(pointValues()).toEqual([10]);
  expect(api).toHaveBeenCalledTimes(reads);
});

it("uses the reshaped schema and renamed fields in chart settings", async () => {
  const table: TableSpec = {
    ...createTableSpec(result.columns),
    reshape: {
      kind: "melt",
      columns: ["jan", "feb"],
      keyName: "Месяц",
      valueName: "Продажи",
    },
    columns: { city: { label: "Место" } },
  };
  await act(async () =>
    root.render(
      createElement(ChartSettings, {
        result,
        table,
        spec: chart,
        onChange: vi.fn(),
      }),
    ),
  );
  const x = host.querySelector<HTMLSelectElement>(
    'select[aria-label="Ось X"]',
  )!;
  expect([...x.options].map((o) => o.textContent)).toEqual([
    "Место",
    "Месяц",
    "Продажи",
  ]);
  expect(host.querySelector('input[type="checkbox"]:checked')).not.toBeNull();
  expect(
    host.querySelector(".board-chart-settings")?.textContent,
  ).not.toContain("Январь");
  expect(host.querySelector(".chart-binding-error")?.textContent).toContain(
    "«Январь»",
  );
  expect([...x.options].map((o) => o.value)).toContain(
    tableReshapeIds(result.columns).value,
  );
});

it("shows reshape conflicts directly instead of drawing the raw snapshot", async () => {
  await render({
    ...createTableSpec(result.columns),
    reshape: { kind: "pivot", rows: [], column: "city", value: "jan" },
  });
  expect(host.querySelector('[role="img"]')).toBeNull();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "Поля скрыты или недоступны",
  );
  const table: TableSpec = {
    ...createTableSpec(result.columns),
    reshape: { kind: "pivot", rows: [], column: "city", value: "jan" },
  };
  const transformed = chartTableData(result.columns, rows, table);
  const pivot = defaultChart(transformed.columns);
  await act(async () =>
    root.render(
      createElement(ResultView, {
        id: result.id,
        view: "chart",
        table,
        chart: pivot,
      }),
    ),
  );
  expect(host.querySelector('[role="img"]')).not.toBeNull();
  // The same category with no row key would overwrite a cell.
  result = { ...result, id: crypto.randomUUID() };
  vi.mocked(getResultRows).mockResolvedValue({
    result,
    rows,
    offset: 0,
    total: 3,
  });
  vi.mocked(api).mockResolvedValue({ result, rows: [...rows, ["B", 99, 999]] });
  await render({
    ...createTableSpec(result.columns),
    reshape: { kind: "pivot", rows: [], column: "city", value: "jan" },
  });
  const alert = host.querySelector('[role="alert"]');
  expect(alert?.textContent).toMatch(/конфликт/i);
  expect(
    alert?.querySelector(".error-hint")?.textContent ?? alert?.textContent,
  ).toMatch(/ключ/i);
  expect(host.querySelector('[role="img"]')).toBeNull();
});

it("shows an empty filtered pivot without demanding columns that have no values yet", async () => {
  await render({
    ...createTableSpec(result.columns),
    filters: [{ column: "city", op: "eq", value: "absent" }],
    reshape: { kind: "pivot", rows: ["city"], column: "feb", value: "jan" },
  });
  expect(host.textContent).toContain("Нет строк, подходящих под фильтры.");
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it("mounts linked chart settings on first use and retains them on tab switches", async () => {
  vi.mocked(api).mockResolvedValue(chartTableData(result.columns, rows));
  await act(async () => root.render(createElement(ChartSettings, {
    result,
    spec: { ...chart, analysis: {} },
    linked: true,
    onChange: vi.fn(),
  })));
  const tab = (name: string) => act(async () => {
    host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!.click();
  });
  const palette = () => host.querySelector('[aria-label="Палитра"]');
  const axis = () => host.querySelector('[aria-label="Шкала X"]');
  expect(axis()).toBeNull();
  expect(palette()).toBeNull();
  await tab("Оси");
  expect(axis()).not.toBeNull();
  await tab("Оформление");
  const picker = palette();
  expect(picker).not.toBeNull();
  await tab("Данные");
  await tab("Оформление");
  expect(palette()).toBe(picker);
  expect(api).toHaveBeenCalledTimes(1);
});

it("blocks a hidden metric until it is explicitly restored or replaced, even on a style edit", async () => {
  const layout: TableSpec = {
    ...createTableSpec(result.columns),
    columns: { jan: { hidden: true } },
  };
  const saved = {
    ...chart,
    numberFormat: "percent100" as const,
    axisSettings: { left: { unit: "п.п." } },
  };
  await render(layout);
  expect(host.querySelector('[role="img"]')).toBeNull();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "Поля скрыты",
  );
  const onChange = vi.fn(),
    onTableChange = vi.fn();
  await act(async () =>
    root.render(
      createElement(ChartSettings, {
        result,
        spec: saved,
        table: layout,
        onChange,
        onTableChange,
      }),
    ),
  );
  expect(onChange).not.toHaveBeenCalled();
  const action = (label: string) =>
    [...host.querySelectorAll("button")].find((el) =>
      el.textContent?.includes(label),
    )!;
  await act(async () => action("Оформление").click());
  const grid = [...host.querySelectorAll("label")]
    .find((el) => el.textContent?.trim() === "Сетка")!
    .querySelector("input")!;
  await act(async () => grid.click());
  expect(onChange).toHaveBeenLastCalledWith({ ...saved, showGrid: false });
  await act(async () => action("Вернуть в таблицу").click());
  const restored = onTableChange.mock.calls[0][0];
  expect(restored.columns.jan.hidden).toBe(false);
  await act(async () => action("Выбрать").click());
  const replacement = onChange.mock.lastCall![0];
  expect(replacement.y).toEqual(["feb"]);
  expect(replacement.numberFormat).toBeUndefined();
  expect(replacement.axisSettings).toBeUndefined();
  await render(restored);
  expect(pointValues()).toEqual([20, 10, 30]);
});

it("shows each repeated value with a notch and no overlap warning", async () => {
  vi.mocked(api).mockResolvedValue({
    result,
    rows: [
      ["A", 10, 0],
      ["A", 5, 0],
    ],
  });
  await render(createTableSpec(result.columns));
  expect(host.querySelector(".chart-data-warning")).toBeNull();
  const marks = host.querySelector(".bk-observation-ticks path")?.getAttribute("d");
  expect(marks?.match(/M/g)).toHaveLength(2);
  expect(pointValues()).toEqual([10, 5]);
});

it("dismisses a warning on one board card across plot eviction and shows a new warning", async () => {
  const table = createTableSpec(result.columns);
  const onClick = vi.fn();
  const card = (key: string, id: string | null) =>
    createElement(ChartWarningScope, {
      key,
      children: id && createElement(ResultView, {
        id,
        view: "chart",
        chart: { ...chart, stacked: true, series: "feb", stackMode: id === result.id ? "absolute" : "percent" },
        table,
      }),
    });
  const display = (first: string | null) =>
    act(async () =>
      root.render(
        createElement("section", { onClick }, card("one", first), card("two", result.id)),
      ),
    );
  const warnings = () => host.querySelectorAll(".chart-data-warning");
  vi.mocked(api).mockResolvedValue({
    result,
    rows: [
      ["A", 10, 0],
      ["A", 5, 0],
    ],
  });
  await display(result.id);
  expect(warnings()).toHaveLength(2);
  const calls = vi.mocked(api).mock.calls.length;
  const close = warnings()[0].querySelector<HTMLButtonElement>(
    'button[aria-label="Скрыть предупреждение"]',
  )!;
  await act(async () => close.click());
  expect(onClick).not.toHaveBeenCalled();
  expect(warnings()).toHaveLength(1);
  expect(host.querySelectorAll(".bk-bar")).toHaveLength(2);
  expect(api).toHaveBeenCalledTimes(calls);

  await display(null);
  await display(result.id);
  expect(warnings()).toHaveLength(1);
  const next = { ...result, id: crypto.randomUUID() };
  vi.mocked(getResultRows).mockResolvedValue({ result: next, rows: [], offset: 0, total: 2 });
  vi.mocked(api).mockResolvedValue({
    result: next,
    rows: [
      ["B", 8, 0],
      ["B", 9, 0],
    ],
  });
  await display(next.id);
  expect(warnings()).toHaveLength(2);
  expect(warnings()[0].textContent).toContain("перед расчётом долей");
  expect(warnings()[1].textContent).toContain("сумма");
});
