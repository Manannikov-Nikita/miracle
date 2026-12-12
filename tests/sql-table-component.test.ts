// @vitest-environment jsdom
import { act, createElement, useContext, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getGridApi } from "ag-grid-community";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  createEmptyVisualTable,
  type VisualTableResult,
  type VisualTableSpec,
} from "../src/shared/visual-table";
import type { TableSpec } from "../src/shared/tableTypes";
import SqlTableView from "../src/client/board/SqlTableView";
import BoardCardMenu from "../src/client/board/BoardCardMenu";
import { BoardActions } from "../src/client/board/ArtifactNode";

const evaluate = vi.hoisted(() => vi.fn());
vi.mock("../src/client/api", () => ({ evaluateVisualTable: evaluate }));
vi.mock("../src/client/components/DeferredEditor", () => ({
  DeferredEditor: ({ value, onChange, options }: any) =>
    createElement("textarea", {
      "aria-label": options.ariaLabel,
      value,
      readOnly: options.readOnly,
      onChange: (event: any) => onChange(event.target.value),
    }),
}));
let host: HTMLDivElement, root: Root, current: VisualTableSpec;
function Harness({
  editable = true,
  onKeyDown,
  initialSpec,
  layout,
  onInspectSettings,
  card = false,
  allowReaderSort = false,
}: {
  editable?: boolean;
  onKeyDown?: () => void;
  initialSpec?: VisualTableSpec;
  layout?: TableSpec;
  onInspectSettings?: (section: "columns" | "data", columnId?: string) => void;
  card?: boolean;
  allowReaderSort?: boolean;
}) {
  const [table, setTable] = useState(
    () => initialSpec ?? createEmptyVisualTable(),
  );
  current = table;
  const actions = useContext(BoardActions);
  const view = createElement(SqlTableView, {
    spec: table,
    layout,
    onInspectSettings,
    editable,
    allowReaderSort,
    onChange: setTable,
  });
  return createElement(
    "div",
    { onKeyDown, className: "board-workspace" },
    card
      ? createElement(
          "div",
          { className: "react-flow__node", tabIndex: 0 },
          createElement(BoardCardMenu, {
            id: "table",
            data: { kind: "table", title: "Каталог", visualTable: table },
            actions: { ...actions, editable },
            children: createElement("article", null, view),
          }),
        )
      : view,
  );
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  evaluate.mockImplementation(
    async ({
      table,
    }: {
      table: VisualTableSpec;
    }): Promise<VisualTableResult> => ({
      columns: table.columns,
      rows: [
        ...(table.sourceResultSetId
          ? [
              {
                id: `${table.sourceResultSetId}:0`,
                values: { price: "10", total: "20" },
              },
            ]
          : []),
        ...(table.rows ?? []),
      ],
      summaries: {},
      sourceRowCount: table.rows?.length ?? 0,
      totalRowCount: table.rows?.length ?? 0,
      offset: 0,
      limit: 500,
      sql: "SELECT * FROM source",
      parameters: [],
      elapsedMs: 1,
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
const button = (label: string) =>
  Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(
    (b) => b.getAttribute("aria-label") === label || b.title === label,
  )!;
async function openCardMenu(target = host.querySelector("article")!) {
  await act(async () => {
    target.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        button: 2,
      }),
    );
  });
}
function menuItem(label: string) {
  return Array.from(
    document.querySelectorAll<HTMLElement>('[role^="menuitem"]'),
  ).find((item) => item.textContent === label);
}

it("puts compact table commands in the card menu and restores the card after expanding", async () => {
  await act(async () => root.render(createElement(Harness, { card: true })));
  const header = host.querySelector<HTMLElement>(
    ".board-table-draggable-grid .ag-header",
  )!;
  expect(
    header.querySelector(".sql-table-column-name")!.closest(".nodrag"),
  ).toBeNull();
  expect(header.querySelector(".ag-header-cell-resize.nodrag")).not.toBeNull();
  expect(header.querySelector(".sql-table-column-sort.nodrag")).not.toBeNull();
  expect(host.querySelector(".sql-table-toolbar")).toBeNull();
  expect(host.querySelector(".sql-table-footer")).toBeNull();
  await openCardMenu();
  expect(menuItem("Настройки столбцов")).toBeDefined();
  expect(
    menuItem("Отменить изменение таблицы")?.getAttribute("aria-disabled"),
  ).toBe("true");
  const rows = current.rows!.length;
  await act(async () => menuItem("Добавить строку")!.click());
  expect(current.rows).toHaveLength(rows + 1);
  await openCardMenu();
  await act(async () => menuItem("Отменить изменение таблицы")!.click());
  expect(current.rows).toHaveLength(rows);
  await openCardMenu();
  await act(async () => menuItem("Фильтры таблицы")!.click());
  await vi.waitFor(() =>
    expect(document.activeElement).toBe(
      host.querySelector('[aria-label="Столбец фильтра"]'),
    ),
  );
  await openCardMenu();
  expect(menuItem("Фильтры таблицы")?.getAttribute("aria-checked")).toBe(
    "true",
  );
  await act(async () => menuItem("Фильтры таблицы")!.click());
  expect(host.querySelector(".sql-table-filters")).toBeNull();
  await openCardMenu();
  await act(async () => menuItem("Развернуть таблицу")!.click());
  expect(host.querySelector(".board-table-draggable-grid")).toBeNull();
  expect(
    host.querySelector(".board-table-surface-expanded .sql-table-toolbar"),
  ).not.toBeNull();
  expect(
    button("Добавить столбец").closest(".sql-table-toolbar"),
  ).not.toBeNull();
  expect(button("Добавить строку").closest(".sql-table-footer")).not.toBeNull();
  expect(
    host.querySelector(".sql-table-footer [role=status]")?.textContent,
  ).toBe(`Строк: ${rows}`);
  await act(async () => button("Вернуться на доску").click());
  await vi.waitFor(() =>
    expect(document.activeElement).toBe(
      host.querySelector(".react-flow__node"),
    ),
  );
  expect(host.querySelector(".sql-table-toolbar")).toBeNull();
  expect(host.querySelector(".sql-table-footer")).toBeNull();
});

it("keeps a calculated total in a compact manual table without a row-count bar", async () => {
  const initialSpec = createEmptyVisualTable();
  const column = initialSpec.columns[0];
  initialSpec.columns[0] = { ...column, type: "number", summary: "sum" };
  initialSpec.rows = [{ id: "manual", values: { [column.id]: "12" } }];
  evaluate.mockResolvedValueOnce({
    columns: initialSpec.columns,
    rows: initialSpec.rows,
    summaries: { [column.id]: "12" },
    sourceRowCount: 1,
    totalRowCount: 1,
    offset: 0,
    limit: 500,
    sql: "",
    parameters: [],
    elapsedMs: 1,
  } satisfies VisualTableResult);
  await act(async () =>
    root.render(createElement(Harness, { card: true, initialSpec })),
  );
  const grid = getGridApi(host.querySelector<HTMLElement>(".ag-root-wrapper")!)!;
  expect(grid.getPinnedBottomRow(0)?.data?.values[column.id]).toBe("12");
  expect(host.querySelector(".sql-table-footer")).toBeNull();
});
it("opens the same inspector from headers and filters and reserves the formula editor for expressions", async () => {
  const inspect = vi.fn();
  await act(async () =>
    root.render(
      createElement(Harness, { card: true, onInspectSettings: inspect }),
    ),
  );
  const first = current.columns[0];
  await act(async () => button(`Редактировать столбец ${first.name}`).click());
  expect(inspect).toHaveBeenCalledWith("columns", first.id);
  expect(host.querySelector(".sql-column-editor")).toBeNull();
  await openCardMenu();
  await act(async () => menuItem("Фильтры таблицы")!.click());
  expect(inspect).toHaveBeenCalledWith("data");
  expect(host.querySelector(".sql-table-filters")).toBeNull();
  await act(async () => {
    host
      .querySelector("[data-board-card-menu]")!
      .dispatchEvent(
        new CustomEvent("miracle:edit-column-formula", { detail: first.id }),
      );
  });
  expect(
    host.querySelector('[aria-label="SQL-выражение столбца"]'),
  ).not.toBeNull();
  expect(host.querySelector('[aria-label="Название столбца"]')).toBeNull();
  expect(host.querySelector('[aria-label="Итог столбца"]')).toBeNull();
});
it("deletes the manual row under the pointer and protects SQL source rows", async () => {
  const spec = sqlSpec();
  spec.rows!.push({ id: "second", values: { price: "50" } });
  await act(async () =>
    root.render(createElement(Harness, { card: true, initialSpec: spec })),
  );
  const clickRow = (index: number) =>
    openCardMenu(
      host.querySelector<HTMLElement>(
        `.ag-row[row-index="${index}"] [col-id="price"]`,
      )!,
    );
  const api = getGridApi(host.querySelector<HTMLElement>(".ag-root-wrapper")!)!;
  await act(async () => api.setFocusedCell(1, "price"));
  await clickRow(2);
  await vi.waitFor(() =>
    expect(
      menuItem("Удалить выбранную строку")?.hasAttribute("aria-disabled"),
    ).toBe(false),
  );
  await act(async () => menuItem("Удалить выбранную строку")!.click());
  expect(current.rows?.map((row) => row.id)).toEqual(["manual"]);
  await clickRow(0);
  await vi.waitFor(() =>
    expect(
      menuItem("Удалить выбранную строку")?.getAttribute("aria-disabled"),
    ).toBe("true"),
  );
});
it("adds a manual row and keeps table undo and redo scoped to that definition", async () => {
  await act(async () => root.render(createElement(Harness)));
  const before = current.rows!.length;
  await act(async () => button("Добавить строку").click());
  expect(current.rows).toHaveLength(before + 1);
  await act(async () => button("Отменить изменение таблицы").click());
  expect(current.rows).toHaveLength(before);
  await act(async () => button("Повторить изменение таблицы").click());
  expect(current.rows).toHaveLength(before + 1);
});
it("keeps add controls outside the grid on a compact editable card", async () => {
  await act(async () => root.render(createElement(Harness, { card: true })));
  const addRow = button("Добавить строку");
  const addColumn = button("Добавить столбец");
  expect(addRow).toBeDefined();
  expect(addRow.textContent).toBe("Строка");
  expect(addColumn).toBeDefined();
  for (const control of [addRow, addColumn]) {
    expect(control.disabled).toBe(false);
    expect(control.classList.contains("nodrag")).toBe(true);
    expect(control.closest(".board-sql-table")).not.toBeNull();
    expect(control.closest(".sql-table-grid, .sql-table-toolbar")).toBeNull();
  }
  const rows = current.rows!.length;
  await act(async () => addRow.click());
  expect(current.rows).toHaveLength(rows + 1);
  await act(async () => addColumn.click());
  const editor = host.querySelector(
    '[role="dialog"][aria-label="Редактор столбца"]',
  )!;
  expect(editor).not.toBeNull();
  const expression = editor.querySelector<HTMLTextAreaElement>(
    '[aria-label="SQL-выражение столбца"]',
  )!;
  expect(expression).not.toBeNull();
  expect(expression.value).toBe("");
  expect(expression.form?.querySelector("input")?.value).toBe("Столбец 4");
});
it("saves fractional user resizes as whole pixels in one undo step", async () => {
  await act(async () => root.render(createElement(Harness, { card: true })));
  const api = getGridApi(host.querySelector<HTMLElement>(".ag-root-wrapper")!)!;
  const [first, second] = current.columns;
  const resize = (
    widths: { key: string; newWidth: number }[],
    finished = true,
  ) =>
    act(async () => {
      const dispatched = new Promise<void>((resolve) => {
        const done = () => {
          api.removeEventListener("columnResized", done);
          resolve();
        };
        api.addEventListener("columnResized", done);
      });
      api.setColumnWidths(widths, finished, "uiColumnResized");
      await dispatched;
    });
  await resize([{ key: first.id, newWidth: 167.5 }], false);
  expect(current.columns[0].width).toBeUndefined();
  await resize([{ key: first.id, newWidth: 167.5 }]);
  await vi.waitFor(() => expect(current.columns[0].width).toBe(168));
  await resize([
    { key: first.id, newWidth: 200.25 },
    { key: second.id, newWidth: 153.75 },
  ]);
  await vi.waitFor(() =>
    expect(current.columns.map((c) => c.width)).toEqual([200, 154, undefined]),
  );
  await openCardMenu();
  await act(async () => menuItem("Отменить изменение таблицы")!.click());
  expect(current.columns.map((c) => c.width)).toEqual([
    168,
    undefined,
    undefined,
  ]);
  expect(api.getColumn(first.id)?.getMaxWidth()).toBe(2000);
  expect(api.getColumn(first.id)?.getActualWidth()).toBe(168);
  expect(api.getColumn(second.id)?.getFlex()).toBe(1);
  expect(host.querySelector(".sql-table-error")).toBeNull();
});

it.each([
  { shiftKey: false, finish: "pointerup", adjacentWidth: 220 },
  { shiftKey: true, finish: "pointerup", adjacentWidth: 180 },
  { shiftKey: true, finish: "pointercancel", adjacentWidth: 180 },
] as const)("drags a column boundary at 50% canvas zoom (Shift: $shiftKey, $finish)", async ({
  shiftKey, finish, adjacentWidth,
}) => {
  const initialSpec = createEmptyVisualTable();
  initialSpec.columns[1].width = 220;
  await act(async () => root.render(createElement(Harness, { card: true, initialSpec })));
  const api = getGridApi(host.querySelector<HTMLElement>(".ag-root-wrapper")!)!;
  const [first, second] = initialSpec.columns.map(({ id }) => api.getColumn(id)!);
  const header = host.querySelector<HTMLElement>(`.ag-header-cell[col-id="${first.getColId()}"]`)!;
  const grip = header.querySelector<HTMLElement>(".ag-header-cell-resize")!;
  const startWidth = first.getActualWidth();
  // jsdom has no layout. Supply the header's screen bounds at the canvas zoom.
  vi.spyOn(header, "getBoundingClientRect").mockImplementation(() =>
    new DOMRect(0, 0, first.getActualWidth() / 2, 18),
  );
  const pointer = (type: string, clientX: number) =>
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId: 7,
      pointerType: "mouse",
      isPrimary: true,
      button: 0,
      buttons: type === "pointerdown" || type === "pointermove" ? 1 : 0,
      clientX,
      shiftKey,
    });
  await act(async () => {
    grip.dispatchEvent(pointer("pointerdown", 100));
    document.dispatchEvent(pointer("pointermove", 120));
    // Let AG Grid deliver the intermediate columnResized event to the component.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(first.getActualWidth()).toBe(startWidth + 40);
  expect(second.getActualWidth()).toBe(adjacentWidth);
  expect(current.columns.map((column) => column.width)).toEqual([undefined, 220, undefined]);

  await act(async () => {
    document.dispatchEvent(pointer(finish, 120));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  if (finish === "pointerup") {
    expect(current.columns.map((column) => column.width)).toEqual([startWidth + 40, adjacentWidth, undefined]);
  } else {
    expect(current.columns.map((column) => column.width)).toEqual([undefined, 220, undefined]);
    expect(first.getFlex()).toBe(1);
    expect(second.getActualWidth()).toBe(220);
  }
});

it.each([false, true])(
  "keeps the read-only table free of mutating controls (card: %s)",
  async (card) => {
    await act(async () =>
      root.render(
        createElement(Harness, {
          card,
          editable: false,
          initialSpec: sqlSpec(),
        }),
      ),
    );
    expect(button("Добавить строку")).toBeUndefined();
    expect(button("Добавить столбец")).toBeUndefined();
    expect(button("Отменить изменение таблицы")).toBeUndefined();
    expect(host.querySelector("button[data-column-formula]")).toBeNull();
  },
);
it("sorts a read-only SQL grid for the viewer without changing the board", async () => {
  await act(async () =>
    root.render(
      createElement(Harness, { editable: false, allowReaderSort: true }),
    ),
  );
  const column = current.columns[0];
  await act(async () => button(`Сортировка: ${column.name}`).click());
  expect(evaluate.mock.lastCall?.[0].table.sort).toEqual({
    columnId: column.id,
    direction: "asc",
  });
  expect(current.sort).toBeUndefined();
  expect(button(`Редактировать столбец ${column.name}`)).toBeUndefined();
});
it("does not let a cell-level keyboard event bubble to the board", async () => {
  const key = vi.fn();
  await act(async () =>
    root.render(createElement(Harness, { onKeyDown: key })),
  );
  const wrapper = host.querySelector(".board-sql-table")!;
  const cell = document.createElement("div");
  cell.tabIndex = 0;
  wrapper.append(cell);
  await act(async () =>
    cell.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Delete",
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(key).not.toHaveBeenCalled();
});

it("opens the clicked column in a local sidebar without recreating the grid and preserves switched drafts", async () => {
  await act(async () => root.render(createElement(Harness)));
  const grid = host.querySelector(".ag-root-wrapper");
  const [first, second] = current.columns;
  await act(async () => button(`Редактировать столбец ${first.name}`).click());
  const sidebar = host.querySelector('[aria-label="Редактор столбца"]')!;
  expect(sidebar).not.toBeNull();
  expect(sidebar.closest(".react-flow__viewport")).toBeNull();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(host.querySelector(".ag-root-wrapper")).toBe(grid);
  const name = sidebar.querySelector<HTMLInputElement>(
    '[aria-label="Название столбца"]',
  )!;
  expect(name.value).toBe(first.name);
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(name, "Черновик названия");
    name.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button(`Редактировать столбец ${second.name}`).click());
  expect(
    host.querySelector<HTMLInputElement>('[aria-label="Название столбца"]')!
      .value,
  ).toBe(second.name);
  await act(async () => button(`Редактировать столбец ${first.name}`).click());
  expect(
    host.querySelector<HTMLInputElement>('[aria-label="Название столбца"]')!
      .value,
  ).toBe("Черновик названия");
  expect(current.columns[0].name).toBe(first.name);
  expect(host.querySelector(".ag-root-wrapper")).toBe(grid);
});
it("sorts without opening a sidebar and Escape closes only the column editor", async () => {
  await act(async () => root.render(createElement(Harness)));
  const first = current.columns[0];
  await act(async () => button(`Сортировка: ${first.name}`).click());
  expect(current.sort?.columnId).toBe(first.id);
  expect(host.querySelector('[aria-label="Редактор столбца"]')).toBeNull();
  await act(async () => button("Развернуть таблицу").click());
  await act(async () => button(`Редактировать столбец ${first.name}`).click());
  const sidebar = host.querySelector('[aria-label="Редактор столбца"]')!;
  expect(sidebar.closest(".board-table-surface-expanded")).not.toBeNull();
  await act(async () =>
    sidebar.querySelector("input")!.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(host.querySelector('[aria-label="Редактор столбца"]')).toBeNull();
  expect(host.querySelector(".board-table-surface-expanded")).not.toBeNull();
});
it("keeps one column editor per board and preserves drafts when switching tables", async () => {
  const tables = [createEmptyVisualTable(), createEmptyVisualTable()];
  await act(async () =>
    root.render(
      createElement(
        "div",
        { className: "board-workspace" },
        ...tables.map((spec, key) =>
          createElement(SqlTableView, {
            key,
            spec,
            editable: true,
            onChange: vi.fn(),
          }),
        ),
      ),
    ),
  );
  const grids = host.querySelectorAll(".board-sql-table");
  const openFirst = (index: number) =>
    grids[index]
      .querySelector<HTMLButtonElement>("[data-column-name]")!
      .click();
  await act(async () => openFirst(0));
  const name = host.querySelector<HTMLInputElement>(
    '[aria-label="Название столбца"]',
  )!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(name, "Черновик первой таблицы");
    name.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => openFirst(1));
  expect(host.querySelectorAll('[aria-label="Редактор столбца"]')).toHaveLength(
    1,
  );
  expect(
    host.querySelector<HTMLInputElement>('[aria-label="Название столбца"]')!
      .value,
  ).toBe(tables[1].columns[0].name);
  await act(async () => openFirst(0));
  expect(host.querySelectorAll('[aria-label="Редактор столбца"]')).toHaveLength(
    1,
  );
  expect(
    host.querySelector<HTMLInputElement>('[aria-label="Название столбца"]')!
      .value,
  ).toBe("Черновик первой таблицы");
  await act(async () =>
    grids[1].querySelector<HTMLButtonElement>(".sql-table-add-column")!.click(),
  );
  const editors = host.querySelectorAll('[aria-label="Редактор столбца"]');
  expect(editors).toHaveLength(1);
  expect(editors[0].getAttribute("role")).toBe("dialog");
  expect(
    editors[0].querySelector<HTMLInputElement>('[aria-label="Название столбца"]')!
      .value,
  ).toBe("Столбец 4");
  await act(async () => openFirst(0));
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  await act(async () =>
    grids[1]
      .querySelector<HTMLButtonElement>('[aria-label="Развернуть таблицу"]')!
      .click(),
  );
  expect(host.querySelectorAll('[aria-label="Редактор столбца"]')).toHaveLength(
    0,
  );
  await act(async () => button("Вернуться на доску").click());
  await act(async () => openFirst(0));
  expect(
    host.querySelector<HTMLInputElement>('[aria-label="Название столбца"]')!
      .value,
  ).toBe("Черновик первой таблицы");
});
it("keeps column editors in separate board panes independent", async () => {
  await act(async () =>
    root.render(
      createElement(
        "div",
        null,
        createElement(Harness, { key: "first" }),
        createElement(Harness, { key: "second" }),
      ),
    ),
  );
  for (const board of host.querySelectorAll(".board-workspace")) {
    await act(async () =>
      board.querySelector<HTMLButtonElement>("[data-column-name]")!.click(),
    );
  }
  expect(host.querySelectorAll('[aria-label="Редактор столбца"]')).toHaveLength(
    2,
  );
});
it("expands into the owning board without a dialog and restores one grid", async () => {
  await act(async () => root.render(createElement(Harness)));
  await act(async () => button("Развернуть таблицу").click());
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  const surface = host.querySelector(".board-table-surface-expanded")!;
  expect(surface).not.toBeNull();
  expect(surface.closest(".board-workspace")).not.toBeNull();
  expect(surface.querySelector(".ag-root-wrapper")).not.toBeNull();
  expect(document.querySelectorAll(".ag-root-wrapper")).toHaveLength(1);
  await act(async () => button("Вернуться на доску").click());
  expect(host.querySelector(".board-table-surface-expanded")).toBeNull();
  expect(host.querySelectorAll(".ag-root-wrapper")).toHaveLength(1);
});
const sqlSpec = (): VisualTableSpec => ({
  version: 1,
  sourceResultSetId: "11111111-1111-4111-8111-111111111111",
  sourceSchema: "test",
  columns: [
    { id: "price", name: "Цена", type: "number", sourceColumnId: "price" },
    { id: "total", name: "Итог", type: "number", formula: "Цена * 2" },
  ],
  rows: [{ id: "manual", values: { price: "30" } }],
  edits: [],
});
it("opens the formula preview at the last focused row of the evaluated grid", async () => {
  const table: VisualTableSpec = {
    version: 1,
    columns: [
      { id: "price", name: "Цена", type: "number" },
      { id: "total", name: "Итог", type: "number", formula: "Цена * 2" },
    ],
    rows: [
      { id: "a", values: { price: "25" } },
      { id: "b", values: { price: "20" } },
    ],
    edits: [],
  };
  evaluate.mockResolvedValueOnce({
    columns: table.columns,
    rows: [
      { id: "a", values: { price: "25", total: "50" } },
      { id: "b", values: { price: "20", total: "40" } },
    ],
    totalRowCount: 2,
    sourceRowCount: 2,
    offset: 0,
    limit: 500,
    summaries: {},
    parameters: [],
    sql: "",
    elapsedMs: 1,
  } satisfies VisualTableResult);
  await act(async () => root.render(createElement(Harness, { initialSpec: table })));
  const api = getGridApi(host.querySelector<HTMLElement>(".ag-root-wrapper")!)!;
  await act(async () => api.setFocusedCell(1, "price"));
  await act(async () => button("Формула столбца Итог").click());
  const preview = host.querySelector('[aria-label="Результат формулы"]');
  expect(preview?.textContent).toBe("= 40");
  expect(host.querySelector(".sql-formula-preview-position")?.textContent).toBe("2 из 2");
});
it("keeps the active formula column highlighted until its editor closes", async () => {
  await act(async () =>
    root.render(createElement(Harness, { card: true, initialSpec: sqlSpec() })),
  );
  const activeHeader = () =>
    host
      .querySelector(".ag-header-cell .sql-table-column-header.is-editing")
      ?.closest("[col-id]")
      ?.getAttribute("col-id");
  const activeCells = () =>
    Array.from(
      host.querySelectorAll(".ag-cell.sql-table-column-active"),
      (cell) => cell.getAttribute("col-id"),
    );
  const referencedCells = () =>
    Array.from(
      host.querySelectorAll(".ag-cell.sql-table-column-reference"),
      (cell) => cell.getAttribute("col-id"),
    );
  const formula = button("Формула столбца Итог");
  await act(async () => formula.click());
  expect(activeHeader()).toBe("total");
  expect(activeCells()).toEqual(["total", "total"]);
  expect(referencedCells()).toEqual(["price", "price"]);
  const api = getGridApi(host.querySelector<HTMLElement>(".ag-root-wrapper")!)!;
  await act(async () => api.setColumnsVisible(["price"], false));
  expect(referencedCells()).toEqual([]);
  await act(async () => api.setColumnsVisible(["price"], true));
  expect(referencedCells()).toEqual(["price", "price"]);
  expect(
    host.querySelector('[col-id="price"] .sql-table-column-header.is-referenced'),
  ).not.toBeNull();
  const source = button("Формула столбца Цена");
  await act(async () => source.click());
  expect(activeHeader()).toBe("price");
  expect(activeCells()).toEqual(["price", "price"]);
  expect(referencedCells()).toEqual([]);
  await act(async () => source.click());
  expect(activeHeader()).toBeUndefined();
  expect(activeCells()).toEqual([]);
  expect(referencedCells()).toEqual([]);
  expect(current).toEqual(sqlSpec());
});
it.each([false, true])(
  "edits an existing formula from its header (expanded: %s)",
  async (expanded) => {
    const inspect = vi.fn();
    await act(async () =>
      root.render(
        createElement(Harness, {
          card: true,
          initialSpec: sqlSpec(),
          onInspectSettings: inspect,
        }),
      ),
    );
    if (expanded) {
      await openCardMenu();
      await act(async () => menuItem("Развернуть таблицу")!.click());
    }
    const formula = button("Формула столбца Итог");
    expect(formula).toBeDefined();
    expect(formula.textContent).toBe("ƒ");
    expect(
      formula.closest('[role="columnheader"]')?.getAttribute("col-id"),
    ).toBe("total");
    vi.spyOn(formula, "getBoundingClientRect").mockReturnValue(
      new DOMRect(140, 120, 24, 24),
    );
    formula.focus();
    await act(async () => formula.click());
    const popover = document.querySelector<HTMLElement>(
      '[role="dialog"][aria-label="Редактор формулы"]',
    )!;
    expect(popover).not.toBeNull();
    const placement = popover.closest<HTMLElement>(
      ".sql-table-column-formula-popover",
    )!;
    expect(placement).not.toBeNull();
    expect(placement.style.left).toBe("140px");
    expect(placement.style.top).toBe("150px");
    expect(formula.getAttribute("aria-expanded")).toBe("true");
    expect(button("Формула столбца Цена").getAttribute("aria-expanded")).toBe(
      "false",
    );
    expect(inspect).not.toHaveBeenCalled();
    expect(popover.querySelector("h2")?.textContent).toBe("Итог");
    const expression = popover.querySelector<HTMLTextAreaElement>(
      '[aria-label="SQL-выражение столбца"]',
    )!;
    expect(expression.value).toBe("Цена * 2");
    expect(expression.readOnly).toBe(false);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!
        .set!.call(expression, "Цена * 3");
      expression.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const functions = popover.querySelector<HTMLButtonElement>(
      'button[aria-label="Выбрать функцию"]',
    )!;
    expect(functions).not.toBeNull();
    await act(async () => {
      functions.focus();
      functions.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowDown",
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    const abs = menuItem("ABS")!;
    expect(abs).toBeDefined();
    await act(async () =>
      abs.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, composed: true }),
      ),
    );
    expect(popover.isConnected).toBe(true);
    await act(async () => abs.click());
    expect(expression.value).toBe("ABS(Цена * 3)");
    await act(async () =>
      popover.querySelector<HTMLButtonElement>('[type="submit"]')!.click(),
    );
    expect(current.columns).toHaveLength(2);
    expect(current.columns[1]).toMatchObject({
      id: "total",
      formula: "ABS(Цена * 3)",
    });
    expect(
      document.querySelector('[aria-label="Редактор формулы"]'),
    ).toBeNull();
  },
);
it("starts a new formula from the SQL source column without changing that column", async () => {
  const spec = sqlSpec();
  spec.columns[0].name = 'Цена "нетто"';
  spec.columns[1].formula = '"Цена ""нетто""" * 2';
  await act(async () =>
    root.render(createElement(Harness, { initialSpec: spec })),
  );
  const formula = button('Формула столбца Цена "нетто"');
  expect(formula).toBeDefined();
  await act(async () => formula.click());
  const popover = document.querySelector<HTMLElement>(
    '[role="dialog"][aria-label="Редактор формулы"]',
  )!;
  expect(popover).not.toBeNull();
  const expression = popover.querySelector<HTMLTextAreaElement>(
    '[aria-label="SQL-выражение столбца"]',
  )!;
  expect(expression.value).toBe('"Цена ""нетто"""');
  expect(expression.readOnly).toBe(false);
  await act(async () =>
    popover.querySelector<HTMLButtonElement>('[type="submit"]')!.click(),
  );
  expect(current.columns.slice(0, 2)).toEqual(spec.columns);
  expect(current.columns[2]).toMatchObject({
    name: 'Цена "нетто" (формула)',
    type: "number",
    formula: '"Цена ""нетто"""',
  });
});
it.each(["Формула столбца Итог", "Добавить столбец"])(
  "toggles the popover and keeps its draft after an outside click (%s)",
  async (label) => {
    await act(async () =>
      root.render(createElement(Harness, { initialSpec: sqlSpec() })),
    );
    const trigger = button(label);
    const dialog = () => host.querySelector('[role="dialog"]');
    const expression = () =>
      dialog()?.querySelector<HTMLTextAreaElement>(
        '[aria-label="SQL-выражение столбца"]',
      );
    const pointerDown = (target: EventTarget) =>
      target.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, composed: true }),
      );
    const press = async () => {
      await act(async () => {
        pointerDown(trigger);
        trigger.click();
      });
    };

    await press();
    const input = expression()!;
    expect(input).toBeDefined();
    await act(async () => {
      pointerDown(input);
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!
        .set!.call(input, "Цена * 4");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(expression()?.value).toBe("Цена * 4");
    await press();
    expect(dialog()).toBeNull();
    await press();
    expect(expression()?.value).toBe("Цена * 4");

    await act(async () => pointerDown(host.querySelector(".board-workspace")!));
    expect(dialog()).toBeNull();
    await press();
    expect(expression()?.value).toBe("Цена * 4");
    expect(current.columns).toEqual(sqlSpec().columns);
  },
);
it("shows only the error until a retry returns an empty result", async () => {
  const spec = { ...sqlSpec(), rows: [] };
  const retry = Promise.withResolvers<VisualTableResult>();
  evaluate
    .mockRejectedValueOnce(new Error("Не удалось прочитать данные"))
    .mockReturnValueOnce(retry.promise);
  await act(async () => root.render(createElement(SqlTableView, { spec })));

  const alert = host.querySelector('[role="alert"]')!;
  expect(alert.textContent).toContain("Не удалось прочитать данные");
  expect.soft(host.textContent).not.toContain("Нет строк");
  expect.soft(host.textContent).not.toContain("Загрузка…");

  await act(async () => alert.querySelector("button")!.click());
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.querySelector(".sql-table-grid")?.getAttribute("aria-busy")).toBe(
    "true",
  );
  expect.soft(host.textContent).not.toContain("Нет строк");

  await act(async () =>
    retry.resolve({
      columns: spec.columns,
      rows: [],
      summaries: {},
      sourceRowCount: 0,
      totalRowCount: 0,
      offset: 0,
      limit: 500,
      sql: "SELECT * FROM source",
      parameters: [],
      elapsedMs: 1,
    }),
  );
  expect(host.textContent).toContain("Нет строк");
  expect(host.querySelector(".sql-table-footer")?.textContent).toContain(
    "Строк: 0",
  );

  await act(async () =>
    root.render(createElement(SqlTableView, { spec: sqlSpec() })),
  );
  expect(host.textContent).not.toContain("Нет строк");
});
it("keeps the previous rows visible when a later evaluation fails", async () => {
  const spec = sqlSpec();
  await act(async () => root.render(createElement(SqlTableView, { spec })));
  const cell = '.ag-row[row-index="0"] [col-id="price"]';
  expect(host.querySelector(cell)?.textContent).toBe("10");

  const refresh = Promise.withResolvers<VisualTableResult>();
  evaluate.mockReturnValueOnce(refresh.promise);
  await act(async () =>
    root.render(
      createElement(SqlTableView, {
        spec: { ...spec, sort: { columnId: "price", direction: "desc" } },
      }),
    ),
  );

  expect(host.querySelector(".sql-table-grid")?.getAttribute("aria-busy")).toBe(
    "true",
  );
  expect(host.querySelector(cell)?.textContent).toBe("10");
  await act(async () =>
    refresh.reject(new Error("Не удалось пересчитать таблицу")),
  );
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "Показан последний успешный результат.",
  );
  expect(host.querySelector(cell)?.textContent).toBe("10");
});
it("prevents submitting an invalid numeric filter without changing the grid", async () => {
  await act(async () =>
    root.render(createElement(Harness, { initialSpec: sqlSpec() })),
  );
  await act(async () => button("Фильтры таблицы").click());
  const form = host.querySelector<HTMLFormElement>(".sql-table-filters form")!;
  const operator = form.querySelector<HTMLSelectElement>(
    '[aria-label="Условие фильтра"]',
  )!;
  await act(async () => {
    operator.value = "gt";
    operator.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const submit = form.querySelector<HTMLButtonElement>('[type="submit"]')!;
  const input = form.querySelector<HTMLInputElement>("input")!;
  const fill = async (value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  await fill("дорого");
  expect(submit.disabled).toBe(true);
  await act(async () =>
    form.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    ),
  );
  expect(current.filters).toBeUndefined();
  await fill("3,5");
  expect(submit.disabled).toBe(false);
  await act(async () => submit.click());
  expect(current.filters).toEqual([
    { columnId: "price", op: "gt", value: "3.5" },
  ]);
});

it("edits and pastes into snapshot and manual cells through reversible local overrides", async () => {
  await act(async () =>
    root.render(createElement(Harness, { initialSpec: sqlSpec() })),
  );
  const api = getGridApi(host.querySelector<HTMLElement>(".ag-root-wrapper")!)!;
  await act(async () => api.startEditingCell({ rowIndex: 0, colKey: "price" }));
  expect(api.getEditingCells()).toHaveLength(1);
  await act(async () => api.stopEditing(true));
  const source = host.querySelector('.ag-row[row-index="0"] [col-id="price"]')!;
  expect(source.classList.contains("sql-table-source-cell")).toBe(true);
  await act(async () => api.setFocusedCell(0, "price"));
  const paste = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(paste, "clipboardData", {
    value: { getData: () => "999" },
  });
  await act(async () => source.dispatchEvent(paste));
  expect(current.edits).toEqual([
    {
      rowId: `${sqlSpec().sourceResultSetId}:0`,
      columnId: "price",
      value: "999",
    },
  ]);
  await act(async () => button("Отменить изменение таблицы").click());
  expect(current.edits).toHaveLength(0);
  await act(async () => api.startEditingCell({ rowIndex: 1, colKey: "price" }));
  expect(api.getEditingCells()).toHaveLength(1);
  await act(async () => api.stopEditing(true));
  await act(async () => api.setFocusedCell(1, "price"));
  const localPaste = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(localPaste, "clipboardData", {
    value: { getData: () => "40" },
  });
  await act(async () =>
    host.querySelector(".board-sql-table")!.dispatchEvent(localPaste),
  );
  expect(current.edits).toContainEqual({
    rowId: "manual",
    columnId: "price",
    value: "40",
  });
});
it("keeps layout settings and in-place editing on the same grid across cell and appearance changes", async () => {
  const layout: TableSpec = {
    version: 1,
    sourceSchema: "test",
    columns: {
      price: { suffix: " ₽", display: "bar" },
      total: { hidden: true },
    },
    frozenColumns: 1,
    wrap: true,
    density: "comfortable",
  };
  const render = (settings: TableSpec) =>
    act(async () =>
      root.render(
        createElement(Harness, { initialSpec: sqlSpec(), layout: settings }),
      ),
    );
  await render(layout);
  const wrapper = host.querySelector<HTMLElement>(".ag-root-wrapper")!;
  const api = getGridApi(wrapper)!;
  expect(api.getAllDisplayedColumns().map((c) => c.getColId())).toEqual([
    "price",
  ]);
  expect(api.getColumn("price")?.getPinned()).toBe("left");
  expect(api.getColumn("price")?.getColDef().wrapText).toBe(true);
  expect(api.getGridOption("rowHeight")).toBe(38);
  expect(
    host.querySelector('.ag-row[row-index="0"] [col-id="price"]')?.textContent,
  ).toBe("10 ₽");
  expect(evaluate.mock.lastCall?.[0].rangeColumns).toEqual(["price"]);
  await act(async () => api.setFocusedCell(0, "price"));
  const paste = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(paste, "clipboardData", {
    value: { getData: () => "41" },
  });
  await act(async () =>
    host.querySelector(".board-sql-table")!.dispatchEvent(paste),
  );
  await render({
    ...layout,
    columns: { price: { prefix: "≈ " } },
    frozenColumns: 0,
  });
  expect(host.querySelector(".ag-root-wrapper")).toBe(wrapper);
  expect(api.getAllDisplayedColumns().map((c) => c.getColId())).toEqual([
    "price",
    "total",
  ]);
  expect(api.getColumn("price")?.getPinned()).toBeNull();
  expect(current.edits[0]).toMatchObject({ value: "41" });
  await act(async () => api.startEditingCell({ rowIndex: 0, colKey: "price" }));
  expect(api.getEditingCells()).toHaveLength(1);
});
it("updates heading and row typography independently without replacing the grid or column alignment", async () => {
  const render = (appearance?: TableSpec["appearance"]) =>
    act(async () =>
      root.render(createElement(Harness, {
        initialSpec: sqlSpec(),
        layout: {
          version: 1,
          sourceSchema: "test",
          columns: { price: { align: "right" } },
          appearance,
        },
      })),
    );
  await render();
  const table = host.querySelector<HTMLElement>(".board-sql-table")!;
  const wrapper = table.querySelector<HTMLElement>(".ag-root-wrapper")!;
  const api = getGridApi(wrapper)!;
  const header = () => table.querySelector<HTMLElement>('[data-column-name="price"]')!;
  expect(header().style.textAlign).toBe("right");
  await render({
    headerAlign: "center",
    headerFontFamily: "serif",
    headerFontSize: 30,
    rowAlign: "left",
    rowFontFamily: "mono",
    rowFontSize: 20,
  });
  expect(table.querySelector(".ag-root-wrapper")).toBe(wrapper);
  expect(header().style.textAlign).toBe("center");
  expect(table.style.getPropertyValue("--table-header-font-family")).toContain("Georgia");
  expect(table.style.getPropertyValue("--table-row-font-family")).toContain("JetBrains Mono");
  expect(api.getGridOption("headerHeight")).toBe(52);
  expect(api.getGridOption("rowHeight")).toBe(38);
  expect(table.style.getPropertyValue("--table-row-align")).toBe("left");
  const cell = table.querySelector<HTMLElement>('.ag-row[row-index="0"] [col-id="price"]')!;
  expect(cell.style.textAlign).toBe("right");
  await render();
  expect(header().style.textAlign).toBe("right");
  expect(api.getGridOption("headerHeight")).toBe(36);
  expect(api.getGridOption("rowHeight")).toBe(30);
  expect(table.style.getPropertyValue("--table-row-align")).toBe("");
});
it("adds a local row after a SQL snapshot using edge controls and supports undo", async () => {
  await act(async () =>
    root.render(createElement(Harness, { initialSpec: sqlSpec() })),
  );
  expect(
    button("Добавить строку").closest(".sql-table-add-row"),
  ).not.toBeNull();
  expect(
    button("Добавить столбец").closest(".sql-table-add-column"),
  ).not.toBeNull();
  expect(button("Добавить столбец").closest(".sql-table-toolbar")).toBeNull();
  await act(async () => button("Добавить строку").click());
  expect(current.rows).toHaveLength(2);
  expect(current.sourceResultSetId).toBe(sqlSpec().sourceResultSetId);
  await act(async () => button("Отменить изменение таблицы").click());
  expect(current.rows).toHaveLength(1);
});

it("reveals a new row after a filtered paginated SQL snapshot and undo restores the view", async () => {
  evaluate.mockImplementation(
    async ({
      table,
      offset = 0,
    }: {
      table: VisualTableSpec;
      offset?: number;
    }) => {
      const snapshot = Array.from({ length: 501 }, (_, i) => ({
        id: `${table.sourceResultSetId}:${i}`,
        values: { price: String(i) },
      }));
      const all = [...snapshot, ...(table.rows ?? [])];
      const visible = table.filters?.length ? snapshot.slice(0, 1) : all;
      return {
        columns: table.columns,
        rows: visible.slice(offset, offset + 500),
        summaries: {},
        sourceRowCount: all.length,
        totalRowCount: visible.length,
        offset,
        limit: 500,
        sql: "SELECT * FROM source",
        parameters: [],
        elapsedMs: 1,
      };
    },
  );
  const original = {
    ...sqlSpec(),
    filters: [{ columnId: "price", op: "gt" as const, value: "100" }],
    sort: { columnId: "price", direction: "desc" as const },
  };
  await act(async () =>
    root.render(createElement(Harness, { card: true, initialSpec: original })),
  );
  await act(async () => button("Добавить строку").click());
  const api = getGridApi(host.querySelector<HTMLElement>(".ag-root-wrapper")!)!;
  expect(current.rows).toHaveLength(2);
  expect(current.filters).toBeUndefined();
  expect(current.sort).toBeUndefined();
  expect(evaluate.mock.calls.at(-1)![0].offset).toBe(500);
  expect(
    api.getDisplayedRowAtIndex(api.getFocusedCell()!.rowIndex)?.data?.id,
  ).toBe(current.rows!.at(-1)!.id);
  expect(host.textContent).toContain("Фильтры и сортировка сняты");
  expect(host.querySelector(".sql-table-footer")?.textContent).not.toContain(
    "Строк:",
  );
  expect(button("Предыдущие строки").disabled).toBe(false);
  expect(button("Следующие строки").disabled).toBe(true);
  await act(async () => api.stopEditing(true));
  await act(async () => button("Предыдущие строки").click());
  expect(evaluate.mock.calls.at(-1)![0].offset).toBe(0);
  await openCardMenu();
  await act(async () => menuItem("Развернуть таблицу")!.click());
  expect(host.querySelector(".sql-table-footer")?.textContent).toContain(
    "Строк: 503",
  );
  await act(async () => button("Следующие строки").click());
  expect(evaluate.mock.calls.at(-1)![0].offset).toBe(500);
  await act(async () => button("Вернуться на доску").click());
  await openCardMenu();
  await act(async () => menuItem("Отменить изменение таблицы")!.click());
  expect(current.rows).toHaveLength(1);
  expect(current.filters).toEqual(original.filters);
  expect(current.sort).toEqual(original.sort);
  expect(host.querySelector(".sql-table-footer")).toBeNull();
});
