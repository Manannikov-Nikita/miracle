// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { chooseSelectOption } from "./helpers/select";
import { api } from "../src/client/api";
import Inspector from "../src/client/board/Inspector";
import { chartMetricColumns } from "../src/shared/chart-aggregates";
import { prepareTableData } from "../src/shared/tableModel";
import { createResultNode } from "../src/client/board/model";
import { compactChart, resolveChart } from "../src/shared/linked-charts";
import { createToolNode } from "../src/client/board/canvas-tools";
import {
  buildTable,
  createTableSpec,
  formatTableCell,
} from "../src/client/board/tableModel";
import type { BoardNode, ResultSet, TableSpec } from "../src/shared/types";
import type { TableColumnOptions } from "../src/shared/tableTypes";
import {
  createEmptyVisualTable,
  createResultVisualTable,
} from "../src/shared/visual-table";

vi.mock("../src/client/api", () => ({ api: vi.fn(), getResultRows: vi.fn() }));

const result: ResultSet = {
  id: "result-inspector",
  columns: [
    { id: "month", name: "Месяц", type: "Date" },
    { id: "revenue", name: "Выручка", type: "Float64" },
  ],
  rowCount: 2,
  byteCount: 64,
  createdAt: "2026-10-23T00:00:00Z",
  source: { connectionId: "connection", sql: "select month, revenue" },
};
const table: TableSpec = {
  version: 1,
  sourceSchema: '[["month","Месяц","Date"],["revenue","Выручка","Float64"]]',
  columns: { revenue: { format: "currency", currency: "RUB" } },
  sort: { column: "revenue", direction: "desc" },
  wrap: true,
};
function fixture(view: "chart" | "table" = "chart"): BoardNode {
  return {
    id: "node-inspector",
    type: "artifact",
    position: { x: 15, y: 20 },
    data: {
      title: "Выручка по месяцам",
      kind: "result",
      resultSetId: result.id,
      view,
      chart: { kind: "line", x: "month", y: ["revenue"], legend: true },
      table,
      visibleColumns: ["month"],
    },
  };
}

// Render the actual inspector and both real settings components. A settings-only
// harness would miss a wiring regression that mounts the wrong component.
describe("board inspector settings integration", () => {
  let container: HTMLDivElement;
  let root: Root;
  let current: BoardNode;
  let changes: BoardNode[];
  let uncaught: unknown[];

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: vi.fn(),
    });
    container = document.createElement("div");
    document.body.appendChild(container);
    uncaught = [];
    changes = [];
    root = createRoot(container, {
      onUncaughtError: (error) => uncaught.push(error),
    });
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    vi.unstubAllGlobals();
  });

  async function render(
    node: BoardNode,
    options: {
      editable?: boolean;
      supportsGrid?: boolean | "checking";
      missingMetadata?: boolean;
      result?: ResultSet;
      presentation?: boolean;
    } = {},
  ) {
    const source = options.result ?? result;
    vi.mocked(api).mockImplementation(async (path, request) => {
      // Grouped charts read the prepared projection, raw charts the saved rows.
      if (path === "/api/chart-data") {
        const { query } = JSON.parse(String(request?.body));
        const data = prepareTableData(source.columns, []);
        return { ...data, columns: chartMetricColumns(query, data.columns) };
      }
      return { result: source, rows: [["2026-09-01", 10], ["2026-10-01", 20]] };
    });
    function Board() {
      const [value, setValue] = useState(node);
      current = value;
      return createElement(Inspector, {
        node: value,
        result: options.missingMetadata ? undefined : source,
        editable: options.editable ?? true,
        supportsGrid: options.supportsGrid,
        presentation: options.presentation,
        change(next) {
          changes.push(next);
          setValue(next);
        },
        close() {},
        openSource() {},
      });
    }
    await act(async () => root.render(createElement(Board)));
  }
  it.each([false, true])(
    "preserves a text block's saved name without a separate name field (presentation %s)",
    async (presentation) => {
      const node: BoardNode = {
        ...fixture(),
        data: {
          kind: "text",
          title: "Имя прежнего блока",
          text: "Текст на холсте",
        },
      };
      await render(node, { presentation });
      expect(
        [...container.querySelectorAll("label")].some(
          (label) => label.textContent?.trim() === "Название",
        ),
      ).toBe(false);
      expect(changes).toEqual([]);
      await click(
        container.querySelector<HTMLButtonElement>('button[title="Заголовок второго уровня"]')!,
      );
      expect(current.data).toMatchObject({
        ...node.data,
        textStyle: { fontFamily: "display", fontSize: 48, bold: true },
      });
    },
  );
  it.each([false, true])(
    "keeps note and markdown titles independently editable (presentation %s)",
    async (presentation) => {
      for (const kind of ["note", "markdown"] as const) {
        const node = {
          ...fixture(),
          data: { kind, title: "Заголовок", text: "Содержимое" },
        };
        await render(node, { presentation });
        expect(
          container.querySelector("textarea, [contenteditable=true]"),
        ).toBeNull();
        const title = [...container.querySelectorAll("label")]
          .find((label) => label.textContent?.trim() === "Название")
          ?.querySelector("input");
        expect(title?.value).toBe("Заголовок");
        await edit(title!, "Новое название");
        expect(current.data).toEqual({ ...node.data, title: "Новое название" });
      }
    },
  );
  it.each([true, false])(
    "keeps original SQL available for an independent result (presentation %s)",
    async (presentation) => {
      const node = fixture();
      node.data.source = result.source;
      await render(node, { presentation });
      expect(
        container.querySelector('[title="Открыть SQL в редакторе"]'),
      ).not.toBeNull();
      expect(
        container.querySelector('[aria-label="Обновить снимок"]'),
      ).toBeNull();
    },
  );
  function button(text: string): HTMLButtonElement {
    const found = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === text,
    );
    expect(found, `button ${text}`).toBeDefined();
    return found!;
  }
  function checkbox(text: string): HTMLInputElement {
    const label = [...container.querySelectorAll("label")].find(
      (item) => item.textContent?.trim() === text,
    );
    const found =
      container.querySelector<HTMLInputElement>(
        `input[type="checkbox"][aria-label="${text}"]`,
      ) ?? label?.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(found, `checkbox ${text}`).toBeDefined();
    return found!;
  }
  it("enlarges a default result once when its first chart is created", async () => {
    const node = createResultNode(result);
    expect(node).toMatchObject({ width: 540, height: 350 });
    await render(node);
    await click(button("График"));
    expect(current).toMatchObject({
      width: 702,
      height: 455,
      position: node.position,
    });
    await click(button("Таблица"));
    await click(button("График"));
    expect(current).toMatchObject({
      width: 702,
      height: 455,
      position: node.position,
    });
  });
  it.each([
    { width: 400, height: 350 },
    { width: 540, height: 600 },
  ])("keeps the manually sized result frame %j", async (size) => {
    await render({ ...createResultNode(result), ...size });
    await click(button("График"));
    expect(current).toMatchObject(size);
  });
  it.each([
    [
      { x: 530, y: 275 },
      { x: 449, y: 222.5 },
    ],
    [
      { x: 1060, y: 550 },
      { x: 898, y: 445 },
    ],
  ])(
    "fits the enlarged chart on its slide at %j",
    async (position, expected) => {
      await render(
        { ...createResultNode(result, position), slideId: "slide" },
        { presentation: true },
      );
      await click(button("График"));
      expect(current).toMatchObject({
        width: 702,
        height: 455,
        position: expected,
      });
    },
  );
  it.each([
    [5000, "bar"],
    [5001, "histogram"],
  ] as const)(
    "opens the first chart from a raw table of %i rows using %s",
    async (rowCount, kind) => {
      const raw = { ...result, rowCount };
      const node = createResultNode(raw);
      await render(node, { result: raw });
      await click(button("График"));
      expect(current.data.view).toBe("chart");
      expect(current.data.chart).toMatchObject(
        kind === "histogram"
          ? { kind, x: "revenue", y: [] }
          : { kind, x: "month", y: ["revenue"] },
      );
      expect(current.data.resultSetId).toBe(raw.id);
      expect(uncaught).toEqual([]);
    },
  );
  it("chooses a usable first chart after formatting a large table", async () => {
    const snapshot = { ...result, rowCount: 6000, id: crypto.randomUUID() };
    const node = createResultNode(snapshot);
    node.data.visualTable = createResultVisualTable(snapshot);
    node.data.table = { ...createTableSpec(snapshot.columns), wrap: true };
    await render(node, { result: snapshot });
    await click(button("График"));
    expect(current.data.chart).toMatchObject({
      kind: "histogram",
      x: "revenue",
    });
    expect(current.data.table?.wrap).toBe(true);
  });

  it("keeps a saved chart type and its bindings when reopening a large snapshot", async () => {
    const raw = { ...result, rowCount: 7000 };
    const node = createResultNode(raw);
    node.data.chart = {
      kind: "area",
      x: "month",
      y: ["revenue"],
      legend: true,
    };
    await render(node, { result: raw });
    await click(button("График"));
    expect(current.data.chart).toEqual(node.data.chart);
  });

  it("keeps a previously configured chart at its saved size", async () => {
    await render({ ...fixture("table"), width: 540, height: 350 });
    await click(button("График"));
    expect(current).toMatchObject({ width: 540, height: 350 });
  });
  async function click(element: HTMLElement) {
    await act(async () => element.click());
  }
  function axis(name: "Ось X" | "Ось Y" | "Шкала X" | "Шкала Y") {
    const summary = container.querySelector<HTMLElement>(
      `summary[aria-label="${name}"]`,
    );
    expect(summary, name).not.toBeNull();
    return summary!.closest("details")!;
  }
  async function openAxis(name: "Ось X" | "Ось Y") {
    const section = axis(name);
    if (!section.open) await click(section.querySelector("summary")!);
  }
  async function press(element: HTMLElement, key: string) {
    await act(async () => {
      element.focus();
      element.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
      );
    });
  }
  function select(label: string) {
    const found = container.querySelector<HTMLButtonElement>(
      `button[role="combobox"][aria-label="${label}"]`,
    );
    expect(found, `select ${label}`).not.toBeNull();
    return found!;
  }
  async function choose(label: string, text: string) {
    await chooseSelectOption(select(label), text);
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  }
  it("uses the shared menus to set and clear chart aggregation and filtering independently", async () => {
    const node = fixture("chart");
    node.data.chart!.analysis = {};
    node.data.visibleColumns = ["month", "revenue"];
    await render(node);
    const filter = container.querySelector<HTMLElement>(
      'summary[aria-label="Отбор и группировка"]',
    )!;
    const data = filter.closest<HTMLElement>(".chart-section")!;
    expect(data.hidden).toBe(false);
    await click(button("Оформление"));
    expect(data.hidden).toBe(true);
    await click(button("Данные"));
    await click(filter);
    await openAxis("Ось Y");
    const aggregation = "Агрегация · Выручка";
    expect(select(aggregation).textContent).toBe("Без агрегации");
    await choose(aggregation, "Медиана");
    await choose("Фильтр графика", "Месяц");
    expect(current.data.chart?.analysis).toMatchObject({
      metricAggregates: { revenue: "median" },
      filter: { column: "month", value: "" },
    });
    await choose(aggregation, "Без агрегации");
    expect(current.data.chart?.analysis?.metricAggregates).toBeUndefined();
    expect(current.data.chart?.analysis?.aggregate).toBeUndefined();
    expect(select(aggregation).textContent).toBe("Без агрегации");
    expect(select("Фильтр графика").textContent).toBe("Месяц");
    await choose("Фильтр графика", "Все строки таблицы");
    expect(current.data.chart?.analysis?.filter).toBeUndefined();
  });
  it.each([false, true])("keeps frame controls off the side inspector (presentation=%s)", async presentation => {
    const node = createToolNode({ kind: "frame" }, { x: 400, y: 200 }, { id: "frame" });
    await render(node, { presentation });
    expect(container.querySelector(".board-inspector")).toBeNull();
    await render(node, { presentation, editable: false });
    expect(container.querySelector(".board-inspector")).toBeNull();
    expect(changes).toHaveLength(0);
    expect(uncaught).toHaveLength(0);
  });
  it("keeps image controls off the side inspector, including in read-only mode", async () => {
    const image = {
      id: "a".repeat(64),
      name: "forest.png",
      mimeType: "image/png" as const,
      size: 100,
    };
    const node: BoardNode = {
      ...fixture(),
      data: { kind: "image", title: "Лес", image },
    };
    await render(node);
    expect(container.querySelector(".board-inspector")).toBeNull();
    await render(node, { editable: false });
    expect(container.querySelector(".board-inspector")).toBeNull();
  });
  const reshapeResult: ResultSet = {
    ...result,
    columns: [
      result.columns[0],
      { id: "category", name: "Категория", type: "String" },
      result.columns[1],
      { id: "cost", name: "Расход", type: "Float64" },
    ],
  };
  it("uses the table's native filters and pivot for a linked chart without copying the SQL source", async () => {
    const owner = createResultNode(reshapeResult);
    const link = fixture();
    link.data = { kind: "table", view: "chart", title: "Срез", linkedTableId: owner.id,
      chart: { ...link.data.chart!, analysis: {} } };
    await render(resolveChart(link, owner), { result: reshapeResult, supportsGrid: true });
    expect(container.textContent).not.toContain("Отбор и группировка");
    await click(button("Таблица"));
    await click(button("Данные"));
    await click(tableAction("Добавить фильтр"));
    await choose("Условие фильтра 1", "Не NULL");
    await choose("Форма таблицы", "В широкую · pivot");
    await click(button("Вид"));
    await edit(input("Отступ, пикс."), "6");
    const stored = compactChart(current);
    expect(stored.data).toMatchObject({
      linkedTableId: owner.id, kind: "table", view: "table", tablePadding: 6,
      linkedView: { table: { filters: [{ column: "month", op: "notNull" }], reshape: { kind: "pivot" } } },
    });
    expect(stored.data).not.toHaveProperty("resultSetId");
    expect(stored.data).not.toHaveProperty("visualTable");
    expect(stored.data).not.toHaveProperty("table");
    await click(button("График"));
    const resolved = resolveChart(compactChart(current), owner);
    expect(resolved.data.view).toBe("chart");
    expect(resolved.data.table).toEqual(stored.data.linkedView?.table);
    expect(owner.data.table).toBeUndefined();
    expect(owner.data.tablePadding).toBeUndefined();
    expect(container.textContent).not.toContain("Отбор и группировка");
    await click(button("Таблица"));
    await click(button("Вид"));
    expect(input("Отступ, пикс.").value).toBe("6");
  });
  function withColumnOptions(options: TableColumnOptions): BoardNode {
    const node = fixture("table");
    node.data.table = {
      ...table,
      columns: { ...table.columns, month: options },
    };
    return node;
  }
  function mappingRules(): HTMLElement[] {
    const disclosure = [...container.querySelectorAll("details")].find((item) =>
      item
        .querySelector("summary")
        ?.textContent?.startsWith("Подстановка значений"),
    );
    expect(disclosure).toBeDefined();
    return [
      ...disclosure!.querySelectorAll<HTMLElement>(".table-setting-rule"),
    ];
  }
  function input(
    label: string,
    scope: ParentNode = container,
  ): HTMLInputElement {
    const found = scope.querySelector<HTMLInputElement>(
      `input[aria-label="${label}"]`,
    );
    expect(found, `input ${label}`).not.toBeNull();
    return found!;
  }
  async function edit(field: HTMLInputElement, value: string) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      field.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
  }
  const currentColumn = () => current.data.table!.columns!.month;
  function tableAction(label: string) {
    return container.querySelector<HTMLButtonElement>(
      `button[aria-label="${label}"]`,
    )!;
  }
  it("edits precision and toggles visibility only for the selected table column", async () => {
    const node = withColumnOptions({ label: "Период", format: "date" });
    delete node.data.visibleColumns;
    await render(node);
    await choose("Столбец", "Выручка");
    const summary = container.querySelector<HTMLElement>(
      'summary[aria-label="Формат значения"]',
    )!;
    const section = summary.closest("details")!;
    expect(section.open).toBe(false);
    await click(summary);
    expect(section.open).toBe(true);
    const precision = input("Знаков после запятой", section);
    const revenue = () => current.data.table!.columns!.revenue;
    await edit(precision, "0");
    expect(revenue().decimals).toBe(0);
    expect(summary.textContent).toContain("₽34,123");
    await edit(precision, "13");
    expect(revenue().decimals).toBe(0);
    await edit(precision, "");
    expect(revenue().decimals).toBeUndefined();
    expect(precision.value).toBe("");
    expect(precision.placeholder).toBe("Авто");
    expect(summary.textContent).toContain("₽34,123.45");
    await click(button("Вид"));
    await click(button("Столбцы"));
    expect(select("Столбец").textContent).toBe("Выручка");

    await click(tableAction("Скрыть столбец"));
    expect(revenue().hidden).toBe(true);
    await click(tableAction("Показать столбец"));
    expect(revenue().hidden).toBeFalsy();
    expect(revenue()).toMatchObject({ format: "currency", currency: "RUB" });
    expect(currentColumn()).toEqual({ label: "Период", format: "date" });
    expect(uncaught).toEqual([]);
  });
  it("keeps the active column through reordering and edits its alignment independently", async () => {
    const node = fixture("table");
    delete node.data.visibleColumns;
    await render(node);
    await click(tableAction("Переместить столбец вправо"));
    expect(current.data.table?.order).toEqual(["revenue", "month"]);
    expect(select("Столбец").textContent).toBe("Месяц");
    expect(tableAction("Переместить столбец вправо").disabled).toBe(true);
    await click(tableAction("По центру"));
    expect(currentColumn().align).toBe("center");
    await edit(input("Ширина · px"), "180");
    expect(currentColumn().width).toBe(180);
    await click(button("Сбросить настройки столбца"));
    expect(currentColumn()).toBeUndefined();
    expect(current.data.table!.columns!.revenue).toEqual(table.columns!.revenue);
    expect(current.data.table?.order).toEqual(["revenue", "month"]);
  });
  it("keeps sorting and filters while pinning columns", async () => {
    await render(fixture("table"));
    await click(button("Данные"));
    await click(tableAction("По возрастанию"));
    await click(tableAction("Добавить фильтр"));
    await choose("Условие фильтра 1", "Не NULL");
    expect(
      container.querySelector('[aria-label="Значение фильтра 1"]'),
    ).toBeNull();
    await click(button("Вид"));
    await click(button("1"));
    expect(current.data.table).toMatchObject({
      sort: { column: "revenue", direction: "asc" },
      filters: [{ column: "month", op: "notNull" }],
      frozenColumns: 1,
    });
  });
  it("edits header and row typography independently while retaining table settings", async () => {
    const node = withColumnOptions({ align: "right" });
    const appearance = { headerBackground: "#112233", striped: true, verticalLines: false };
    node.data.table!.appearance = appearance;
    await render(node);
    await click(button("Вид"));
    const section = (name: string) =>
      container.querySelector<HTMLElement>(`summary[aria-label="${name}"]`)!.closest("details")!;
    const headings = section("Заголовки");
    const rows = section("Строки");
    expect(headings.open).toBe(false);
    expect(rows.open).toBe(false);
    await click(headings.querySelector("summary")!);
    await choose("Шрифт заголовков", "Roboto Condensed");
    await edit(input("Размер текста заголовков"), "22");
    await click(headings.querySelector('button[aria-label="По центру"]')!);
    expect(rows.open).toBe(false);
    await click(rows.querySelector("summary")!);
    await choose("Шрифт строк", "PT Sans");
    await edit(input("Размер текста строк"), "16");
    await click(rows.querySelector('button[aria-label="По левому краю"]')!);
    expect(current.data.table?.appearance).toEqual({
      ...appearance,
      headerFontFamily: "display",
      headerFontSize: 22,
      headerAlign: "center",
      rowFontFamily: "humanist",
      rowFontSize: 16,
      rowAlign: "left",
    });
    await click(rows.querySelector('button[aria-label="Авто"]')!);
    expect(current.data.table?.appearance?.rowAlign).toBeUndefined();
    expect(current.data.table?.appearance?.headerAlign).toBe("center");
    await click(button("Сбросить оформление"));
    expect(current.data.table?.appearance).toBeUndefined();
    expect(currentColumn().align).toBe("right");
    expect(current.data.table?.wrap).toBe(true);
  });
  it.each([false, true])(
    "keeps space for rows when editing an optional caption (manually sized %s)",
    async (fixed) => {
      const node = createToolNode(
        { kind: "table" },
        { x: 0, y: 0 },
        { id: "sheet" },
      );
      if (fixed) node.data.tableFillHeight = true;
      await render(node, { missingMetadata: true });
      await edit(input("Заголовок"), "Выручка");
      expect(current.height).toBe(fixed ? node.height : node.height + 38);
      await edit(input("Подзаголовок"), "В рублях");
      expect(current.height).toBe(fixed ? node.height : node.height + 60);
      await edit(input("Заголовок"), "");
      expect(current.height).toBe(fixed ? node.height : node.height + 34);
      await edit(input("Подзаголовок"), "");
      expect(current.height).toBe(node.height);
      await click(button("Вид"));
      await edit(input("Отступ, пикс."), "8");
      expect(current.height).toBe(fixed ? node.height : node.height + 16);
    },
  );
  it.each([
    "chart",
    "custom",
    "table",
    "legacy table",
    "manual table",
  ] as const)(
    "edits both headings and sizes on %s cards without changing their data",
    async (view) => {
      const node = fixture();
      if (view === "manual table") {
        node.data = {
          kind: "table",
          title: "Прибыль",
          visualTable: createEmptyVisualTable(),
        };
      } else if (view === "legacy table") {
        delete node.data.view;
      } else {
        node.data.view = view;
      }
      if (view === "custom") {
        node.data.customChart = {
          version: 1,
          description: "Демо",
          html: "",
          css: "",
          javascript: "",
        };
      }
      await render(node, { missingMetadata: true });
      expect(input("Заголовок").value).toBe(node.data.title);
      expect(input("Заголовок").placeholder).toBe("Заголовок");
      expect(input("Подзаголовок").value).toBe("");
      expect(input("Подзаголовок").placeholder).toBe("Подзаголовок");
      expect(input("Размер заголовка, пикс.").value).toBe("18");
      expect(input("Размер подзаголовка, пикс.").value).toBe("13");
      await edit(input("Заголовок"), "Годовая выручка");
      await edit(input("Подзаголовок"), "По месяцам");
      await edit(input("Размер заголовка, пикс."), "32");
      await edit(input("Размер подзаголовка, пикс."), "16");
      expect(current.data).toEqual({
        ...node.data,
        title: "Годовая выручка",
        subtitle: "По месяцам",
        titleFontSize: 32,
        subtitleFontSize: 16,
      });
      await edit(input("Размер заголовка, пикс."), "999");
      expect(input("Размер заголовка, пикс.").value).toBe("32");
      await edit(input("Заголовок"), "");
      expect(current.data.title).toBe("");
      expect(current.data.subtitle).toBe("По месяцам");
      expect(current.data.titleFontSize).toBe(32);
      await edit(input("Подзаголовок"), "");
      expect(current.data.subtitle).toBe("");
      expect(current.data.subtitleFontSize).toBe(16);
      await edit(input("Размер заголовка, пикс."), "4");
      await edit(input("Размер подзаголовка, пикс."), "1");
      expect(current.data.titleFontSize).toBe(4);
      expect(current.data.subtitleFontSize).toBe(1);
    },
  );
  it("distinguishes an inherited Markdown background from transparent without resetting the font", async () => {
    const textStyle = { background: "#ffffff", textColor: "#142536", fontSize: 17 };
    await render({ ...fixture(), data: { kind: "markdown", title: "", textStyle } });
    const press = (label: string) =>
      click(document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!);
    await press("Цвет · Фон");
    const auto = document.querySelector<HTMLButtonElement>('[aria-label="Базовые цвета"] button')!;
    expect(auto.title).toBe("Авто · #202225");
    await press("Без заливки");
    expect(current.data.textStyle).toEqual({ ...textStyle, background: "transparent" });
    await click(auto);
    expect(current.data.textStyle).toEqual({ textColor: "#142536", fontSize: 17 });
    await press("Закрыть выбор цвета");
    await press("Цвет · Цвет текста");
    await press("Авто");
    expect(current.data.textStyle).toEqual({ fontSize: 17 });
  });
  it("edits and restores independent heading colors without changing the table layout", async () => {
    const node = fixture("table");
    await render(node);
    const color = (label: string) => container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
    await click(color("Цвет заголовка"));
    await click(document.querySelector<HTMLButtonElement>(".miracle-color-swatch")!);
    await click(document.querySelector<HTMLButtonElement>('[aria-label="Закрыть выбор цвета"]')!);
    expect(current.data.titleColor).toMatch(/^#[a-f0-9]{6}$/i);
    await click(color("Цвет подзаголовка"));
    await click(document.querySelectorAll<HTMLButtonElement>(".miracle-color-swatch")[1]);
    expect(current.data.subtitleColor).toMatch(/^#[a-f0-9]{6}$/i);
    expect(current.data.subtitleColor).not.toEqual(current.data.titleColor);
    const reset = document.querySelector<HTMLButtonElement>('[aria-label="Базовые цвета"] button')!;
    expect(reset.getAttribute("aria-label")).toBe("Авто");
    expect(reset.title).toContain("#A9ADB1");
    await click(reset);
    expect(current.data.subtitleColor).toBeUndefined();
    expect(current.data.titleColor).toBeDefined();
    expect(current.data.table).toEqual(node.data.table);
  });
  it("previews table heading colors immediately and resets just the chosen field", async () => {
    const node = fixture("table");
    node.data.table = { ...table, appearance: { rowColor: "#123456" } };
    await render(node);
    await click(button("Вид"));
    await click(container.querySelector<HTMLElement>('summary[aria-label="Заголовки"]')!);
    const background = tableAction("Фон заголовков");
    expect(background.getAttribute("aria-description")).toBe("Авто");
    expect(background.querySelector(".miracle-color-chip")).not.toBeNull();
    await click(background);
    const picker = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const auto = picker.querySelector<HTMLButtonElement>('[aria-label="Базовые цвета"] button')!;
    expect(auto.getAttribute("aria-label")).toBe("Авто");
    expect(auto.title).toContain("#202225");
    expect(auto.getAttribute("aria-pressed")).toBe("true");
    expect(picker.textContent).not.toMatch(/Отмена|Применить/);
    // Reset stays on the inherited background even after a manual choice.
    for (const hex of ["#FFFFFF", "#EF4444"]) {
      await click(picker.querySelector<HTMLButtonElement>(`[aria-label="Базовый цвет ${hex}"]`)!);
      expect(current.data.table?.appearance).toEqual({ rowColor: "#123456", headerBackground: hex.toLowerCase() });
      expect(auto.getAttribute("aria-pressed")).toBe("false");
      expect(auto.title).toContain("#202225");
      expect(picker.isConnected).toBe(true);
    }
    await click(auto);
    expect(current.data.table?.appearance).toEqual({ rowColor: "#123456" });
    expect(auto.getAttribute("aria-pressed")).toBe("true");
  });
  it("edits board table padding only under View and keeps independent sides across tabs", async () => {
    const node = fixture("table");
    await render(node);
    expect(container.textContent).not.toContain("Отступ таблицы");
    await click(button("Данные"));
    expect(container.textContent).not.toContain("Отступ таблицы");
    await click(button("Вид"));
    expect(container.querySelector(".table-settings")?.textContent).toContain("Отступ таблицы");
    await edit(input("Отступ, пикс."), "3");
    expect(current.data.tablePadding).toBe(3);
    await click(tableAction("Отступы по сторонам"));
    await edit(input("Отступ справа, пикс."), "11");
    expect(current.data.tablePadding).toEqual({ left: 3, right: 11, top: 3, bottom: 3 });
    await click(button("Столбцы"));
    expect(container.textContent).not.toContain("Отступ таблицы");
    await click(button("Вид"));
    expect(input("Отступ справа, пикс.").value).toBe("11");
    expect(input("Отступ слева, пикс.").value).toBe("3");
    expect(current.data.table).toEqual(node.data.table);
  });
  it.each(["table", "chart"] as const)(
    "disables heading edits for a locked %s",
    async (view) => {
      await render(fixture(view), { editable: false });
      expect(input("Заголовок").readOnly).toBe(true);
      expect(input("Подзаголовок").readOnly).toBe(true);
      expect(input("Размер заголовка, пикс.").disabled).toBe(true);
      expect(input("Размер подзаголовка, пикс.").disabled).toBe(true);
      expect(tableAction("Цвет заголовка").disabled).toBe(true);
      expect(tableAction("Цвет подзаголовка").disabled).toBe(true);
      if (view === "table") {
        await click(button("Вид"));
        expect(input("Отступ, пикс.").disabled).toBe(true);
        expect(tableAction("Отступы по сторонам").disabled).toBe(true);
      }
      expect(changes).toEqual([]);
    },
  );
  it.each([
    { view: "table" as const, presentation: true },
    { view: "chart" as const, presentation: true },
  ])(
    "keeps board typography controls out of %j",
    async ({ view, presentation }) => {
      await render(fixture(view), { presentation });
      expect(
        container.querySelector('input[aria-label="Подзаголовок"]'),
      ).toBeNull();
      expect(container.querySelector('input[maxlength="500"]')).not.toBeNull();
    },
  );
  const formatted = (value: string | null) =>
    formatTableCell(value, result.columns[0], currentColumn());

  it("switches custom charts to tables and back without losing their source", async () => {
    const customChart = {
      version: 1 as const,
      description: "Каскад с итогом",
      html: "<svg></svg>",
      css: "",
      javascript: "api.root.textContent = 'test';",
    };
    const node = fixture();
    node.data.view = "custom";
    node.data.customChart = customChart;
    await render(node);
    const custom = () => container.querySelector<HTMLButtonElement>(
      'button[aria-label="Кастомный график"]',
    )!;
    expect(custom().getAttribute("aria-pressed")).toBe("true");
    expect(button("Таблица").getAttribute("aria-pressed")).toBe("false");
    expect(container.textContent).toContain("Каскад с итогом");
    expect(
      container.querySelector('[aria-label="Раздел настроек таблицы"]'),
    ).toBeNull();
    expect(container.querySelector('[aria-label="Ось X"]')).toBeNull();
    await click(button("Таблица"));
    expect(current.data.view).toBe("table");
    expect(current.data.customChart).toEqual(customChart);
    await click(custom());
    expect(current.data.view).toBe("custom");
    expect(current.data.customChart).toEqual(customChart);
    expect(uncaught).toEqual([]);
  });

  it("does not offer an empty custom chart for a regular result", async () => {
    await render(fixture());
    expect(container.querySelector('button[aria-label="Кастомный график"]')).toBeNull();
  });

  it("shows chart settings exclusively for a graph block", async () => {
    await render(fixture());
    expect(axis("Ось X").querySelector("summary")?.textContent).toContain(
      "Месяц",
    );
    expect(axis("Ось Y").querySelector("summary")?.textContent).toContain(
      "Выручка",
    );
    expect(
      container.querySelector('[aria-label="Раздел настроек таблицы"]'),
    ).toBeNull();
    expect(uncaught).toEqual([]);
  });

  it.each(["table", "chart"] as const)(
    "does not edit a %s block when its current view is clicked again",
    async (view) => {
      const node = fixture(view);
      // Legacy table blocks omit view; charts may use inferred settings.
      if (view === "table") delete node.data.view;
      await render(node);
      await click(button(view === "table" ? "Таблица" : "График"));
      expect(changes).toEqual([]);
      expect(current).toEqual(node);
    },
  );

  it("switches data, axes and appearance without changing data or losing open sections", async () => {
    const node = fixture();
    node.data.source = result.source;
    await render(node);
    const source = container.querySelector<HTMLDetailsElement>(
      ".board-source-details",
    );
    const appearance = container
      .querySelector<HTMLElement>(".board-chart-appearance")
      ?.closest<HTMLElement>(".chart-section");
    expect(source).not.toBeNull();
    expect(source?.open).toBe(false);
    expect(appearance).not.toBeNull();
    expect(appearance?.hidden).toBe(true);
    expect(source?.querySelector("button")?.textContent?.trim()).toBe(
      "Открыть SQL",
    );
    expect(axis("Ось X").open).toBe(true);
    expect(axis("Ось Y").open).toBe(false);
    expect(axis("Ось Y").querySelector('[aria-label="Числа"]')).toBeNull();
    await click(axis("Ось X").querySelector("summary")!);
    expect(axis("Ось X").open).toBe(false);
    expect(axis("Ось Y").open).toBe(false);
    await openAxis("Ось Y");
    expect(axis("Ось Y").open).toBe(true);
    await click(source!.querySelector("summary")!);
    await click(button("Оси"));
    expect(axis("Шкала X").open).toBe(true);
    expect(axis("Шкала Y").open).toBe(false);
    expect(
      axis("Шкала Y").querySelector('[aria-label="Числа"]'),
    ).not.toBeNull();
    expect(
      axis("Шкала Y").closest(".chart-section")?.hasAttribute("hidden"),
    ).toBe(false);
    await click(button("Оформление"));
    expect(source?.open).toBe(true);
    expect(appearance?.hidden).toBe(false);
    await click(button("Данные"));
    expect(axis("Ось X").open).toBe(false);
    expect(axis("Ось Y").open).toBe(true);
    expect(changes).toEqual([]);
  });

  it("previews a KPI draft without changing the saved chart until Apply", async () => {
    const node = fixture();
    node.data.chart = { ...node.data.chart!, kind: "sparkline" };
    await render(node);
    const expand = container.querySelector<HTMLButtonElement>(".chart-expand")!;
    const dialogButton = (text: string) =>
      [
        ...document.querySelectorAll<HTMLButtonElement>(
          '[role="dialog"] button',
        ),
      ].find((el) => el.textContent === text)!;
    for (const action of ["Отмена", "Применить"]) {
      await click(expand);
      const label = [
        ...document.querySelectorAll('[role="dialog"] label'),
      ].find((el) => el.textContent === "Карточка KPI")!;
      await click(label.querySelector("input")!);
      expect(changes).toHaveLength(0);
      await click(dialogButton(action));
      expect(document.querySelector('[role="dialog"]')).toBeNull();
    }
    expect(changes).toHaveLength(1);
    expect(current.data.chart?.kpi).toEqual({ enabled: true });
    expect(uncaught).toEqual([]);
  });

  it("focuses its first field and returns focus to the opening control on close", async () => {
    const trigger = document.createElement("button");
    document.body.append(trigger);
    trigger.focus();
    await render(fixture());
    expect(document.activeElement).toBe(
      container.querySelector('input[maxlength="500"]'),
    );
    await act(async () => root.render(null));
    expect(document.activeElement).toBe(trigger);
    trigger.remove();
  });

  it("does not steal focus back when the user has moved outside the inspector", async () => {
    const trigger = document.createElement("button");
    const elsewhere = document.createElement("button");
    document.body.append(trigger, elsewhere);
    trigger.focus();
    await render(fixture());
    elsewhere.focus();
    await act(async () => root.render(null));
    expect(document.activeElement).toBe(elsewhere);
    trigger.remove();
    elsewhere.remove();
  });

  it.each(["table", undefined] as const)(
    "shows the full table settings for view %s",
    async (view) => {
      const node = fixture("table");
      node.data.view = view;
      await render(node);
      expect(
        container.querySelector('[aria-label="Раздел настроек таблицы"]'),
      ).not.toBeNull();
      expect(container.querySelector('[aria-label="Ось X"]')).toBeNull();
      await click(button("Вид"));
      expect(checkbox("Переносить текст").checked).toBe(true);
      await click(checkbox("Переносить текст"));
      expect(current.data.table).toEqual({ ...table, wrap: false });
      expect(current.data.chart).toEqual(node.data.chart);
      expect(current.data.visibleColumns).toEqual(["month"]);
    },
  );

  it("waits for the native source check before accepting layout edits in a fresh SQL table", async () => {
    const snapshot = { ...result, id: crypto.randomUUID() };
    await render(createResultNode(snapshot), {
      result: snapshot,
      supportsGrid: "checking",
    });
    await click(button("Вид"));
    expect(checkbox("Переносить текст").disabled).toBe(true);
    await click(checkbox("Переносить текст"));
    expect(changes).toHaveLength(0);
  });

  it.each([true, false])(
    "uses the evaluated snapshot's real editing capability for its first layout edit (%s)",
    async (supportsGrid) => {
      const snapshot = { ...result, id: crypto.randomUUID() };
      const node = createResultNode(snapshot);
      await render(node, { result: snapshot, supportsGrid });
      expect(changes).toHaveLength(0);
      await click(button("Вид"));
      await click(checkbox("Переносить текст"));
      expect(current.data.table?.wrap).toBe(true);
      expect(current.data.visualTable?.sourceResultSetId).toBe(
        supportsGrid ? snapshot.id : undefined,
      );
      expect(uncaught).toEqual([]);
    },
  );

  it.each([true, false])(
    "keeps the same table settings after a grid edit, including boards with legacy enabled flag %s",
    async (enabled) => {
      const snapshot = { ...result, id: crypto.randomUUID() };
      const node = createResultNode(snapshot);
      node.data.visualTable = createResultVisualTable(snapshot);
      node.data.visualTableEnabled = enabled;
      await render(node, { result: snapshot });
      expect(
        container.querySelector('[aria-label="Раздел настроек таблицы"]'),
      ).not.toBeNull();
      await click(button("Вид"));
      await click(checkbox("Переносить текст"));
      expect(current.data.table?.wrap).toBe(true);
      expect(current.data.visualTable?.columns).toEqual(
        node.data.visualTable.columns,
      );
      expect(button("Таблица").getAttribute("aria-pressed")).toBe("true");
      expect(button("График").disabled).toBe(false);
    },
  );

  it("keeps a manual sheet editable across table settings and a chart round trip", async () => {
    const sheet = createEmptyVisualTable();
    const node: BoardNode = {
      ...fixture("table"),
      data: { title: "", kind: "table", visualTable: sheet },
    };
    await render(node, { missingMetadata: true });
    await choose("Итог столбца", "Минимум");
    expect(current.data.visualTable?.columns[0].summary).toBe("min");
    await click(button("Вид"));
    expect(checkbox("Переносить текст").checked).toBe(true);
    await click(checkbox("Переносить текст"));
    expect(checkbox("Переносить текст").checked).toBe(false);
    await click(button("График"));
    expect(current.data.view).toBe("chart");
    expect(current.data.visualTable?.rows).toEqual(sheet.rows);
    await click(button("Таблица"));
    await click(button("Вид"));
    expect(current.data.title).toBe("");
    expect(checkbox("Переносить текст").checked).toBe(false);
    await click(checkbox("Переносить текст"));
    expect(checkbox("Переносить текст").checked).toBe(true);
    expect(current.data.visualTable?.columns).toEqual([
      { ...sheet.columns[0], summary: "min" },
      ...sheet.columns.slice(1),
    ]);
    expect(uncaught).toEqual([]);
  });

  it("keeps active snapshot settings when an old board also contains a disabled formula sheet", async () => {
    const node = fixture("table");
    const snapshot = { ...result, id: crypto.randomUUID() };
    node.data.visualTable = createResultVisualTable(snapshot);
    node.data.visualTableEnabled = false;
    await render(node, { result: snapshot });
    expect(
      container.querySelector('[aria-label="Раздел настроек таблицы"]'),
    ).not.toBeNull();
    expect(container.querySelector(".board-inspector-hint")).toBeNull();
  });

  it("edits the graph while preserving the independent table configuration", async () => {
    const node = fixture();
    await render(node);
    await openAxis("Ось X");
    await choose("Ось X", "Выручка");
    expect(current.data.chart?.x).toBe("revenue");
    expect(axis("Ось X").querySelector("summary")?.textContent).toContain(
      "Выручка",
    );
    await openAxis("Ось Y");
    const metricButton = (label: string) =>
      axis("Ось Y").querySelector<HTMLButtonElement>(
        `button[aria-label="${label}"]`,
      );
    await click(metricButton("Удалить метрику · Выручка")!);
    expect(current.data.chart).toEqual({
      ...node.data.chart,
      x: "revenue",
      y: [],
    });
    expect(current.data.table).toBe(table);
    expect(metricButton("Удалить метрику · Выручка")).toBeNull();
    await click(metricButton("Добавить метрику")!);
    expect(metricButton("Добавить · Выручка")).toBeNull();
    await press(metricButton("Добавить · Месяц")!, "Escape");
    expect(metricButton("Добавить · Месяц")).toBeNull();
    expect(current.data.chart?.y).toEqual([]);
    await choose("Ось X", "Месяц");
    await click(metricButton("Добавить метрику")!);
    await click(metricButton("Добавить · Выручка")!);
    expect(metricButton("Добавить метрику")?.getAttribute("aria-expanded")).toBe("false");
    expect(metricButton("Добавить · Выручка")).toBeNull();
    expect(metricButton("Удалить метрику · Выручка")).not.toBeNull();
    expect(select("Агрегация · Выручка").textContent).toBe("Сумма");
    await choose("Ось X", "Выручка");
    await choose("Разбивка", "Месяц");
    await click(button("Оформление"));
    await click(checkbox("Легенда"));
    expect(current.data.chart).toEqual({
      ...node.data.chart,
      x: "revenue",
      series: "month",
      analysis: { metricAggregates: { revenue: "sum" } },
      legend: false,
    });
    expect(current.data.table).toBe(table);
    expect(current.data.visibleColumns).toEqual(["month"]);
    await click(button("Таблица"));
    await click(button("График"));
    expect(select("Ось X").textContent).toBe("Выручка");
    expect(uncaught).toEqual([]);
  });

  it("uses the day as the pivot key and prefixes headings with the metric", async () => {
    const node = fixture("table");
    const source = {
      ...result,
      columns: [
        { id: "day", name: "date", type: "String" },
        { id: "platform", name: "platform", type: "String" },
        { id: "dau", name: "dau", type: "UInt32" },
      ],
    };
    node.data.table = createTableSpec(source.columns);
    await render(node, { result: source });
    await click(button("Данные"));
    await choose("Форма таблицы", "В широкую · pivot");
    const data = () => buildTable(source.columns, [
      ["10-11", "iOS", 30],
      ["10-11", "android", 40],
    ], current.data.table!);
    const view = data();
    expect(view.columns.map(c => c.name)).toEqual(["date", "dau iOS", "dau android"]);
    expect(view.rows).toEqual([["10-11", 30, 40]]);
    expect(container.querySelector(".reshape-example")?.textContent).toContain("dau A");
    await click(checkbox("Имя показателя в заголовках"));
    expect(data().columns.map(c => c.name)).toEqual(["date", "iOS", "android"]);
    expect(data().columns.map(c => c.id)).toEqual(view.columns.map(c => c.id));
    await choose("Заголовки столбцов", "date");
    expect(current.data.table?.reshape).toMatchObject({ rows: ["platform"], column: "day" });
    await choose("Значения", "date");
    expect(current.data.table?.reshape).toMatchObject({ rows: ["platform"], column: "dau", value: "day" });
  });

  it("keeps pivot sort priorities when changing only its aggregate", async () => {
    const node = fixture("table");
    node.data.table = {
      ...createTableSpec(reshapeResult.columns),
      pivot: { row: "month", column: "category", value: "revenue", aggregate: "sum" },
      sort: {
        column: "pivot:string:West", direction: "desc",
        thenBy: [{ column: "month", direction: "asc" }],
      },
    };
    await render(node, { result: reshapeResult });
    await click(button("Данные"));
    await choose("Расчёт сводной", "Среднее");
    expect(current.data.table?.pivot?.aggregate).toBe("avg");
    expect(current.data.table?.sort).toEqual(node.data.table.sort);
    await choose("Столбцы сводной", "Расход");
    expect(current.data.table?.sort).toBeUndefined();
  });

  it("switches table forms without losing source formatting or filters", async () => {
    const node = fixture("table");
    node.data.table = {
      ...createTableSpec(reshapeResult.columns),
      columns: {
        revenue: { format: "currency", currency: "RUB" },
        "pivot:string:West": { label: "Устаревший итог" },
      },
      order: ["pivot:string:West", "revenue", "month"],
      filters: [{ column: "month", op: "notNull" }],
      pivot: {
        row: "month",
        column: "category",
        value: "revenue",
        aggregate: "sum",
      },
      sort: { column: "pivot:string:West", direction: "desc" },
    };
    await render(node, { result: reshapeResult });
    await click(button("Данные"));
    expect(select("Форма таблицы").textContent).toBe("Сводная с расчётом");
    await choose("Форма таблицы", "В длинную · melt");
    expect(current.data.table?.pivot).toBeUndefined();
    expect(current.data.table?.sort).toBeUndefined();
    expect(current.data.table?.reshape?.kind).toBe("melt");
    expect(current.data.table?.columns).toEqual({
      revenue: { format: "currency", currency: "RUB" },
    });
    expect(current.data.table?.order).toEqual(["revenue", "month"]);
    expect(current.data.table?.filters).toEqual([
      { column: "month", op: "notNull" },
    ]);
    await click(input("В строки: Расход"));
    await edit(input("Название столбца ключей"), "Показатель");
    await edit(input("Название столбца значений"), "Сумма");
    expect(container.querySelector(".reshape-example")?.textContent).toContain("ПоказательСумма");
    expect(current.data.table?.reshape).toEqual({
      kind: "melt",
      columns: ["revenue"],
      keyName: "Показатель",
      valueName: "Сумма",
    });
    expect(container.querySelector('[aria-label="Расчёт сводной"]')).toBeNull();
    await choose("Форма таблицы", "В широкую · pivot");
    expect(current.data.table?.reshape?.kind).toBe("pivot");
    expect(current.data.table?.pivot).toBeUndefined();
    expect(container.querySelector('[aria-label="Расчёт сводной"]')).toBeNull();
    await choose("Форма таблицы", "Сводная с расчётом");
    expect(current.data.table?.reshape).toBeUndefined();
    expect(current.data.table?.pivot?.aggregate).toBe("sum");
    expect(
      container.querySelector('[aria-label="Расчёт сводной"]'),
    ).not.toBeNull();
    await choose("Форма таблицы", "Обычная таблица");
    expect(current.data.table?.reshape).toBeUndefined();
    expect(current.data.table?.pivot).toBeUndefined();
    expect(current.data.table?.columns).toEqual({
      revenue: { format: "currency", currency: "RUB" },
    });
    expect(current.data.table?.filters).toEqual([
      { column: "month", op: "notNull" },
    ]);
    expect(current.data.chart).toEqual(node.data.chart);
    expect(uncaught).toEqual([]);
  });

  it("edits raw pivot row keys, headings and string values without introducing aggregation", async () => {
    const node = fixture("table");
    node.data.table = {
      ...createTableSpec(reshapeResult.columns),
      reshape: {
        kind: "pivot",
        rows: ["month"],
        column: "category",
        value: "revenue",
      },
      sort: { column: "month", direction: "desc" },
    };
    await render(node, { result: reshapeResult });
    await click(button("Данные"));
    expect(select("Форма таблицы").textContent).toBe("В широкую · pivot");
    expect(input("Ключ строки: Месяц").checked).toBe(true);
    await click(input("Ключ строки: Месяц"));
    expect(current.data.table?.reshape).toEqual({
      kind: "pivot",
      rows: [],
      column: "category",
      value: "revenue",
    });
    expect(current.data.table?.sort).toBeUndefined();
    await click(input("Ключ строки: Месяц"));
    await choose("Заголовки столбцов", "Расход");
    await choose("Значения", "Категория");
    expect(current.data.table?.reshape).toEqual({
      kind: "pivot",
      rows: ["month"],
      column: "cost",
      value: "category",
    });
    expect(current.data.table?.pivot).toBeUndefined();
    expect(container.querySelector('[aria-label="Расчёт сводной"]')).toBeNull();
    expect(uncaught).toEqual([]);
  });

  it("preserves generated column formatting and order when renaming melted fields", async () => {
    const node = fixture("table");
    node.data.table = {
      ...createTableSpec(reshapeResult.columns),
      reshape: { kind: "melt", columns: ["revenue"], keyName: "Показатель" },
      columns: {
        "reshape:melt:value": { format: "currency", currency: "USD" },
      },
      order: ["reshape:melt:value", "month", "reshape:melt:key"],
    };
    await render(node, { result: reshapeResult });
    await click(button("Данные"));
    await edit(input("Название столбца ключей"), "Метрика");
    expect(current.data.table?.reshape).toEqual({
      kind: "melt",
      columns: ["revenue"],
      keyName: "Метрика",
    });
    expect(current.data.table?.columns).toEqual({
      "reshape:melt:value": { format: "currency", currency: "USD" },
    });
    expect(current.data.table?.order).toEqual([
      "reshape:melt:value",
      "month",
      "reshape:melt:key",
    ]);
    await choose("Форма таблицы", "Обычная таблица");
    expect(current.data.table?.columns).toEqual({});
    expect(current.data.table?.order).toEqual(["month"]);
    expect(uncaught).toEqual([]);
  });

  it.each(["melt", "pivot"] as const)(
    "prevents a viewer changing the %s configuration",
    async (kind) => {
      const node = fixture("table");
      node.data.table = {
        ...createTableSpec(reshapeResult.columns),
        reshape:
          kind === "melt"
            ? {
                kind,
                columns: ["revenue"],
                keyName: "Показатель",
                valueName: "Сумма",
              }
            : { kind, rows: ["month"], column: "category", value: "revenue" },
      };
      await render(node, { result: reshapeResult, editable: false });
      await click(button("Данные"));
      expect(select("Форма таблицы").matches(":disabled")).toBe(true);
      await click(select("Форма таблицы"));
      expect(document.querySelector('[role="listbox"]')).toBeNull();
      if (kind === "melt") {
        expect(input("В строки: Выручка").matches(":disabled")).toBe(true);
        expect(input("Название столбца ключей").matches(":disabled")).toBe(
          true,
        );
        expect(input("Название столбца значений").matches(":disabled")).toBe(
          true,
        );
        await click(input("В строки: Выручка"));
      } else {
        expect(input("Ключ строки: Месяц").matches(":disabled")).toBe(true);
        expect(select("Заголовки столбцов").matches(":disabled")).toBe(true);
        expect(select("Значения").matches(":disabled")).toBe(true);
        await click(input("Ключ строки: Месяц"));
      }
      expect(changes).toEqual([]);
      expect(current).toEqual(node);
      expect(uncaught).toEqual([]);
    },
  );

  it("adds a NULL mapping that can be edited into literal NULL and an empty string", async () => {
    await render(withColumnOptions({}));
    await click(button(" Подстановка"));
    expect(currentColumn().mappings).toEqual([{ value: null, text: "" }]);
    const rule = mappingRules()[0];
    const source = input("Исходное значение", rule);
    expect(source.value).toBe("");
    expect(source.placeholder).toBe("NULL");
    expect(rule.querySelector('input[type="checkbox"]')).toBeNull();
    expect(container.querySelector('[aria-label="Вместо NULL"]')).toBeNull();
    await act(async () => source.focus());
    await act(async () => source.blur());
    expect(currentColumn().mappings![0].value).toBeNull();
    await edit(input("Отображать вместо значения", rule), "замена");
    expect(formatted(null)).toEqual({ text: "замена" });
    expect(formatted("")).toEqual({ text: "" });
    await edit(source, "NULL");
    expect(currentColumn().mappings![0].value).toBe("NULL");
    expect(formatted("NULL")).toEqual({ text: "замена" });
    expect(formatted(null)).toEqual({ text: "—" });
    await edit(source, "");
    expect(currentColumn().mappings![0].value).toBe("");
    expect(source.placeholder).not.toBe("NULL");
    expect(formatted("")).toEqual({ text: "замена" });
    expect(formatted(null)).toEqual({ text: "—" });
    await click(
      rule.querySelector<HTMLButtonElement>(
        '[aria-label="Использовать NULL"]',
      )!,
    );
    expect(currentColumn().mappings![0].value).toBeNull();
    expect(source.placeholder).toBe("NULL");
    expect(formatted(null)).toEqual({ text: "замена" });
    expect(formatted("")).toEqual({ text: "" });
    expect(uncaught).toEqual([]);
  });

  it.each(["Нет данных", ""])(
    "exposes legacy NULL replacement %j without rewriting it until the mapping changes",
    async (nullText) => {
      const node = withColumnOptions({ nullText, suffix: "!" });
      await render(node);
      expect(mappingRules()).toHaveLength(1);
      expect(input("Исходное значение", mappingRules()[0]).placeholder).toBe(
        "NULL",
      );
      expect(input("Отображать вместо значения", mappingRules()[0]).value).toBe(
        nullText,
      );
      expect(changes).toEqual([]);
      expect(formatted(null)).toEqual({ text: nullText });
      await edit(input("Перед значением"), "~");
      expect(currentColumn()).toEqual({ nullText, suffix: "!", prefix: "~" });
      await edit(
        input("Отображать вместо значения", mappingRules()[0]),
        "Пусто",
      );
      expect(currentColumn()).toEqual({
        nullText: undefined,
        suffix: "!",
        prefix: "~",
        mappings: [{ value: null, text: "Пусто" }],
      });
      expect(formatted(null)).toEqual({ text: "Пусто" });
      expect(current.data.table!.columns!.revenue).toEqual(
        table.columns!.revenue,
      );
      expect(uncaught).toEqual([]);
    },
  );

  it("deletes a virtual legacy mapping without leaving its NULL fallback active", async () => {
    await render(
      withColumnOptions({ nullText: "Старое значение", prefix: "~" }),
    );
    expect(mappingRules()).toHaveLength(1);
    await click(
      mappingRules()[0].querySelector<HTMLButtonElement>(
        '[aria-label="Удалить подстановку 1"]',
      )!,
    );
    expect(mappingRules()).toHaveLength(0);
    expect(currentColumn().nullText).toBeUndefined();
    expect(currentColumn().prefix).toBe("~");
    expect(formatted(null)).toEqual({ text: "—" });
  });

  it("keeps NULL mapping priority ahead of the legacy fallback while editing other values", async () => {
    await render(
      withColumnOptions({
        nullText: "Резерв",
        mappings: [
          { value: null, text: "Первый", color: "red" },
          { value: "NULL", text: "Строка" },
        ],
      }),
    );
    expect(mappingRules()).toHaveLength(3);
    expect(input("Отображать вместо значения", mappingRules()[2]).value).toBe(
      "Резерв",
    );
    expect(formatted(null)).toEqual({ text: "Первый", color: "red" });
    await edit(
      input("Отображать вместо значения", mappingRules()[1]),
      "Новая строка",
    );
    expect(formatted(null)).toEqual({ text: "Первый", color: "red" });
    expect(formatted("NULL")).toEqual({ text: "Новая строка" });
    await click(
      mappingRules()[0].querySelector<HTMLButtonElement>(
        '[aria-label="Удалить подстановку 1"]',
      )!,
    );
    expect(formatted(null)).toEqual({ text: "Резерв" });
    expect(formatted("NULL")).toEqual({ text: "Новая строка" });
  });

  it("prevents viewers from editing or deleting value mappings", async () => {
    const node = withColumnOptions({ nullText: "Нет данных" });
    await render(node, { editable: false });
    expect(mappingRules()).toHaveLength(1);
    const controls = [
      ...mappingRules()[0].querySelectorAll<
        HTMLInputElement | HTMLButtonElement
      >("input, button"),
    ];
    expect(controls.length).toBeGreaterThan(2);
    for (const control of controls) {
      expect(control.matches(":disabled")).toBe(true);
      if (control instanceof HTMLButtonElement) await click(control);
    }
    expect(changes).toEqual([]);
    expect(current).toEqual(node);
  });

  it("keeps a full set of mappings and its editable legacy fallback within the save limit", async () => {
    const mappings = Array.from({ length: 20 }, (_, index) => ({
      value: String(index),
      text: `Значение ${index}`,
    }));
    await render(withColumnOptions({ mappings, nullText: "Резерв" }));
    expect(mappingRules()).toHaveLength(21);
    expect(button(" Подстановка").disabled).toBe(true);
    const legacy = mappingRules()[20];
    expect(input("Исходное значение", legacy).disabled).toBe(true);
    expect(input("Отображать вместо значения", legacy).disabled).toBe(false);
    await edit(input("Отображать вместо значения", legacy), "Пусто");
    expect(currentColumn().mappings).toEqual(mappings);
    expect(currentColumn().nullText).toBe("Пусто");
    expect(formatted(null)).toEqual({ text: "Пусто" });
    await click(
      mappingRules()[0].querySelector<HTMLButtonElement>(
        '[aria-label="Удалить подстановку 1"]',
      )!,
    );
    expect(mappingRules()).toHaveLength(20);
    expect(currentColumn().mappings).toEqual([
      ...mappings.slice(1),
      { value: null, text: "Пусто" },
    ]);
    expect(currentColumn().nullText).toBeUndefined();
    expect(formatted(null)).toEqual({ text: "Пусто" });
    expect(button(" Подстановка").disabled).toBe(true);
    expect(uncaught).toEqual([]);
  });

  it("switches bar orientation without changing its columns or table settings", async () => {
    const node = fixture();
    node.data.chart = {
      ...node.data.chart!,
      kind: "bar",
      series: "month",
      stacked: true,
    };
    await render(node);
    expect(checkbox("Горизонтально").checked).toBe(false);
    await click(checkbox("Горизонтально"));
    expect(current.data.chart).toEqual({
      ...node.data.chart,
      orientation: "horizontal",
    });
    expect(current.data.table).toBe(table);
    expect(select("Ось Y").textContent).toBe("Месяц");
    expect(container.querySelector('[aria-label="Порядок Y"]')).not.toBeNull();
    expect(
      container.querySelector(
        '[aria-label="Тип графика: Горизонтальные столбцы"]',
      ),
    ).not.toBeNull();
    expect(axis("Ось X").querySelector("summary")?.textContent).toContain(
      "Выручка",
    );
    await click(button("Таблица"));
    await click(button("График"));
    expect(checkbox("Горизонтально").checked).toBe(true);
    await click(checkbox("Горизонтально"));
    expect(current.data.chart).toEqual({
      ...node.data.chart,
      orientation: "vertical",
    });
    expect(select("Ось X").textContent).toBe("Месяц");
    expect(uncaught).toEqual([]);
  });

  it("prevents changing bar orientation in a disabled inspector", async () => {
    const node = fixture();
    node.data.chart = {
      ...node.data.chart!,
      kind: "bar",
      orientation: "horizontal",
    };
    await render(node, { editable: false });
    expect(checkbox("Горизонтально").matches(":disabled")).toBe(true);
    await click(checkbox("Горизонтально"));
    expect(changes).toEqual([]);
  });

  it.each(["line", "area", "scatter"] as const)(
    "hides the bar orientation control for %s without discarding its setting",
    async (kind) => {
      const node = fixture();
      node.data.chart = {
        ...node.data.chart!,
        kind,
        orientation: "horizontal",
      };
      await render(node);
      expect(
        container.querySelector(
          'input[type="checkbox"][aria-label="Горизонтально"]',
        ),
      ).toBeNull();
      expect(current.data.chart).toBe(node.data.chart);
    },
  );

  it("preserves both configurations when switching between graph and table", async () => {
    const node = fixture();
    await render(node);
    await click(button("Таблица"));
    expect(current.data.view).toBe("table");
    expect(
      container.querySelector('[aria-label="Раздел настроек таблицы"]'),
    ).not.toBeNull();
    expect(container.querySelector('[aria-label="Ось X"]')).toBeNull();
    await click(button("График"));
    expect(current.data.view).toBe("chart");
    expect(container.querySelector('[aria-label="Ось X"]')).not.toBeNull();
    expect(
      container.querySelector('[aria-label="Раздел настроек таблицы"]'),
    ).toBeNull();
    for (const changed of changes) {
      expect(changed.data.chart).toBe(node.data.chart);
      expect(changed.data.table).toBe(table);
      expect(changed.data.visibleColumns).toEqual(["month"]);
    }
  });

  const legendPlacement = () =>
    container.querySelector(
      '[role="radiogroup"][aria-label="Положение легенды"]',
    );
  const legendPosition = (label: string) =>
    legendPlacement()?.querySelector<HTMLInputElement>(
      `input[type="radio"][aria-label="${label}"]`,
    );

  it("restores legend placement after hiding the legend and switching views", async () => {
    const node = fixture();
    node.data.chart = {
      ...node.data.chart!,
      series: "month",
      legendPosition: "right",
      legendAlign: "end",
    };
    await render(node);
    await click(button("Оформление"));
    expect(checkbox("Легенда").checked).toBe(true);
    expect(legendPosition("Снизу справа")?.checked).toBe(true);
    expect(changes).toEqual([]);
    await click(checkbox("Легенда"));
    expect(checkbox("Легенда").checked).toBe(false);
    expect(legendPlacement()).toBeNull();
    expect(current.data.chart).toEqual({ ...node.data.chart, legend: false });
    await click(button("Таблица"));
    await click(button("График"));
    await click(button("Оформление"));
    expect(legendPlacement()).toBeNull();
    await click(checkbox("Легенда"));
    expect(checkbox("Легенда").checked).toBe(true);
    expect(legendPosition("Снизу справа")?.checked).toBe(true);
    expect(current.data.chart).toEqual(node.data.chart);
    // A legacy vertical corner stays untouched until the user explicitly picks
    // its visually equivalent horizontal position, even if already selected.
    await click(legendPosition("Снизу справа")!);
    expect(current.data.chart).toEqual({
      ...node.data.chart,
      legendPosition: "bottom",
      legendAlign: "end",
    });
    expect(current.data.table).toBe(table);
    expect(uncaught).toEqual([]);
  });

  it.each([false, true])(
    "starts with the contextual chart animation default and saves explicit overrides (presentation %s)",
    async (presentation) => {
      const node = fixture();
      await render(node, { presentation });
      await click(button("Оформление"));
      const animation = () => checkbox("Анимация появления");
      expect(animation().checked).toBe(!presentation);
      expect(changes).toEqual([]);
      for (const animate of [presentation, !presentation]) {
        await click(animation());
        expect(animation().checked).toBe(animate);
        expect(current.data.chart).toEqual({ ...node.data.chart, animate });
      }
    },
  );

  it("previews a slide chart without animation and applies its explicit override from the expanded editor", async () => {
    const node = fixture();
    node.data.visibleColumns = ["month", "revenue"];
    await render(node, { presentation: true });
    await click(container.querySelector<HTMLButtonElement>(".chart-expand")!);
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const action = (name: string) =>
      [...dialog.querySelectorAll("button")].find((item) => item.textContent?.trim() === name)!;
    await click(action("Оформление"));
    const animation = dialog.querySelector<HTMLInputElement>(
      'input[aria-label="Анимация появления"]',
    )!;
    const preview = () => dialog.querySelector<HTMLElement>(".bk-chart")?.dataset.animate;
    expect(animation.checked).toBe(false);
    expect(preview()).toBe("false");
    await click(animation);
    expect(preview()).toBe("true");
    expect(changes).toEqual([]);
    await click(action("Применить"));
    expect(current.data.chart).toEqual({ ...node.data.chart, animate: true });
  });

  it("chooses a data label column independently of the metric and restores the default", async () => {
    const node = fixture();
    node.data.visibleColumns = ["month", "revenue"];
    node.data.chart = { ...node.data.chart!, kind: "bar", labelPosition: "inside" };
    const field = "Столбец для подписей данных";
    await render(node);
    const labels = select(field).closest("details")!;
    const data = labels.closest<HTMLElement>(".chart-section")!;
    expect(labels.open).toBe(true);
    expect(data.hidden).toBe(false);
    expect(select(field).textContent).toBe("Значение метрики");
    await choose(field, "Месяц");
    expect(current.data.chart).toEqual({ ...node.data.chart, showLabels: true, labelColumn: "month" });
    await click(labels.querySelector("summary")!);
    expect(labels.querySelector(".board-inspector-section-value")?.textContent).toBe("Месяц");
    await click(button("Оформление"));
    expect(data.hidden).toBe(true);
    const appearance = checkbox("Значения").closest<HTMLElement>(".chart-section")!;
    expect(appearance.hidden).toBe(false);
    expect(appearance.querySelector(`[aria-label="${field}"]`)).toBeNull();
    expect(appearance.querySelector('[aria-label="Положение подписей"]')).not.toBeNull();
    await click(checkbox("Значения"));
    expect(current.data.chart?.showLabels).toBe(false);
    await click(button("Данные"));
    expect(labels.open).toBe(false);
    await click(labels.querySelector("summary")!);
    expect(select(field).textContent).toBe("Месяц");
    await choose(field, "Выручка");
    expect(current.data.chart).toMatchObject({ labelColumn: "revenue", showLabels: true });
    await choose(field, "Значение метрики");
    expect(current.data.chart).toEqual({ ...node.data.chart, showLabels: true });
    expect(current.data.table).toBe(table);
    expect(uncaught).toEqual([]);
  });

  it.each(["rule", "series"])("preserves %s-only visibility when choosing a label column", async (source) => {
    const node = fixture();
    node.data.visibleColumns = ["month", "revenue"];
    const style = { showLabel: true };
    const chart = node.data.chart!;
    chart.showLabels = false;
    if (source === "rule")
      chart.markRules = [{ when: { field: "position", op: "last" }, style }];
    else chart.seriesStyles = { '["revenue",null,null]': style };
    await render(node);
    await choose("Столбец для подписей данных", "Месяц");
    expect(current.data.chart).toEqual({ ...chart, labelColumn: "month" });
  });

  it("can clear an unavailable data label column even with labels turned off", async () => {
    const node = fixture();
    node.data.chart = { ...node.data.chart!, labelColumn: "removed", showLabels: false };
    await render(node);
    const field = "Столбец для подписей данных";
    expect(select(field).textContent).toBe("Столбец недоступен");
    await choose(field, "Значение метрики");
    expect(current.data.chart?.labelColumn).toBeUndefined();
    expect(current.data.chart?.showLabels).toBe(false);
    expect(select(field).textContent).toBe("Значение метрики");
  });

  it("can prioritize legends and horizontal category labels independently", async () => {
    const node = fixture();
    node.data.chart = {
      ...node.data.chart!,
      kind: "bar",
      orientation: "horizontal",
      series: "month",
    };
    await render(node);
    await click(button("Оформление"));
    const legend = "Прокручивать легенду";
    const categories = "Сначала раскрывать подписи категорий";
    expect(checkbox(legend).checked).toBe(false);
    expect(checkbox(categories).checked).toBe(true);
    expect(changes).toEqual([]);
    await click(checkbox(legend));
    expect(checkbox(categories).checked).toBe(true);
    await click(checkbox("Легенда"));
    expect(container.querySelector(`input[aria-label="${legend}"]`)).toBeNull();
    await click(checkbox(categories));
    await click(checkbox("Легенда"));
    expect(checkbox(legend).checked).toBe(true);
    expect(current.data.chart).toEqual({
      ...node.data.chart,
      legendPriority: false,
      categoryLabelPriority: false,
    });
  });

  async function chooseChartType(label: string) {
    const trigger = container.querySelector<HTMLButtonElement>(
      ".board-chart-type-trigger",
    )!;
    await act(async () => {
      trigger.focus();
      trigger.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowDown",
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    const option = document.querySelector<HTMLElement>(
      `[role="menuitemradio"][aria-label="${label}"]`,
    )!;
    expect(option.textContent).toContain(label);
    await act(async () => {
      option.focus();
      option.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
        }),
      );
    });
  }
  it.each([
    ["Комбинированный", "composed"],
    ["Спарклайн", "sparkline"],
    ["Тепловая карта", "heatmap"],
  ])("selects %s using the chart type menu", async (label, kind) => {
    const node = fixture();
    await render(node);
    await chooseChartType(label);
    expect(current.data.chart).toEqual({ ...node.data.chart, kind });
    expect(
      container.querySelector(`[aria-label="Тип графика: ${label}"]`),
    ).not.toBeNull();
  });

  it.each([true, false])(
    "keeps the saved legend preference %s and placement through histogram mode",
    async (legend) => {
      const node = fixture();
      node.data.chart = {
        ...node.data.chart!,
        legend,
        legendPosition: "bottom",
        legendAlign: "end",
      };
      await render(node);
      await chooseChartType("Гистограмма");
      expect(container.querySelector(".board-chart-legend")).toBeNull();
      expect(current.data.chart).toMatchObject({
        legend,
        legendPosition: "bottom",
        legendAlign: "end",
      });
      await chooseChartType("Линии");
      expect(container.querySelector(".board-chart-legend")).toBeNull();
      await choose("Разбивка", "Месяц");
      await click(button("Оформление"));
      expect(checkbox("Легенда").checked).toBe(legend);
      if (!legend) await click(checkbox("Легенда"));
      expect(legendPosition("Снизу справа")?.checked).toBe(true);
    },
  );

  it("binds a histogram to the numeric observation column, stores an optional bin count and returns to a plottable line chart", async () => {
    const node = fixture();
    node.data.chart = {
      ...node.data.chart!,
      series: "month",
      legendPosition: "bottom",
      palette: "warm",
    };
    await render(node);
    await chooseChartType("Гистограмма");
    await openAxis("Ось X");
    expect(current.data.chart).toEqual({
      ...node.data.chart,
      kind: "histogram",
      x: "revenue",
      y: [],
    });
    expect(select("Числовой столбец").textContent).toContain("Выручка");
    expect(container.querySelector('[aria-label="Порядок X"]')).toBeNull();
    expect(container.querySelector('[aria-label="Тип данных X"]')).toBeNull();
    expect(axis("Шкала Y").textContent).toContain("Частота");
    expect(
      container.querySelector('button[aria-label="Добавить метрику"]'),
    ).toBeNull();
    expect(
      container.querySelector('button[aria-label^="Удалить метрику · "]'),
    ).toBeNull();
    const bins = container.querySelector<HTMLInputElement>(
      '.board-chart-settings input[type="number"]',
    )!;
    const typeBins = async (text: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )!.set!.call(bins, text);
        bins.dispatchEvent(new Event("input", { bubbles: true }));
      });
    expect(bins.placeholder).toBe("Авто");
    expect(bins.value).toBe("");
    await typeBins("17");
    expect(current.data.chart?.binCount).toBe(17);
    await typeBins("101");
    expect(bins.getAttribute("aria-invalid")).toBe("true");
    expect(current.data.chart?.binCount).toBe(17);
    await typeBins("");
    expect(current.data.chart?.binCount).toBeUndefined();
    await click(checkbox("С накоплением"));
    expect(current.data.chart?.stacked).toBe(true);
    await typeBins("9");
    await chooseChartType("Линии");
    expect(current.data.chart).toMatchObject({
      kind: "line",
      x: "month",
      y: ["revenue"],
      binCount: 9,
      palette: "warm",
      legendPosition: "bottom",
    });
    await chooseChartType("Гистограмма");
    expect(
      container.querySelector<HTMLInputElement>(
        '.board-chart-settings input[type="number"]',
      )?.value,
    ).toBe("9");
    expect(uncaught).toEqual([]);
  });

  it("preserves a saved histogram when scatter lacks a second numeric field", async () => {
    const node = fixture();
    node.data.table = undefined;
    node.data.visibleColumns = undefined;
    node.data.chart = {
      kind: "histogram",
      x: "revenue",
      y: [],
      binCount: 100,
      legend: true,
    };
    await render(node);
    await chooseChartType("Точки");
    const option = document.querySelector<HTMLElement>(
      '[role="menuitemradio"][aria-label="Точки"]',
    )!;
    expect(option.getAttribute("aria-disabled")).toBe("true");
    expect(option.textContent).toContain("Нужны два числовых поля");
    expect(current.data.chart).toEqual(node.data.chart);
    expect(uncaught).toEqual([]);
  });

  it("recovers distinct numeric axes when leaving a saved histogram for scatter", async () => {
    const node = fixture();
    node.data.table = undefined;
    node.data.visibleColumns = undefined;
    node.data.chart = {
      kind: "histogram",
      x: "revenue",
      y: [],
      binCount: 100,
      legend: true,
    };
    await render(node, {
      result: {
        ...result,
        columns: [
          ...result.columns,
          { id: "orders", name: "Заказы", type: "Int64" },
        ],
      },
    });
    await chooseChartType("Точки");
    expect(current.data.chart).toEqual({
      kind: "scatter",
      x: "revenue",
      y: ["orders"],
      analysis: { metricAggregates: { orders: "sum" } },
      binCount: 100,
      legend: true,
    });
    expect(uncaught).toEqual([]);
  });
  it("offers the latest value label on a sparkline while omitting axis controls", async () => {
    const node = fixture();
    node.data.chart = { ...node.data.chart!, kind: "sparkline" };
    await render(node);
    expect(
      container.querySelector('[aria-label="Показывать ось X"]'),
    ).toBeNull();
    expect(
      container.querySelector('[aria-label="Показывать ось Y"]'),
    ).toBeNull();
    const latest = checkbox("Последнее значение");
    expect(latest.checked).toBe(false);
    await click(latest);
    expect(current.data.chart?.showLabels).toBe(true);
    expect(checkbox("Последнее значение").checked).toBe(true);
  });

  it("saves a composed metric's mark by ID and keeps legend placement when toggling views", async () => {
    const node = fixture();
    node.data.chart = {
      ...node.data.chart!,
      kind: "composed",
      legendPosition: "bottom",
      legendAlign: "end",
    };
    await render(node);
    const kind = (name: string) => container.querySelector<HTMLInputElement>(
      `[role="radiogroup"][aria-label="Вид метрики · Выручка"] input[aria-label="${name}"]`,
    )!;
    await openAxis("Ось Y");
    expect(kind("Столбцы").checked).toBe(true);
    await click(kind("Область"));
    await click(button("Таблица"));
    await click(button("График"));
    await openAxis("Ось Y");
    expect(kind("Область").checked).toBe(true);
    expect(current.data.chart).toEqual({
      ...node.data.chart,
      metricStyles: { revenue: "area" },
    });
  });

  it.each(["bar", "line", "area"] as const)(
    "toggles %s stacking and preserves it when switching table/chart views",
    async (kind) => {
      const node = fixture();
      node.data.chart = { ...node.data.chart!, kind, series: "month" };
      await render(node);
      expect(checkbox("С накоплением").checked).toBe(false);
      await click(checkbox("С накоплением"));
      expect(current.data.chart).toEqual({ ...node.data.chart, stacked: true });
      expect(current.data.table).toBe(table);
      await click(button("Таблица"));
      await click(button("График"));
      expect(checkbox("С накоплением").checked).toBe(true);
      await click(checkbox("С накоплением"));
      expect(current.data.chart?.stacked).toBe(false);
      expect(uncaught).toEqual([]);
    },
  );

  it.each([
    { kind: "scatter" as const, series: "month" },
    { kind: "composed" as const, series: "month" },
    { kind: "heatmap" as const, series: "month" },
    { kind: "sparkline" as const, series: "month" },
    { kind: "bar" as const, series: undefined },
    { kind: "line" as const, series: undefined },
    { kind: "area" as const, series: undefined },
  ])(
    "hides stacking when no stackable breakdown is active (%j)",
    async (config) => {
      const node = fixture();
      node.data.chart = { ...node.data.chart!, ...config, stacked: true };
      await render(node);
      expect(container.textContent).not.toContain("С накоплением");
      expect(current.data.chart?.stacked).toBe(true);
    },
  );

  it.each(["bar", "line", "area"] as const)(
    "prevents a viewer changing %s stacking",
    async (kind) => {
      const node = fixture();
      node.data.chart = {
        ...node.data.chart!,
        kind,
        series: "month",
        stacked: true,
      };
      await render(node, { editable: false });
      expect(checkbox("С накоплением").matches(":disabled")).toBe(true);
      await click(checkbox("С накоплением"));
      expect(changes).toEqual([]);
    },
  );

  it.each(["chart", "table"] as const)(
    "keeps an inspector safe without result metadata in %s mode",
    async (view) => {
      await render(fixture(view), { missingMetadata: true });
      expect(
        container.querySelector('[aria-label="Свойства блока"]'),
      ).not.toBeNull();
      expect(container.querySelector('[aria-label="Ось X"]')).toBeNull();
      expect(
        container.querySelector('[aria-label="Раздел настроек таблицы"]'),
      ).toBeNull();
      expect(button("График").disabled).toBe(true);
      await click(button("График"));
      expect(changes).toEqual([]);
      expect(uncaught).toEqual([]);
    },
  );

  it.each(["chart", "table"] as const)(
    "prevents a viewer changing the stored %s settings",
    async (view) => {
      const node = fixture(view);
      if (view === "chart") node.data.chart!.series = "month";
      await render(node, { editable: false });
      expect(button("График").disabled).toBe(true);
      expect(button("Таблица").disabled).toBe(true);
      expect(
        container.querySelector<HTMLInputElement>('input[maxlength="500"]')
          ?.readOnly,
      ).toBe(true);
      if (view === "chart") {
        expect(select("Ось X").matches(":disabled")).toBe(true);
        expect(checkbox("Легенда").matches(":disabled")).toBe(true);
        const enabledPositions = legendPlacement()?.querySelectorAll(
          'input[type="radio"]:enabled',
        );
        expect(enabledPositions).toHaveLength(0);
        await click(legendPosition("Снизу справа")!);
        await click(checkbox("Легенда"));
      } else {
        await click(button("Вид"));
        expect(checkbox("Переносить текст").disabled).toBe(true);
        await click(checkbox("Переносить текст"));
      }
      await click(button("График"));
      await click(button("Таблица"));
      expect(changes).toEqual([]);
      expect(uncaught).toEqual([]);
    },
  );
});
