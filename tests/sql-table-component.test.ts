// @vitest-environment jsdom
import { act, createElement, useContext, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getGridApi } from "ag-grid-community";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  createEmptyVisualTable,
  createResultVisualTable,
  type VisualTableResult,
  type VisualTableSpec,
} from "../src/shared/visual-table";
import type { TableColumnOptions, TableSpec } from "../src/shared/tableTypes";
import { visualTableLayout } from "../src/shared/board-table-layout";
import {
  minimumColumnWidth,
  preferredColumnWidth,
} from "../src/client/board/board-table-column-sizing";
import SqlTableView from "../src/client/board/SqlTableView";
import { SlideTableContext } from "../src/client/board/slide-table-context";
import { presentationTableStyle } from "../src/client/board/presentation-table-style";
import BoardCardMenu from "../src/client/board/BoardCardMenu";
import { BoardActions } from "../src/client/board/ArtifactNode";
import { NotifyContext } from "../src/client/notifications";
import { chooseSelectOption } from "./helpers/select";

const evaluate = vi.hoisted(() => vi.fn());
const notify = vi.fn();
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
const tableWithHeadings = (): VisualTableSpec => ({ ...createEmptyVisualTable(), headerRow: true });
const tableWithRows = (count: number): VisualTableSpec => ({
  ...createEmptyVisualTable(),
  rows: Array.from({ length: count }, (_, i) => ({ id: "row-" + i, values: {} })),
});
function Harness({
  editable = true,
  formattingActive = false,
  onKeyDown,
  initialSpec,
  layout,
  onInspectSettings,
  onColumnOptionsChange,
  card = false,
  allowReaderSort = false,
  presentationBackground,
}: {
  editable?: boolean;
  formattingActive?: boolean;
  onKeyDown?: () => void;
  initialSpec?: VisualTableSpec;
  layout?: TableSpec;
  onInspectSettings?: (section: "columns" | "data", columnId?: string) => void;
  onColumnOptionsChange?: (id: string, patch: Partial<TableColumnOptions>) => void;
  card?: boolean;
  allowReaderSort?: boolean;
  presentationBackground?: string;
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
    onColumnOptionsChange,
    editable,
    formattingActive,
    allowReaderSort,
    presentationBackground,
    onChange: setTable,
  });
  const content = card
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
    : view;
  return createElement(
    "div",
    { onKeyDown, className: "board-workspace" },
    createElement(NotifyContext.Provider, { value: notify },
      createElement("div", { className: "board-canvas" }, content)),
  );
}
beforeEach(() => {
  notify.mockClear();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  if (!globalThis.CSS?.escape) {
    vi.stubGlobal("CSS", {
      ...globalThis.CSS,
      escape: (id: string) => id.replace(/[^\w-]/g, (char) => "\\" + char),
    });
  }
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
  Reflect.deleteProperty(navigator, "clipboard");
  vi.unstubAllGlobals();
});
const button = (label: string) =>
  Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(
    (b) => b.getAttribute("aria-label") === label || b.title === label,
  )!;
const inspectColumn = (trigger: HTMLElement) =>
  trigger.dispatchEvent(
    new MouseEvent("click", { bubbles: true, altKey: true }),
  );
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
async function openCardSubmenu(label: string, child: string) {
  await openCardMenu();
  await act(async () =>
    menuItem(label)!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }),
    ),
  );
  await vi.waitFor(() => expect(menuItem(child)).toBeDefined());
}
function openCardColumnTypes() {
  return openCardSubmenu("Добавить столбец", "Текст");
}
function showFormattingLayer(grid: Element) {
  // The type menu closes if its toolbar leaves the canvas. jsdom has no layout.
  const layer = host.querySelector<HTMLElement>(".table-format-layer")!;
  vi.spyOn(layer, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 900, 600),
  );
  vi.spyOn(grid.querySelector(".sql-table-grid")!, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(100, 100, 600, 300));
  return layer;
}
async function selectManualColumn(
  column: VisualTableSpec["columns"][number],
  grid: Element = host,
) {
  const layer = showFormattingLayer(grid);
  const cell = grid.querySelector<HTMLElement>(
    `.ag-row[row-index="0"] .ag-cell[col-id="${column.id}"]`,
  )!;
  await act(async () => cell.click());
  const trigger = button(`Тип столбца ${column.name}`);
  expect(layer.style.visibility).not.toBe("hidden");
  expect(layer.querySelector(".table-format-bar")?.contains(trigger)).toBe(true);
  return trigger;
}
function columnTypeMenu() {
  return vi.waitFor(() => {
    const menu = host.querySelector<HTMLElement>(
      '[role="menu"][aria-label^="Тип столбца "]',
    );
    expect(menu).not.toBeNull();
    return menu!;
  });
}
function enterFormula(input: HTMLTextAreaElement, value: string) {
  Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    "value",
  )!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}
async function openNewColumnMenu(
  trigger: HTMLElement = button("Добавить столбец"),
) {
  const before = current;
  await act(async () => trigger.click());
  const menu = host.querySelector<HTMLElement>(
    '[role="menu"][aria-label="Тип нового столбца"]',
  );
  expect(menu).not.toBeNull();
  expect(host.querySelector('[role="dialog"], .sql-column-editor')).toBeNull();
  expect(current).toEqual(before);
  return menu!;
}
const manualTypes = {
  Текст: "text",
  Число: "number",
  "Да / нет": "boolean",
} as const;
async function addEmptyColumn(
  label: keyof typeof manualTypes,
  trigger?: HTMLElement,
) {
  const before = current;
  const menu = await openNewColumnMenu(trigger);
  await act(async () => menuItem(label)!.click());
  expect(menu.isConnected).toBe(false);
  const added = current.columns.at(-1)!;
  expect(current.columns.slice(0, -1)).toEqual(before.columns);
  expect(added).toMatchObject({
    id: expect.any(String),
    name: `Столбец ${before.columns.length + 1}`,
    type: manualTypes[label],
  });
  expect(added.formula).toBeUndefined();
  expect(added.sourceColumnId).toBeUndefined();
  expect(current.rows).toEqual(before.rows);
  expect(current.edits).toEqual(before.edits);
  return added;
}
async function cancelFormula(editor: Element) {
  const cancel = [...editor.querySelectorAll("button")].find(
    (item) => item.textContent === "Отмена",
  )!;
  await act(async () => cancel.click());
  expect(editor.isConnected).toBe(false);
}

it("puts compact table commands in the card menu and restores the card after expanding", async () => {
  await act(async () => root.render(createElement(Harness, { card: true, initialSpec: tableWithHeadings() })));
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
  expect(menuItem("Ещё")).toBeDefined();
  expect(menuItem("Строки и столбцы")).toBeUndefined();
  expect(menuItem("Добавить строку")).toBeDefined();
  expect(menuItem("Добавить столбец")).toBeDefined();
  expect(menuItem("Отменить изменение таблицы")).toBeUndefined();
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

it("reports a Markdown copy error outside the board card and retries silently", async () => {
  const writeText = vi
    .fn()
    .mockRejectedValueOnce(new Error("denied"))
    .mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  await act(async () => root.render(createElement(Harness, { card: true })));
  async function copy() {
    const label = "Скопировать таблицу в Markdown";
    await openCardSubmenu("Ещё", label);
    await act(async () => menuItem(label)!.click());
  }
  await copy();
  expect(notify).toHaveBeenCalledWith("Не удалось скопировать таблицу", "error");
  expect(host.textContent).not.toContain("Не удалось скопировать таблицу");
  await copy();
  expect(writeText).toHaveBeenCalledTimes(2);
  expect(writeText).toHaveBeenLastCalledWith(
    expect.stringMatching(/^\|  \|  \|  \|\n/),
  );
  expect(notify).toHaveBeenCalledOnce();
});

it.each([false, true])("inserts between rows and columns on a board (expanded %s)", async (expanded) => {
  await act(async () => root.render(createElement(Harness, { card: true })));
  if (expanded) {
    await openCardMenu();
    await act(async () => menuItem("Развернуть таблицу")!.click());
  } else {
    expect(host.querySelector(".sql-table-edge-action")).toBeNull();
  }
  const { rows, columns } = current;
  const frame = host.querySelector<HTMLElement>(".sql-table-grid-frame")!;
  const row = frame.querySelector<HTMLElement>('.ag-row[row-index="0"]')!;
  vi.spyOn(frame, "getBoundingClientRect").mockReturnValue(
    new DOMRect(100, 50, 360, 240),
  );
  vi.spyOn(row, "getBoundingClientRect").mockReturnValue(
    new DOMRect(100, 80, 360, 30),
  );
  const hover = (target: HTMLElement, clientX: number, clientY: number) =>
    act(async () => {
      target.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          pointerType: "mouse",
          clientX,
          clientY,
        }),
      );
    });
  await hover(row, 200, 109);
  expect(button("Вставить строку")).toBeUndefined();
  await hover(row, 108, 109);
  await act(async () => button("Вставить строку").click());
  expect(current.rows).toEqual([
    rows![0],
    { id: expect.any(String), values: {} },
    ...rows!.slice(1),
  ]);
  const header = frame.querySelector<HTMLElement>(
    `.ag-header-cell[col-id="${columns[0].id}"]`,
  )!;
  vi.spyOn(header, "getBoundingClientRect").mockReturnValue(
    new DOMRect(100, 50, 120, 30),
  );
  await hover(header, 160, 64);
  expect(button("Вставить столбец")).toBeUndefined();
  await hover(header, 219, 64);
  const insertColumn = button("Вставить столбец");
  expect(insertColumn).toBeDefined();
  await openNewColumnMenu(insertColumn);
  await act(async () => menuItem("Текст")!.click());
  expect(current.columns).toEqual([
    columns[0],
    expect.objectContaining({ type: "text", name: "Столбец 4" }),
    ...columns.slice(1),
  ]);
});

it("deletes a manual column from its header and protects SQL source columns", async () => {
  const initialSpec = sqlSpec();
  initialSpec.columns.unshift({ id: "extra", name: "Скидка", type: "number" });
  await act(async () =>
    root.render(createElement(Harness, { card: true, formattingActive: true, initialSpec })),
  );
  const header = (id: string) =>
    host.querySelector<HTMLElement>(`.ag-header-cell[col-id="${id}"]`)!;
  await openCardMenu(header("extra"));
  expect(menuItem("Настройки столбца")).toBeDefined();
  expect(menuItem("Удалить блок")).toBeUndefined();
  await act(async () => menuItem("Удалить столбец")!.click());
  expect(current.columns).toEqual(initialSpec.columns.slice(1));
  await vi.waitFor(() => expect(header("price")).not.toBeNull());
  await openCardMenu(header("price"));
  expect(menuItem("Настройки столбца")).toBeDefined();
  expect(menuItem("Удалить столбец")).toBeUndefined();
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
  const grid = getGridApi(
    host.querySelector<HTMLElement>(".ag-root-wrapper")!,
  )!;
  expect(grid.getPinnedBottomRow(0)?.data?.values[column.id]).toBe("12");
  expect(host.querySelector(".sql-table-footer")).toBeNull();
});
it("renames a column in place, rewrites formulas and preserves the grid without opening settings", async () => {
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
  const wrapper = host.querySelector(".ag-root-wrapper");
  const rename = async (label: string, value: string, key?: string) => {
    await act(async () => button(`Переименовать столбец ${label}`).click());
    const input = host.querySelector<HTMLSpanElement>(".table-column-rename")!;
    expect(document.activeElement).toBe(input);
    expect(input.textContent).toBe(label);
    expect(input.closest("button")).toBe(button(`Переименовать столбец ${label}`));
    expect(input.getAttribute("contenteditable")).toBe("plaintext-only");
    expect(document.getSelection()?.isCollapsed).toBe(true);
    expect(host.querySelector(".sql-table-column-title input")).toBeNull();
    await act(async () => {
      input.textContent = value;
      if (key)
        input.dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true }),
        );
      else input.blur();
    });
    expect(input.hasAttribute("contenteditable")).toBe(false);
    expect(input.textContent).toBe(key === "Escape" || !value.trim() ? label : value.trim());
  };
  await rename("Цена", "Отмена", "Escape");
  await rename("Цена", "  ", "Enter");
  await rename("Цена", "  Стоимость  ", "Enter");
  expect(current.columns[0].name).toBe("Стоимость");
  expect(current.columns[1].formula).toContain("Стоимость");
  await rename("Итог", "Сумма");
  expect(current.columns[1].name).toBe("Сумма");
  expect(inspect).not.toHaveBeenCalled();
  expect(host.querySelector(".sql-column-editor")).toBeNull();
  expect(host.querySelector(".ag-root-wrapper")).toBe(wrapper);
  expect(current.sort).toBeUndefined();
  await openCardMenu();
  await act(async () => menuItem("Отменить изменение таблицы")!.click());
  expect(current.columns[1].name).toBe("Итог");
});
it("keeps the click position and the caption draft when header alignment changes", async () => {
  const key = vi.fn();
  const render = (layout?: TableSpec) => root.render(
    createElement(Harness, { initialSpec: sqlSpec(), onKeyDown: key, layout }),
  );
  await act(async () => render());
  const title = button("Переименовать столбец Цена");
  const caption = title.querySelector("span")!;
  const hit = vi.fn(() => ({ offsetNode: caption.firstChild, offset: 2 }));
  const original = Object.getOwnPropertyDescriptor(document, "caretPositionFromPoint");
  Object.defineProperty(document, "caretPositionFromPoint", { configurable: true, value: hit });
  try {
    await act(async () => {
      title.dispatchEvent(new MouseEvent("click", {
        bubbles: true, detail: 1, clientX: 28, clientY: 10,
      }));
    });
  } finally {
    if (original) Object.defineProperty(document, "caretPositionFromPoint", original);
    else Reflect.deleteProperty(document, "caretPositionFromPoint");
  }
  expect(hit).toHaveBeenCalledWith(28, 10);
  expect(document.getSelection()?.focusOffset).toBe(2);
  expect(document.getSelection()?.isCollapsed).toBe(true);
  await act(async () => {
    caption.textContent = "Цена\nза штуку";
    caption.dispatchEvent(new InputEvent("input", { bubbles: true }));
    caption.dispatchEvent(new KeyboardEvent("keydown", {
      key: "Enter", isComposing: true, bubbles: true,
    }));
    render({ version: 1, sourceSchema: "", appearance: { headerAlign: "center" } });
  });
  expect(key).not.toHaveBeenCalled();
  expect(current.columns[0].name).toBe("Цена");
  expect(caption.closest(".is-center-aligned")).not.toBeNull();
  expect(document.activeElement).toBe(caption);
  expect(caption.textContent).toBe("Цена за штуку");
  await act(async () => {
    caption.textContent = "я".repeat(205);
    caption.dispatchEvent(new InputEvent("input", { bubbles: true }));
    expect(caption.textContent).toHaveLength(200);
    caption.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(document.activeElement).toBe(title);
  expect(caption.textContent).toBe("Цена");
});
it("keeps the manual type picker in the formatting toolbar when editing becomes available", async () => {
  const render = (editable: boolean) =>
    act(async () =>
      root.render(
        createElement(Harness, {
          card: true,
          editable,
          formattingActive: true,
          allowReaderSort: true,
        }),
      ),
    );
  await render(false);
  const grid = host.querySelector(".ag-root-wrapper");
  const name = current.columns[0].name;
  expect(host.querySelector(".sql-table-column-name")?.tagName).toBe("SPAN");
  expect(host.querySelector(".sql-table-column-formula")).toBeNull();
  await render(true);
  expect(host.querySelector(".ag-root-wrapper")).toBe(grid);
  expect(host.querySelector(".sql-table-column-name")?.tagName).toBe("BUTTON");
  expect(button(`Тип столбца ${name}`)).toBeUndefined();
  expect(button(`Сортировка: ${name}`)).toBeUndefined();
  showFormattingLayer(host);
  await act(async () => button(`Переименовать столбец ${name}`).click());
  expect(button(`Тип столбца ${name}`).closest(".table-format-bar")).not.toBeNull();
  const input = host.querySelector<HTMLSpanElement>(".table-column-rename")!;
  await act(async () => {
    input.textContent = "Переименован";
    input.blur();
  });
  expect(current.columns[0].name).toBe("Переименован");
  expect(button("Тип столбца Переименован")).toBeDefined();
  await render(false);
  expect(host.querySelector(".table-format-bar")).toBeNull();
  expect(host.querySelector(".sql-table-column-name")?.tagName).toBe("SPAN");
  expect(host.querySelector(".sql-table-column-formula")).toBeNull();
});
async function hoverTableGrips() {
  showFormattingLayer(host);
  const cell = host.querySelector<HTMLElement>(
    `.ag-row[row-index="0"] .ag-cell[col-id="${current.columns[1].id}"]`,
  )!;
  vi.spyOn(host.querySelector(".ag-header")!, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(100, 100, 600, 30));
  // AG Grid virtualizes the third column in jsdom. Both drag endpoints
  // must be present, but only rendered headers have screen coordinates.
  const headers = host.querySelectorAll(".ag-header-cell[col-id]");
  const mounted = Array.from(headers, header => header.getAttribute("col-id"));
  expect(mounted).toEqual(expect.arrayContaining(current.columns.slice(0, 2).map(({ id }) => id)));
  headers.forEach((header) => {
    const index = current.columns.findIndex(({ id }) => id === header.getAttribute("col-id"));
    vi.spyOn(header, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(100 + index * 200, 100, 200, 30));
  });
  host.querySelectorAll(".ag-row[row-index]").forEach((row) => {
    const y = 130 + Number(row.getAttribute("row-index")) * 30;
    vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(100, y, 600, 30));
  });
  const viewport = host.querySelector(".ag-grid-viewport");
  if (viewport) {
    vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue(
      new DOMRect(100, 130, 600, 270),
    );
  }
  await act(async () => {
    cell.dispatchEvent(
      new PointerEvent("pointermove", {
        bubbles: true,
        pointerType: "mouse",
        clientX: 400,
        clientY: 145,
      }),
    );
  });
}
function tablePointer(type: string, clientX: number, clientY: number, shiftKey = false) {
  return new PointerEvent(type, {
    bubbles: true, cancelable: true, pointerId: 7, isPrimary: true,
    pointerType: "mouse", button: 0, buttons: type === "pointerup" ? 0 : 1,
    clientX, clientY, shiftKey,
  });
}
it.each([false, true])("formats the entire card before selecting an individual cell (slide=%s)", async slide => {
  const initialSpec = tableWithRows(3);
  const value = slide ? {
    editor: true, start: 0, style: presentationTableStyle(undefined, undefined, "#ffffff"), report: vi.fn(),
  } : null;
  await act(async () => root.render(createElement(SlideTableContext.Provider, { value },
    createElement(Harness, { initialSpec, card: true, formattingActive: true, presentationBackground: slide ? "#ffffff" : undefined }),
  )));
  showFormattingLayer(host);
  const cell = (row: number, col: number) => host.querySelector<HTMLElement>(
    `.ag-row[row-index="${row}"] .ag-cell[col-id="${initialSpec.columns[col].id}"]`,
  )!;
  const heading = () => host.querySelector<HTMLElement>(".sql-table-column-name")!;
  const tableBar = () => host.querySelector('[aria-label="Форматирование таблицы"]');
  expect(tableBar()).not.toBeNull();
  expect(tableBar()?.querySelector('[aria-label="Прокрутка таблицы"]')?.getAttribute("aria-pressed")).toBe("false");
  expect(button("Строка заголовков")).toBeUndefined();
  expect(button("Сбросить форматирование").disabled).toBe(true);
  expect(host.querySelector('button[aria-label^="Тип столбца "]')).toBeNull();
  await act(async () => button("Курсив").click());
  expect(current.formatting).toEqual([{ target: { kind: "table" }, style: { italic: true } }]);
  expect(heading().style.fontStyle).toBe("italic");
  expect(cell(0, 0).style.fontStyle).toBe("italic");
  expect(cell(2, 1).style.fontStyle).toBe("italic");
  await act(async () => cell(0, 0).click());
  expect(tableBar()).toBeNull();
  expect(button("Прокрутка таблицы")).toBeUndefined();
  expect(button("Строка заголовков")).toBeUndefined();
  expect(button("Курсив").getAttribute("aria-pressed")).toBe("true");
  expect(button("Сбросить форматирование").disabled).toBe(true);
  await act(async () => button("Курсив").click());
  expect(cell(0, 0).style.fontStyle).toBe("");
  expect(cell(2, 1).style.fontStyle).toBe("italic");
  await act(async () => button("Сбросить форматирование").click());
  expect(cell(0, 0).style.fontStyle).toBe("italic");
  await act(async () => host.querySelector(".sql-table-grid")!.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
  ));
  expect(tableBar()).not.toBeNull();
  await act(async () => button("Сбросить форматирование").click());
  expect(current.formatting).toBeUndefined();
  expect(heading().style.fontStyle).toBe("");
  expect(cell(2, 1).style.fontStyle).toBe("");
});
it.each([false, true])("keeps headings for older tables without a saved choice and toggles them without recalculating (slide=%s)", async slide => {
  const initialSpec = createEmptyVisualTable();
  delete initialSpec.headerRow;
  for (const column of initialSpec.columns) delete column.autoName;
  const names = initialSpec.columns.map(column => column.name);
  const layout = visualTableLayout(initialSpec);
  const appearance = {
    headerFontFamily: "serif", headerFontSize: 30,
    rowFontFamily: "mono", rowFontSize: 20,
  } as const;
  if (!slide) layout.appearance = appearance;
  const value = slide ? {
    editor: true, start: 0, style: presentationTableStyle(appearance, undefined, "#ffffff"), report: vi.fn(),
  } : null;
  await act(async () => root.render(createElement(SlideTableContext.Provider, { value },
    createElement(Harness, { initialSpec, layout, card: true, formattingActive: true, presentationBackground: slide ? "#ffffff" : undefined }),
  )));
  await hoverTableGrips();
  const calls = evaluate.mock.calls.length;
  const header = () => host.querySelector<HTMLElement>(".ag-header-cell[col-id]")!;
  const toggle = () => host.querySelector<HTMLButtonElement>('.table-format-bar [aria-label="Строка заголовков"]')!;
  const check = (enabled: boolean) => {
    const table = host.querySelector<HTMLElement>(".board-sql-table")!;
    const api = getGridApi(table.querySelector<HTMLElement>(".ag-root-wrapper")!)!;
    expect(toggle().getAttribute("aria-pressed")).toBe(String(enabled));
    expect(button("Прокрутка таблицы")).toBeUndefined();
    expect(table.hasAttribute("data-plain-first-row")).toBe(!enabled);
    expect(table.style.getPropertyValue("--table-header-font-family")).toContain(enabled ? "Georgia" : "JetBrains Mono");
    expect(table.style.getPropertyValue("--table-header-font-size")).toBe(enabled ? "30px" : "20px");
    expect(api.getGridOption("headerHeight")).toBe(enabled ? 52 : 38);
    expect(table.querySelector<HTMLElement>(".sql-table-grid")!.dataset.plainFirstRowHeight)
      .toBe(enabled ? undefined : "38");
    expect(header().querySelector(".sql-table-column-name")?.textContent).toBe(names[0]);
    expect(!!header().querySelector(".sql-table-column-sort")).toBe(enabled);
    expect(header().hasAttribute("aria-sort")).toBe(enabled);
    expect(table.classList.contains("board-table-draggable-grid")).toBe(enabled);
    expect(current.columns.map(column => column.name)).toEqual(names);
    expect(evaluate.mock.calls).toHaveLength(calls);
  };
  await act(async () => header().click());
  expect(current.headerRow).toBeUndefined();
  check(true);
  await act(async () => toggle().click());
  expect(current.headerRow).toBe(false);
  check(false);
  await act(async () => header().dispatchEvent(new PointerEvent("pointermove", {
    bubbles: true, pointerType: "mouse", clientX: 200, clientY: 115,
  })));
  await act(async () => button("Форматировать строку").click());
  expect(host.querySelector('[aria-label="Форматирование строки"]')).not.toBeNull();
  check(false);
  await act(async () => toggle().click());
  expect(current.headerRow).toBe(true);
  check(true);
});
it("edits an automatic heading from an empty draft and restores the hint on cancel or undo", async () => {
  const initialSpec = tableWithHeadings();
  const [first, second] = initialSpec.columns;
  delete second.autoName;
  await act(async () => root.render(createElement(Harness, { initialSpec, formattingActive: true })));
  const name = button(`Переименовать столбец ${first.name}`);
  const caption = name.querySelector("span")!;
  expect(caption.dataset.placeholder).toBe(first.name);
  expect(button(`Переименовать столбец ${second.name}`).querySelector("[data-placeholder]")).toBeNull();
  await act(async () => name.click());
  expect(caption.textContent).toBe("");
  expect(document.activeElement).toBe(caption);
  await pressTableKey("Enter");
  expect(current).toBe(initialSpec);
  expect(caption.textContent).toBe(first.name);
  await pressTableKey("Г", { shiftKey: true });
  expect(caption.textContent).toBe("Г");
  await pressTableKey("Escape");
  expect(current).toBe(initialSpec);
  expect(caption.textContent).toBe(first.name);
  await act(async () => name.click());
  // Even an explicitly typed default-looking name is now user content.
  await act(async () => { caption.textContent = first.name; caption.blur(); });
  expect(current.columns[0].autoName).toBeUndefined();
  expect(caption.dataset.placeholder).toBeUndefined();
  await act(async () => button("Отменить изменение таблицы").click());
  expect(caption.dataset.placeholder).toBe(first.name);
  await act(async () => name.click());
  await act(async () => { caption.textContent = "Город"; });
  await pressTableKey("Enter");
  expect(caption.textContent).toBe("Город");
  expect(caption.dataset.placeholder).toBeUndefined();
  expect(current.columns[0].name).toBe("Город");
});
async function selectNamedManualHeading() {
  const initialSpec = tableWithHeadings();
  const column = initialSpec.columns[1];
  column.name = "Город";
  delete column.autoName;
  initialSpec.rows![0].values[column.id] = "Казань";
  await focusBoardTableCell(initialSpec, 0, 1);
  await pressTableKey("ArrowUp");
  expect(host.querySelector('.table-format-outline[data-selection="headerCell"]')).not.toBeNull();
  const caption = () => host.querySelector<HTMLSpanElement>(
    `.ag-header-cell[col-id="${column.id}"] .sql-table-column-name span`,
  )!;
  expect(caption().textContent).toBe("Город");
  expect(caption().hasAttribute("data-placeholder")).toBe(false);
  return { initialSpec, caption };
}

function expectManualHeadingHint(initialSpec: VisualTableSpec, caption: HTMLSpanElement) {
  const [first, second, third] = initialSpec.columns;
  expect(current).toEqual({
    ...initialSpec,
    columns: [first, { ...second, name: "Столбец 2", autoName: true }, third],
  });
  expect(caption.matches("span[data-placeholder]")).toBe(true);
  expect(caption.dataset.placeholder).toBe("Столбец 2");
  expect(dataCell(0, 1).textContent).toBe("Казань");
}

it.each(["Enter", "blur", "Escape"])("restores the manual heading hint only when an empty draft is committed (%s)", async finish => {
  const { initialSpec, caption } = await selectNamedManualHeading();
  await act(async () => button("Переименовать столбец Город").click());
  const editor = caption();
  expect(document.activeElement).toBe(editor);
  await act(async () => {
    editor.replaceChildren(document.createElement("br"));
    editor.dispatchEvent(new InputEvent("input", { bubbles: true }));
  });
  expect(editor.dataset.emptyName).toBe("Столбец 2");
  expect(editor.matches(":empty")).toBe(true);
  expect(current).toBe(initialSpec);
  if (finish === "blur") await act(async () => editor.blur());
  else await pressTableKey(finish);
  expect(caption().hasAttribute("contenteditable")).toBe(false);
  expect(caption().hasAttribute("data-empty-name")).toBe(false);
  if (finish === "Escape") {
    expect(current).toBe(initialSpec);
    expect(caption().textContent).toBe("Город");
    expect(caption().hasAttribute("data-placeholder")).toBe(false);
  } else expectManualHeadingHint(initialSpec, caption());
});

it.each(["Delete", "Backspace"])("clears only the selected manual heading with %s and restores the name on undo", async key => {
  const { initialSpec, caption } = await selectNamedManualHeading();
  expect((await pressTableKey(key)).defaultPrevented).toBe(true);
  expectManualHeadingHint(initialSpec, caption());
  await pressTableKey("z", { ctrlKey: true });
  expect(current).toEqual(initialSpec);
  expect(caption().textContent).toBe("Город");
  expect(caption().hasAttribute("data-placeholder")).toBe(false);
});

it("clears a selected heading row without deleting the row or touching the body", async () => {
  const { initialSpec, caption } = await selectNamedManualHeading();
  await pressTableKey("ArrowRight", { metaKey: true, shiftKey: true });
  await pressTableKey("Delete");
  expectManualHeadingHint(initialSpec, caption());
  await pressTableKey("Delete");
  expectManualHeadingHint(initialSpec, caption());
  expect(notify).not.toHaveBeenCalled();
});

it("clears sorting when disabling headings and selects a caption before editing it", async () => {
  const initialSpec = tableWithHeadings();
  const [column] = initialSpec.columns;
  initialSpec.sort = { columnId: column.id, direction: "desc" };
  await act(async () => root.render(createElement(Harness, { initialSpec, card: true, formattingActive: true })));
  await hoverTableGrips();
  const header = host.querySelector<HTMLElement>(".ag-header-cell[col-id]")!;
  await act(async () => header.click());
  await act(async () => button("Строка заголовков").click());
  expect(current.sort).toBeUndefined();
  expect(header.querySelector(".sql-table-column-action")).toBeNull();
  const name = header.querySelector<HTMLElement>(".sql-table-column-name")!;
  await act(async () => name.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })));
  expect(header.querySelector("[contenteditable]")).toBeNull();
  expect(host.querySelector('[aria-label="Форматирование ячейки"]')).not.toBeNull();
  expect(button("Строка заголовков").getAttribute("aria-pressed")).toBe("false");
  await act(async () => name.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, detail: 2 })));
  const editor = header.querySelector<HTMLElement>(".table-column-rename")!;
  expect(document.activeElement).toBe(editor);
  expect(editor.textContent).toBe("");
  await act(async () => { editor.textContent = "Город"; editor.blur(); });
  expect(current.columns[0]).toMatchObject({ id: column.id, name: "Город" });
  expect(current.headerRow).toBe(false);
  expect(name.textContent).toBe("Город");
  await act(async () => name.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, detail: 2 })));
  await act(async () => { editor.textContent = ""; editor.blur(); });
  expect(name.textContent).toBe("");
  expect(current.columns[0].autoName).toBe(true);
});
async function pressTableKey(key: string, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options });
  await act(async () => { document.activeElement!.dispatchEvent(event); });
  return event;
}

async function focusBoardTableCell(initialSpec: VisualTableSpec, row: number, column: number, editable = true) {
  await act(async () => root.render(createElement(Harness, {
    initialSpec, card: true, editable, formattingActive: editable,
  })));
  if (editable) await hoverTableGrips();
  const api = getGridApi(host.querySelector<HTMLElement>(".ag-root-wrapper")!)!;
  await act(async () => api.setFocusedCell(row, initialSpec.columns[column].id));
  await vi.waitFor(() => {
    expect(document.activeElement).toBe(dataCell(row, column));
    if (editable) expect(host.querySelector('.table-format-outline[data-selection="cell"]')).not.toBeNull();
  });
  return api;
}

const rowPreview = () => host.querySelector<HTMLElement>(".table-row-preview");

it("previews a manual row below the card, then appends one per ArrowDown in the same column", async () => {
  const initialSpec = tableWithRows(2);
  const api = await focusBoardTableCell(initialSpec, 1, 1);
  const column = initialSpec.columns[1].id;
  await pressTableKey("ArrowDown");
  expect(rowPreview()).not.toBeNull();
  expect(rowPreview()!.closest(".board-sql-table")).toBeNull();
  await pressTableKey("ArrowDown", { repeat: true });
  expect(rowPreview()).not.toBeNull();
  expect(current).toBe(initialSpec);
  expect(api.getDisplayedRowCount()).toBe(2);
  expect(document.activeElement).toBe(dataCell(1, 1));

  for (const index of [2, 3, 4]) {
    const previous = current.rows!;
    await pressTableKey("ArrowDown");
    await vi.waitFor(() => expect(document.activeElement).toBe(dataCell(index, 1)));
    expect(rowPreview()).toBeNull();
    expect(current.rows).toHaveLength(index + 1);
    expect(current.rows!.slice(0, index)).toEqual(previous);
    expect(current.rows![index].values).toEqual({});
    expect(api.getDisplayedRowCount()).toBe(index + 1);
    expect(api.getDisplayedRowAtIndex(index)?.data?.id).toBe(current.rows![index].id);
    expect(api.getFocusedCell()?.rowIndex).toBe(index);
    expect(api.getFocusedCell()?.column.getColId()).toBe(column);
  }
  await pressTableKey("ArrowLeft");
  await pressTableKey("ArrowDown");
  expect(rowPreview()).not.toBeNull();
  expect(current.rows).toHaveLength(5);
});

it("keeps appending and focusing rows on fast ArrowDown presses while evaluation is pending", async () => {
  const initialSpec = tableWithRows(2);
  const api = await focusBoardTableCell(initialSpec, 1, 1);
  const grid = host.querySelector(".sql-table-grid")!;
  const evaluateRows = evaluate.getMockImplementation()!;
  const pending = Promise.withResolvers<void>();
  evaluate.mockImplementation(async request => {
    await pending.promise;
    return evaluateRows(request);
  });

  try {
    await pressTableKey("ArrowDown");
    expect(rowPreview()).not.toBeNull();
    for (const index of [2, 3, 4]) {
      await pressTableKey("ArrowDown");
      expect(grid.getAttribute("aria-busy")).toBe("true");
      expect(rowPreview()).toBeNull();
      expect(current.rows).toHaveLength(index + 1);
      expect(api.getDisplayedRowCount()).toBe(index + 1);
      expect(document.activeElement).toBe(dataCell(index, 1));
    }
  } finally {
    await act(async () => pending.resolve());
  }
  await vi.waitFor(() => expect(grid.getAttribute("aria-busy")).toBe("false"));
  expect(evaluate.mock.lastCall?.[0].table.rows).toEqual(current.rows);
  expect(current.rows).toHaveLength(5);
  expect(Array.from({ length: api.getDisplayedRowCount() }, (_, index) =>
    api.getDisplayedRowAtIndex(index)?.data?.id,
  )).toEqual(current.rows!.map(row => row.id));
  expect(document.activeElement).toBe(dataCell(4, 1));
  expect(rowPreview()).toBeNull();
});

it("discards the pending row on Escape, changing cells or pressing the canvas", async () => {
  const initialSpec = tableWithRows(2);
  const api = await focusBoardTableCell(initialSpec, 1, 1);
  await pressTableKey("ArrowDown");
  expect(rowPreview()).not.toBeNull();
  await pressTableKey("Escape");
  expect(rowPreview()).toBeNull();
  await act(async () => api.setFocusedCell(1, initialSpec.columns[1].id));
  await pressTableKey("ArrowDown");
  expect(rowPreview()).not.toBeNull();
  await pressTableKey("ArrowLeft");
  await vi.waitFor(() => expect(document.activeElement).toBe(dataCell(1, 0)));
  expect(rowPreview()).toBeNull();
  await pressTableKey("ArrowDown");
  expect(rowPreview()).not.toBeNull();
  await act(async () => {
    host.querySelector(".board-canvas")!.dispatchEvent(tablePointer("pointerdown", 10, 10));
  });
  expect(rowPreview()).toBeNull();
  expect(current).toBe(initialSpec);
});

it("keeps normal ArrowDown navigation above the last row and ignores Shift and cell editor input", async () => {
  const initialSpec = tableWithRows(2);
  const api = await focusBoardTableCell(initialSpec, 0, 1);
  await pressTableKey("ArrowDown");
  await vi.waitFor(() => expect(document.activeElement).toBe(dataCell(1, 1)));
  expect(rowPreview()).toBeNull();
  await pressTableKey("ArrowDown", { shiftKey: true });
  expect(rowPreview()).toBeNull();
  await pressTableKey("ArrowDown");
  expect(rowPreview()).not.toBeNull();
  await pressTableKey("ArrowDown", { altKey: true, shiftKey: true });
  expect(rowPreview()).toBeNull();
  await act(async () => api.startEditingCell({ rowIndex: 1, colKey: initialSpec.columns[1].id }));
  const input = dataCell(1, 1).querySelector("textarea")!;
  expect(document.activeElement).toBe(input);
  await pressTableKey("ArrowDown");
  for (const modifier of [{ altKey: true }, { metaKey: true }, { ctrlKey: true }])
    expect((await pressTableKey("ArrowDown", { shiftKey: true, ...modifier })).defaultPrevented).toBe(false);
  expect(host.querySelector(".table-format-outline")?.getAttribute("data-selection")).toBe("cell");
  expect(rowPreview()).toBeNull();
  expect(document.activeElement).toBe(input);
  expect(current).toBe(initialSpec);
});

it("extends a manual table with only a plain first row and undoes the insertion", async () => {
  const initialSpec = tableWithRows(0);
  await act(async () => root.render(createElement(Harness, { initialSpec, card: true, formattingActive: true })));
  showFormattingLayer(host);
  const caption = host.querySelector<HTMLElement>(".ag-header-cell[col-id]")!;
  await act(async () => caption.focus());
  await pressTableKey("ArrowDown");
  expect(rowPreview()).not.toBeNull();
  await pressTableKey("ArrowDown");
  await vi.waitFor(() => expect(document.activeElement).toBe(dataCell(0, 0)));
  expect(current.rows).toHaveLength(1);
  await pressTableKey("z", { ctrlKey: true });
  expect(current).toEqual(initialSpec);
  expect(rowPreview()).toBeNull();
});

it.each(["SQL", "read-only", "sorted", "filtered"])("does not extend a %s board table with ArrowDown", async kind => {
  const initialSpec = kind === "SQL" ? sqlSpec() : tableWithRows(2);
  const columnId = initialSpec.columns[0].id;
  if (kind === "sorted") initialSpec.sort = { columnId, direction: "desc" };
  if (kind === "filtered") initialSpec.filters = [{ columnId, op: "isNull" }];
  const api = await focusBoardTableCell(initialSpec, 1, 0, kind !== "read-only");
  expect(api.getDisplayedRowCount()).toBe(2);
  await pressTableKey("ArrowDown");
  expect(rowPreview()).toBeNull();
  await pressTableKey("ArrowDown");
  expect(rowPreview()).toBeNull();
  expect(current).toBe(initialSpec);
  expect(api.getDisplayedRowCount()).toBe(2);
});

function compactSelectionTable() {
  const initialSpec = tableWithRows(3);
  // Keep A, B and C mounted together in AG Grid's jsdom viewport.
  for (const column of initialSpec.columns) column.width = 64;
  return initialSpec;
}

it("grows B2 to B2:C3 one cell at a time with Alt+Shift and shrinks back to B2", async () => {
  const initialSpec = compactSelectionTable();
  const api = await focusBoardTableCell(initialSpec, 0, 1);
  const step = async (key: string, width: number, height: number) => {
    const event = await pressTableKey(key, { altKey: true, shiftKey: true });
    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(dataCell(0, 1));
    const outline = host.querySelector<HTMLElement>(".table-format-outline")!;
    expect(outline.dataset.selection).toBe(width === 200 && height === 30 ? "cell" : "range");
    expect([outline.style.left, outline.style.top, outline.style.width, outline.style.height])
      .toEqual(["300px", "130px", `${width}px`, `${height}px`]);
  };
  await step("ArrowRight", 400, 30);
  await act(async () => {
    api.dispatchEvent({ type: "cellFocused", ...api.getFocusedCell()! });
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  await step("ArrowDown", 400, 60);
  await step("ArrowUp", 400, 30);
  await step("ArrowLeft", 200, 30);
  expect(current).toBe(initialSpec);
});

it("extends a keyboard-selected column to the right, then selects the table across it", async () => {
  const initialSpec = compactSelectionTable();
  await focusBoardTableCell(initialSpec, 0, 1);
  const outline = () => host.querySelector<HTMLElement>(".table-format-outline")!;
  await pressTableKey("ArrowDown", { shiftKey: true, metaKey: true });
  expect(outline().dataset.selection).toBe("column");
  await pressTableKey("ArrowRight", { shiftKey: true, altKey: true });
  expect(outline().dataset.selection).toBe("columns");
  expect(outline().style.left).toBe("300px");
  expect(outline().style.width).toBe("400px");
  await pressTableKey("ArrowRight", { shiftKey: true, metaKey: true });
  expect(outline().dataset.selection).toBe("table");
  expect(outline().style.width).toBe("600px");
  expect(outline().style.height).toBe("300px");
  expect(current).toBe(initialSpec);
});

it.each([".board-workspace", ".react-flow__node"])("selects the first visible caption from a selected card with focus on %s", async selector => {
  const initialSpec = compactSelectionTable();
  const [hidden, first] = initialSpec.columns;
  const layout = { ...visualTableLayout(initialSpec), columns: { [hidden.id]: { hidden: true } } };
  await act(async () => root.render(createElement(Harness, { initialSpec, layout, card: true, formattingActive: true })));
  showFormattingLayer(host);
  const target = host.querySelector<HTMLElement>(selector)!;
  target.tabIndex = -1;
  await act(async () => target.focus());
  expect((await pressTableKey("Enter", { isComposing: true })).defaultPrevented).toBe(false);
  expect(host.querySelector('[aria-label="Форматирование таблицы"]')).not.toBeNull();
  expect((await pressTableKey("Enter")).defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(host.querySelector(`.ag-header-cell[col-id="${first.id}"]`));
  expect(host.querySelector('.table-format-outline[data-selection="headerCell"]')).not.toBeNull();
  expect(host.querySelector(".table-column-rename, .ag-cell-inline-editing")).toBeNull();
  expect(current).toBe(initialSpec);
});

it("recognizes the full grid dragged from the bottom right and restarts selection with Enter", async () => {
  const initialSpec = compactSelectionTable();
  await act(async () => root.render(createElement(Harness, { initialSpec, card: true, formattingActive: true })));
  await hoverTableGrips();
  const first = host.querySelector<HTMLElement>(".ag-header-cell[col-id]")!;
  await act(async () => {
    dataCell(2, 2).dispatchEvent(tablePointer("pointerdown", 600, 205));
    first.dispatchEvent(tablePointer("pointerup", 200, 115));
  });
  expect(host.querySelector('.table-format-outline[data-selection="range"]')).not.toBeNull();
  expect(document.activeElement).toBe(host.querySelector(".sql-table-grid"));
  await pressTableKey("Enter");
  expect(document.activeElement).toBe(first);
  expect(host.querySelector('.table-format-outline[data-selection="headerCell"]')).not.toBeNull();
  expect(host.querySelector(".table-column-rename, .ag-cell-inline-editing")).toBeNull();
  expect(current).toBe(initialSpec);
});

it.each([false, true])("starts a fresh selection at the top left on Enter without editing (headings=%s)", async headerRow => {
  const initialSpec = { ...compactSelectionTable(), headerRow };
  const api = await focusBoardTableCell(initialSpec, 1, 1);
  const selection = () => host.querySelector<HTMLElement>(".table-format-outline")?.dataset.selection;
  await pressTableKey("ArrowRight", { metaKey: true, shiftKey: true });
  await pressTableKey("ArrowUp", { metaKey: true, shiftKey: true });
  expect(selection()).toBe("table");
  expect((await pressTableKey("Enter")).defaultPrevented).toBe(true);
  const first = host.querySelector(`.ag-header-cell[col-id="${initialSpec.columns[0].id}"]`);
  expect(document.activeElement).toBe(first);
  expect(api.getFocusedCell()).toBeNull();
  expect(selection()).toBe("headerCell");
  await pressTableKey("Enter", { repeat: true });
  expect(host.querySelector(".table-column-rename, .ag-cell-inline-editing")).toBeNull();
  await pressTableKey("ArrowRight", { altKey: true, shiftKey: true });
  expect(selection()).toBe("range");
  const outline = host.querySelector<HTMLElement>(".table-format-outline")!;
  expect([outline.style.left, outline.style.top, outline.style.width, outline.style.height])
    .toEqual(["100px", "100px", "400px", "30px"]);
  expect(current).toBe(initialSpec);
});

it("stops Alt+Shift at the last row without confirming a pending insertion", async () => {
  const initialSpec = tableWithRows(2);
  await focusBoardTableCell(initialSpec, 1, 0);
  await pressTableKey("ArrowDown");
  expect(rowPreview()).not.toBeNull();
  await pressTableKey("ArrowDown", { shiftKey: true, altKey: true });
  expect(rowPreview()).toBeNull();
  expect(document.activeElement).toBe(dataCell(1, 0));
  await pressTableKey("ArrowDown");
  expect(rowPreview()).not.toBeNull();
  expect(current).toBe(initialSpec);
});

it.each([
  { axis: "column", grip: "столбец", key: "ArrowRight", expanded: "columns" },
  { axis: "row", grip: "строку", key: "ArrowDown", expanded: "rows" },
])("extends a whole $axis selected by its grip by one with Alt+Shift+$key", async ({ axis, grip, key, expanded }) => {
  const initialSpec = compactSelectionTable();
  await act(async () => root.render(createElement(Harness, { initialSpec, card: true, formattingActive: true })));
  await hoverTableGrips();
  await act(async () => button(`Форматировать ${grip}`).click());
  expect(document.activeElement).toBe(host.querySelector(".sql-table-grid"));
  await pressTableKey(key, { altKey: true, shiftKey: true });
  expect(host.querySelector(".table-format-outline")?.getAttribute("data-selection")).toBe(expanded);
  expect(document.activeElement).toBe(host.querySelector(".sql-table-grid"));
  await act(async () => button("Жирный").click());
  const targets = axis === "column"
    ? initialSpec.columns.slice(1, 3).map(({ id }) => ({ kind: "column", columnId: id }))
    : initialSpec.rows!.slice(0, 2).map(({ id }) => ({ kind: "row", rowId: id }));
  expect(current.formatting).toEqual(targets.map(target => ({ target, style: { bold: true } })));
});

it.each([
  { modifier: "metaKey", axis: "column", keys: ["ArrowDown", "ArrowUp"] },
  { modifier: "ctrlKey", axis: "row", keys: ["ArrowRight", "ArrowLeft"] },
])("keeps the focused $axis selected on repeated $modifier+Shift arrows and delayed grid focus", async ({ modifier, axis, keys }) => {
  const initialSpec = tableWithRows(2);
  const api = await focusBoardTableCell(initialSpec, 1, 1);
  await pressTableKey("ArrowDown");
  expect(rowPreview()).not.toBeNull();
  for (const key of keys) {
    const event = await pressTableKey(key, { shiftKey: true, [modifier]: true });
    expect(event.defaultPrevented).toBe(true);
    expect(rowPreview()).toBeNull();
    expect(document.activeElement).toBe(dataCell(1, 1));
    expect(host.querySelector(".table-format-outline")?.getAttribute("data-selection")).toBe(axis);
  }
  expect(current).toBe(initialSpec);
  expect(api.getFocusedCell()?.column.getColId()).toBe(initialSpec.columns[1].id);
  await act(async () => {
    api.dispatchEvent({ type: "cellFocused", ...api.getFocusedCell()! });
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  await act(async () => button("Жирный").click());
  const target = axis === "row"
    ? { kind: "row", rowId: initialSpec.rows![1].id }
    : { kind: "column", columnId: initialSpec.columns[1].id };
  expect(current.formatting).toEqual([{ target, style: { bold: true } }]);
});

it.each([false, true])("selects the first row then the whole table without leaving the caption (headings=%s)", async headerRow => {
  const initialSpec = { ...createEmptyVisualTable(), headerRow };
  await focusBoardTableCell(initialSpec, 0, 1);
  await pressTableKey("ArrowUp");
  const caption = document.activeElement;
  const selection = () => host.querySelector<HTMLElement>(".table-format-outline")?.dataset.selection;
  expect(selection()).toBe("headerCell");
  await pressTableKey("ArrowLeft", { metaKey: true, shiftKey: true });
  expect(selection()).toBe("header");
  expect(document.activeElement).toBe(caption);
  await pressTableKey("ArrowDown", { metaKey: true, shiftKey: true });
  expect(selection()).toBe("table");
  expect(document.activeElement).toBe(caption);
  expect(host.querySelector('[aria-label="Форматирование таблицы"]')).not.toBeNull();
});

it.each([false, true])("moves a single selection through the top row with the arrow keys (headings=%s)", async headerRow => {
  const initialSpec = { ...createEmptyVisualTable(), headerRow };
  await act(async () => root.render(createElement(Harness, { initialSpec, card: true, formattingActive: true })));
  await hoverTableGrips();
  const api = getGridApi(host.querySelector<HTMLElement>(".ag-root-wrapper")!)!;
  const [left, right] = initialSpec.columns;
  const outline = () => host.querySelector<HTMLElement>(".table-format-outline")!;
  await act(async () => api.setFocusedCell(0, left.id));
  await vi.waitFor(() => expect(outline()?.dataset.selection).toBe("cell"));
  await pressTableKey("ArrowUp");
  expect(document.activeElement?.matches(".ag-header-cell")).toBe(true);
  expect(api.getFocusedCell()).toBeNull();
  expect(outline().dataset.selection).toBe("headerCell");
  expect(button("Строка заголовков").getAttribute("aria-pressed")).toBe(String(headerRow));
  await pressTableKey("ArrowUp", { repeat: true });
  await pressTableKey("ArrowRight");
  expect(document.activeElement?.getAttribute("col-id")).toBe(right.id);
  expect(outline().style.left).toBe("300px");
  await act(async () => button("Жирный").click());
  expect(current.formatting).toEqual([{ target: { kind: "headerCell", columnId: right.id }, style: { bold: true } }]);
  await pressTableKey("ArrowDown");
  await vi.waitFor(() => expect(outline().dataset.selection).toBe("cell"));
  expect(api.getFocusedCell()?.column.getColId()).toBe(right.id);
  expect(api.getFocusedCell()?.rowIndex).toBe(0);
  expect(button("Строка заголовков")).toBeUndefined();
  await pressTableKey("ArrowLeft");
  await pressTableKey("ArrowUp");
  expect(outline().dataset.selection).toBe("headerCell");
  expect(document.activeElement?.getAttribute("col-id")).toBe(left.id);
});

it("edits a plain first row from the keyboard without taking over shortcuts, IME or cursor keys", async () => {
  await act(async () => root.render(createElement(Harness, { card: true, formattingActive: true })));
  await hoverTableGrips();
  const first = host.querySelector<HTMLElement>(".ag-header-cell[col-id]")!;
  const editor = () => first.querySelector<HTMLElement>(".table-column-rename");
  await act(async () => first.focus());
  for (const options of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { isComposing: true }])
    await pressTableKey("d", options);
  expect(editor()).toBeNull();
  expect((await pressTableKey("Г", { shiftKey: true })).defaultPrevented).toBe(true);
  expect(editor()?.textContent).toBe("Г");
  expect(document.activeElement).toBe(editor());
  expect((await pressTableKey("ArrowRight")).defaultPrevented).toBe(false);
  expect((await pressTableKey("ArrowRight", { altKey: true, shiftKey: true })).defaultPrevented).toBe(false);
  expect((await pressTableKey("ArrowLeft", { ctrlKey: true, shiftKey: true })).defaultPrevented).toBe(false);
  for (const key of ["Delete", "Backspace"])
    expect((await pressTableKey(key)).defaultPrevented).toBe(false);
  expect(host.querySelector(".table-format-outline")?.getAttribute("data-selection")).toBe("headerCell");
  await pressTableKey("Enter", { isComposing: true });
  expect(document.activeElement).toBe(editor());
  await act(async () => { editor()!.textContent = "Город"; });
  await pressTableKey("Enter");
  expect(current.columns[0].name).toBe("Город");
  await pressTableKey("F2");
  expect(editor()?.textContent).toBe("Город");
  expect(document.getSelection()?.isCollapsed).toBe(true);
  await pressTableKey("Escape");
  await pressTableKey("Enter");
  expect(document.getSelection()?.toString()).toBe("Город");
  await pressTableKey("Escape");
  await pressTableKey("d");
  expect(editor()?.textContent).toBe("d");
  await pressTableKey("Escape");
  expect(first.querySelector(".sql-table-column-name")?.textContent).toBe("Город");
  await pressTableKey("ArrowDown");
  expect(document.activeElement?.matches(".ag-cell")).toBe(true);
});

it("starts with three empty rows including the editable first row and adds a blank caption", async () => {
  await act(async () => root.render(createElement(Harness, { formattingActive: true })));
  const api = getGridApi(host.querySelector<HTMLElement>(".ag-root-wrapper")!)!;
  expect(api.getDisplayedRowCount() + 1).toBe(3);
  expect(host.querySelector(".sql-table-footer [role=status]")?.textContent).toBe("Строк: 3");
  expect(host.querySelector(".ag-header")?.textContent?.trim()).toBe("");
  expect(host.querySelector(".ag-header [data-placeholder]")).toBeNull();
  const added = await addEmptyColumn("Текст");
  expect(added.autoName).toBe(true);
  expect(api.getAllDisplayedColumns().map(c => c.getColDef().headerComponentParams.manualCaption)).toEqual(["", "", "", ""]);
  expect(host.querySelector(".ag-header")?.textContent?.trim()).toBe("");
});
it("accepts text in all three columns of a new manual grid", async () => {
  await act(async () => root.render(createElement(Harness)));
  const api = getGridApi(host.querySelector<HTMLElement>(".ag-root-wrapper")!)!;
  const columns = api.getAllDisplayedColumns();
  expect(columns).toHaveLength(3);
  for (const column of columns) {
    await act(async () => {
      api.getDisplayedRowAtIndex(0)!.setDataValue(column, "Москва");
    });
  }
  expect(current.edits).toEqual(columns.map(column => ({
    rowId: current.rows![0].id, columnId: column.getColId(), value: "Москва",
  })));
});
it.each([true, false])("keeps the sort from Data settings without controls in the plain first row (editable=%s)", async editable => {
  const initialSpec = createEmptyVisualTable();
  initialSpec.sort = { columnId: initialSpec.columns[0].id, direction: "desc" };
  await act(async () => root.render(createElement(Harness, { initialSpec, card: true, editable, formattingActive: editable, allowReaderSort: true })));
  expect(evaluate.mock.lastCall?.[0].table.sort).toEqual(initialSpec.sort);
  expect(host.querySelector(".sql-table-column-action")).toBeNull();
  expect(current).toBe(initialSpec);
  if (editable) {
    await hoverTableGrips();
    await act(async () => host.querySelector<HTMLElement>(".ag-header-cell[col-id]")!.click());
    await act(async () => button("Строка заголовков").click());
    expect(current.sort).toEqual(initialSpec.sort);
    expect(host.querySelector(".ag-header-cell[col-id]")?.getAttribute("aria-sort")).toBe("descending");
  }
});
it("clips the first-row outline once the row scrolls past the top of the table", async () => {
  const initialSpec = { ...createEmptyVisualTable(), scrollable: true };
  await act(async () => root.render(createElement(Harness, { initialSpec, card: true, formattingActive: true })));
  await hoverTableGrips();
  const header = vi.mocked(host.querySelector(".ag-header")!.getBoundingClientRect);
  header.mockReturnValue(new DOMRect(100, 80, 600, 30));
  await act(async () => host.querySelector<HTMLElement>(".ag-header-cell[col-id]")!.click());
  const outline = host.querySelector<HTMLElement>(".table-format-outline")!;
  expect(outline.style.top).toBe("100px");
  expect(outline.style.height).toBe("10px");
  header.mockReturnValue(new DOMRect(100, 50, 600, 30));
  await act(async () => host.querySelector(".ag-grid-viewport")!.dispatchEvent(new Event("scroll")));
  await vi.waitFor(() => expect(outline.hidden).toBe(true));
});
it.each(["first", "down", "up"])("formats a range including the plain first row (%s)", async mode => {
  const initialSpec = createEmptyVisualTable();
  await act(async () => root.render(createElement(Harness, { initialSpec, card: true, formattingActive: true })));
  await hoverTableGrips();
  const [left, right] = initialSpec.columns;
  const first = host.querySelector<HTMLElement>('.ag-header-cell[col-id="' + left.id + '"] .sql-table-column-name')!;
  const other = mode === "first"
    ? host.querySelector<HTMLElement>('.ag-header-cell[col-id="' + right.id + '"] .sql-table-column-name')!
    : host.querySelector<HTMLElement>('.ag-row[row-index="1"] .ag-cell[col-id="' + right.id + '"]')!;
  const y = mode === "first" ? 115 : 175;
  await act(async () => {
    if (mode === "up") {
      other.dispatchEvent(tablePointer("pointerdown", 400, y));
      first.dispatchEvent(tablePointer("pointerup", 200, 115));
    } else {
      first.dispatchEvent(tablePointer("pointerdown", 200, 115));
      other.dispatchEvent(tablePointer("pointerup", 400, y));
    }
  });
  const outline = host.querySelector<HTMLElement>('.table-format-outline[data-selection="range"]');
  expect(outline?.style.height).toBe(mode === "first" ? "30px" : "90px");
  expect(outline?.style.width).toBe("400px");
  await act(async () => button("Жирный").click());
  expect(current.formatting).toHaveLength(mode === "first" ? 2 : 6);
  for (const columnId of [left.id, right.id]) {
    expect(current.formatting).toContainEqual({ target: { kind: "headerCell", columnId }, style: { bold: true } });
  }
  expect(current.rows).toEqual(initialSpec.rows);
});
it("identifies Auto on the alignment button even when cells have different alignments", async () => {
  const initialSpec = createEmptyVisualTable();
  const [text, number] = initialSpec.columns;
  number.type = "number";
  initialSpec.rows![0].values = { [text.id]: "Москва", [number.id]: 12 };
  await act(async () => root.render(createElement(Harness, { initialSpec, card: true, formattingActive: true })));
  showFormattingLayer(host);
  const trigger = button("Выравнивание текста");
  expect(trigger.getAttribute("aria-description")).toContain("Авто · Разные");
  expect(trigger.title).toBe("Выравнивание текста · Авто");
  expect(trigger.querySelector("svg")).not.toBeNull();
});
it("shows both alignments and restores Auto without resetting the vertical choice", async () => {
  const initialSpec = createEmptyVisualTable();
  const [text, number] = initialSpec.columns;
  number.type = "number";
  initialSpec.rows![0].values = { [text.id]: "Москва", [number.id]: 12 };
  await act(async () => root.render(createElement(Harness, { initialSpec, formattingActive: true })));
  showFormattingLayer(host);
  const select = async (id: string, row = 0) => {
    const cell = host.querySelector<HTMLElement>(`.ag-row[row-index="${row}"] .ag-cell[col-id="${id}"]`)!;
    await act(async () => cell.click());
    const trigger = button("Выравнивание текста");
    expect(trigger.textContent).not.toContain("Авто");
    return trigger.getAttribute("aria-description");
  };
  expect(await select(text.id)).toBe("Авто · Текст по левому краю · Текст посередине");
  expect(await select(number.id, 1)).toBe("Авто · Текст по центру · Текст посередине");
  expect(await select(number.id)).toBe("Авто · Текст по правому краю · Текст посередине");
  await act(async () => {
    button("Выравнивание текста").dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
  });
  const option = (axis: "горизонтали" | "вертикали", label: string) =>
    document.querySelector<HTMLElement>(
      `[aria-label="Выравнивание текста по ${axis}"] [role="menuitemradio"][aria-label="${label}"]`,
    )!;
  expect(option("горизонтали", "Авто").getAttribute("aria-checked")).toBe("true");
  expect(option("вертикали", "Текст посередине").getAttribute("aria-checked")).toBe("true");
  expect(current.formatting).toBeUndefined();
  await act(async () => option("горизонтали", "Текст по левому краю").click());
  await act(async () => option("вертикали", "Текст сверху").click());
  expect(current.formatting?.[0].style).toEqual({ textAlign: "left", verticalAlign: "top" });
  await act(async () => option("горизонтали", "Авто").click());
  expect(current.formatting?.[0].style).toEqual({ verticalAlign: "top" });
  expect(button("Выравнивание текста").getAttribute("aria-description"))
    .toBe("Авто · Текст по правому краю · Текст сверху");
});
it.each([false, true])("applies and clears line spacing for a wrapped cell and its heading (slide=%s)", async slide => {
  const initialSpec = tableWithHeadings();
  const { id } = initialSpec.columns[0];
  const row = initialSpec.rows![0];
  row.values[id] = "Первая\nВторая";
  initialSpec.formatting = [{ target: { kind: "cell", columnId: id, rowId: row.id }, style: { bold: true } }];
  const layout = visualTableLayout(initialSpec);
  if (!slide) layout.appearance = { rowFontSize: 20, headerFontSize: 22 };
  const value = slide ? {
    editor: true, start: 0, style: presentationTableStyle(undefined, undefined, "#ffffff"), report: vi.fn(),
  } : null;
  await act(async () => root.render(createElement(SlideTableContext.Provider, { value },
    createElement(Harness, { initialSpec, layout, formattingActive: true, presentationBackground: slide ? "#ffffff" : undefined }),
  )));
  showFormattingLayer(host);
  const api = getGridApi(host.querySelector<HTMLElement>(".ag-root-wrapper")!)!;
  const cell = () => host.querySelector<HTMLElement>(`.ag-row[row-index="0"] .ag-cell[col-id="${id}"]`)!;
  const header = () => host.querySelector<HTMLElement>(`.ag-header-cell[col-id="${id}"]`)!;
  const lineSpacing = async (target: HTMLElement, label: string) => {
    await act(async () => target.click());
    await act(async () => {
      button("Межстрочный интервал").dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
    await act(async () => document.querySelector<HTMLElement>(`[role="menuitemradio"][aria-label="${label}"]`)!.click());
    expect(button("Межстрочный интервал").getAttribute("aria-description")).toBe(label);
  };
  await lineSpacing(cell(), "2.0");
  expect(cell().style.lineHeight).toBe("2");
  expect(cell().style.alignContent).toBe("center");
  expect(api.getDisplayedRowAtIndex(0)?.rowHeight).toBe(50);
  expect(api.getDisplayedRowAtIndex(1)?.rowHeight).toBe(38);
  await lineSpacing(header(), "2.0");
  expect(header().style.getPropertyValue("--table-header-line-height")).toBe("2");
  expect(api.getGridOption("headerHeight")).toBe(54);
  await lineSpacing(cell(), "Авто");
  expect(cell().style.lineHeight).toBe("");
  expect(cell().style.alignContent).toBe("");
  expect(api.getDisplayedRowAtIndex(0)?.rowHeight).toBe(38);
  expect(api.getGridOption("headerHeight")).toBe(54);
  await lineSpacing(header(), "Авто");
  expect(header().style.getPropertyValue("--table-header-line-height")).toBe("");
  expect(api.getGridOption("headerHeight")).toBe(41);
  expect(current.formatting).toEqual(initialSpec.formatting);
});
it("previews only the range outline during a drag and shows the controls on release", async () => {
  await act(async () => root.render(createElement(Harness, { formattingActive: true, initialSpec: tableWithRows(3) })));
  await hoverTableGrips();
  const first = host.querySelector<HTMLElement>(
    `.ag-row[row-index="0"] .ag-cell[col-id="${current.columns[0].id}"]`,
  )!;
  const last = host.querySelector<HTMLElement>(
    `.ag-row[row-index="2"] .ag-cell[col-id="${current.columns[1].id}"]`,
  )!;
  const before = current;
  const drag = () => act(async () => {
    first.dispatchEvent(tablePointer("pointerdown", 200, 145));
    last.dispatchEvent(tablePointer("pointermove", 400, 205));
    await new Promise(requestAnimationFrame);
  });
  await drag();
  const outline = () => host.querySelector<HTMLElement>('.table-format-outline[data-selection="range"]');
  expect(outline()?.style.width).toBe("400px");
  expect(outline()?.style.height).toBe("90px");
  expect(host.querySelector(".table-format-bar")).toBeNull();
  await act(async () => last.dispatchEvent(tablePointer("pointerup", 400, 205)));
  expect(outline()).not.toBeNull();
  expect(host.querySelector('[aria-label="Форматирование диапазона"]')).not.toBeNull();
  await drag();
  await act(async () => last.dispatchEvent(tablePointer("pointercancel", 400, 205)));
  expect(host.querySelector(".table-format-outline")).toBeNull();
  expect(host.querySelector(".table-format-bar")).toBeNull();
  expect(current).toBe(before);
});
async function dragBoardTableRange({
  initialSpec = tableWithRows(3), layout, onKeyDown,
}: Pick<Parameters<typeof Harness>[0], "initialSpec" | "layout" | "onKeyDown"> = {}) {
  await act(async () => root.render(createElement(Harness, {
    initialSpec, layout, onKeyDown, card: true, formattingActive: true,
  })));
  await hoverTableGrips();
  await act(async () => {
    dataCell(0, 0).dispatchEvent(tablePointer("pointerdown", 200, 145));
    const end = dataCell(1, 1);
    for (const type of ["pointermove", "pointerup"])
      end.dispatchEvent(tablePointer(type, 400, 175));
  });
  expect(host.querySelector('.table-format-outline[data-selection="range"]')).not.toBeNull();
  expect(document.activeElement).toBe(host.querySelector(".sql-table-grid"));
  return initialSpec;
}

it.each([
  { key: "b", field: "bold", label: "Жирный", css: "font-weight", value: "700" },
  { key: "i", field: "italic", label: "Курсив", css: "font-style", value: "italic" },
  { key: "u", field: "underline", label: "Подчёркнутый", css: "text-decoration", value: "underline" },
])("toggles $field on the focused manual cell with Cmd+$key", async ({ key, field, label, css, value }) => {
  const initialSpec = tableWithRows(2);
  await focusBoardTableCell(initialSpec, 1, 1);
  const target = { kind: "cell", rowId: initialSpec.rows![1].id, columnId: initialSpec.columns[1].id };
  const toggle = () => pressTableKey(key, { metaKey: true, code: "Key" + key.toUpperCase() });
  expect((await toggle()).defaultPrevented).toBe(true);
  expect(current.formatting).toEqual([{ target, style: { [field]: true } }]);
  expect(button(label).getAttribute("aria-pressed")).toBe("true");
  expect(dataCell(1, 1).style.getPropertyValue(css)).toBe(value);
  expect(dataCell(1, 0).style.getPropertyValue(css)).toBe("");
  expect((await toggle()).defaultPrevented).toBe(true);
  expect(button(label).getAttribute("aria-pressed")).toBe("false");
  expect(dataCell(1, 1).style.getPropertyValue(css)).toBe("");
  expect(document.activeElement).toBe(dataCell(1, 1));
});

it("formats the selected row on a Cyrillic layout and resets only its own style", async () => {
  const initialSpec = tableWithRows(2);
  const cell = { kind: "cell" as const, rowId: initialSpec.rows![0].id, columnId: initialSpec.columns[0].id };
  const existing = { target: cell, style: { underline: true } };
  await focusBoardTableCell({ ...initialSpec, formatting: [existing] }, 0, 0);
  await pressTableKey("ArrowRight", { metaKey: true, shiftKey: true });
  expect((await pressTableKey("и", { metaKey: true, code: "KeyB" })).defaultPrevented).toBe(true);
  expect(dataCell(0, 1).style.fontWeight).toBe("700");
  expect(dataCell(1, 1).style.fontWeight).toBe("");
  expect((await pressTableKey("\\", { metaKey: true, code: "Backslash" })).defaultPrevented).toBe(true);
  expect(current.formatting).toEqual([existing]);
  expect(dataCell(0, 1).style.fontWeight).toBe("");
  expect(dataCell(0, 0).style.textDecoration).toBe("underline");
});

it("uses Ctrl+B/I/U on the dragged range without changing other cells or invoking board shortcuts", async () => {
  const onKeyDown = vi.fn();
  const initialSpec = await dragBoardTableRange({ onKeyDown });
  for (const key of ["b", "i", "u"]) {
    const event = await pressTableKey(key, { ctrlKey: true, code: "Key" + key.toUpperCase() });
    expect(event.defaultPrevented).toBe(true);
  }
  const expected = initialSpec.rows!.slice(0, 2).flatMap(({ id: rowId }) =>
    initialSpec.columns.slice(0, 2).map(({ id: columnId }) => ({
      target: { kind: "cell", rowId, columnId },
      style: { bold: true, italic: true, underline: true },
    })),
  );
  expect(current.formatting).toHaveLength(4);
  expect(current.formatting).toEqual(expect.arrayContaining(expected));
  await pressTableKey("i", { ctrlKey: true, code: "KeyI" });
  expect(dataCell(0, 0).style.fontStyle).toBe("");
  expect(dataCell(1, 1).style.fontWeight).toBe("700");
  expect(dataCell(1, 1).style.textDecoration).toBe("underline");
  expect(document.activeElement).toBe(host.querySelector(".sql-table-grid"));
  expect(onKeyDown).not.toHaveBeenCalled();
});

it("formats the selected manual card from node focus and ignores shortcuts in a focused input", async () => {
  const initialSpec = tableWithRows(2);
  await act(async () => root.render(createElement(Harness, { initialSpec, card: true, formattingActive: true })));
  showFormattingLayer(host);
  const node = host.querySelector<HTMLElement>(".react-flow__node")!;
  await act(async () => node.focus());
  expect((await pressTableKey("b", { ctrlKey: true, code: "KeyB" })).defaultPrevented).toBe(true);
  expect(current.formatting).toEqual([{ target: { kind: "table" }, style: { bold: true } }]);
  const formatted = current;
  const input = document.createElement("input");
  node.append(input);
  await act(async () => input.focus());
  expect((await pressTableKey("i", { metaKey: true, code: "KeyI" })).defaultPrevented).toBe(false);
  expect(document.activeElement).toBe(input);
  expect(current).toBe(formatted);
});

it("leaves formatting shortcuts to the inline cell editor and the editable heading", async () => {
  const initialSpec = tableWithRows(2);
  const api = await focusBoardTableCell(initialSpec, 0, 0);
  const column = initialSpec.columns[0];
  await act(async () => api.startEditingCell({ rowIndex: 0, colKey: column.id }));
  const input = dataCell(0, 0).querySelector("textarea")!;
  await act(async () => enterFormula(input, "Черновик"));
  expect(document.activeElement).toBe(input);
  expect((await pressTableKey("b", { metaKey: true, code: "KeyB" })).defaultPrevented).toBe(false);
  expect(input.value).toBe("Черновик");
  expect(api.getEditingCells()).toHaveLength(1);
  await act(async () => api.stopEditing(true));
  const header = host.querySelector<HTMLElement>(".ag-header-cell[col-id]")!;
  await act(async () => header.focus());
  await pressTableKey("Г", { shiftKey: true });
  const caption = header.querySelector<HTMLElement>(".table-column-rename")!;
  expect(document.activeElement).toBe(caption);
  expect((await pressTableKey("u", { ctrlKey: true, code: "KeyU" })).defaultPrevented).toBe(false);
  expect(caption.textContent).toBe("Г");
  await pressTableKey("Escape");
  expect(current).toBe(initialSpec);
});

it.each(["rows", "columns"])("extends A2:B3 to the corresponding whole %s by keyboard", async axis => {
  const initialSpec = await dragBoardTableRange();
  const rows = axis === "rows";
  await pressTableKey(rows ? "ArrowRight" : "ArrowDown", { shiftKey: true, ctrlKey: true });
  const outline = host.querySelector<HTMLElement>(".table-format-outline")!;
  expect(outline.dataset.selection).toBe(axis);
  expect(outline.style.width).toBe(rows ? "600px" : "400px");
  expect(outline.style.top).toBe(rows ? "130px" : "100px");
  expect(outline.style.height).toBe(rows ? "60px" : "300px");
  const label = rows ? "Форматирование строк" : "Форматирование столбцов";
  expect(host.querySelector(`[aria-label="${label}"]`)).not.toBeNull();
  expect(document.activeElement).toBe(host.querySelector(".sql-table-grid"));
  await act(async () => button("Жирный").click());
  const targets = rows
    ? initialSpec.rows!.slice(0, 2).map(({ id }) => ({ kind: "row", rowId: id }))
    : initialSpec.columns.slice(0, 2).map(({ id }) => ({ kind: "column", columnId: id }));
  expect(current.formatting).toEqual(targets.map(target => ({ target, style: { bold: true } })));
});

it.each([
  { axis: "rows", first: "ArrowLeft", same: "ArrowRight", other: "ArrowUp" },
  { axis: "columns", first: "ArrowUp", same: "ArrowDown", other: "ArrowRight" },
])("selects the whole table only when switching axes from whole $axis", async ({ axis, first, same, other }) => {
  const initialSpec = await dragBoardTableRange();
  const shortcut = { shiftKey: true, metaKey: true };
  const selection = () => host.querySelector<HTMLElement>(".table-format-outline")?.dataset.selection;
  await pressTableKey(first, shortcut);
  expect(selection()).toBe(axis);
  await pressTableKey(same, shortcut);
  expect(selection()).toBe(axis);
  await pressTableKey(other, shortcut);
  expect(selection()).toBe("table");
  expect(host.querySelector('[aria-label="Форматирование таблицы"]')).not.toBeNull();
  expect(document.activeElement).toBe(host.querySelector(".sql-table-grid"));
  expect(current).toBe(initialSpec);
  await act(async () => button("Жирный").click());
  expect(current.formatting).toEqual([{ target: { kind: "table" }, style: { bold: true } }]);
});

it("shrinks the dragged range from A2:B3 to A2:B2 before selecting its whole row", async () => {
  const initialSpec = await dragBoardTableRange();
  await pressTableKey("ArrowUp", { shiftKey: true, altKey: true });
  expect(host.querySelector<HTMLElement>('.table-format-outline[data-selection="range"]')?.style.height).toBe("30px");
  await pressTableKey("ArrowLeft", { shiftKey: true, ctrlKey: true });
  await act(async () => button("Жирный").click());
  expect(current.formatting).toEqual([
    { target: { kind: "row", rowId: initialSpec.rows![0].id }, style: { bold: true } },
  ]);
});

it("includes the plain first row when expanding a backwards selection up to A1", async () => {
  const initialSpec = tableWithRows(2);
  await act(async () => root.render(createElement(Harness, { initialSpec, card: true, formattingActive: true })));
  await hoverTableGrips();
  const first = host.querySelector<HTMLElement>(".ag-header-cell[col-id] .sql-table-column-name")!;
  await act(async () => {
    dataCell(0, 1).dispatchEvent(tablePointer("pointerdown", 400, 145));
    first.dispatchEvent(tablePointer("pointerup", 200, 115));
  });
  await pressTableKey("ArrowRight", { shiftKey: true, metaKey: true });
  const outline = host.querySelector<HTMLElement>('.table-format-outline[data-selection="rows"]')!;
  expect(outline.style.top).toBe("100px");
  expect(outline.style.height).toBe("60px");
  await act(async () => button("Жирный").click());
  expect(current.formatting).toEqual([
    { target: { kind: "header" }, style: { bold: true } },
    { target: { kind: "row", rowId: initialSpec.rows![0].id }, style: { bold: true } },
  ]);
});

it("formats a backwards rectangular selection in one undo step, then returns to a single cell", async () => {
  await act(async () => root.render(createElement(Harness, { formattingActive: true, initialSpec: tableWithRows(3) })));
  await hoverTableGrips();
  const before = current;
  const cell = (row: number, col: number) => host.querySelector<HTMLElement>(
    `.ag-row[row-index="${row}"] .ag-cell[col-id="${before.columns[col].id}"]`,
  )!;
  await act(async () => {
    cell(2, 1).dispatchEvent(tablePointer("pointerdown", 400, 205));
    cell(0, 0).dispatchEvent(tablePointer("pointermove", 200, 145));
    cell(0, 0).dispatchEvent(tablePointer("pointerup", 200, 145));
  });
  expect(host.querySelector('[aria-label="Форматирование диапазона"]')).not.toBeNull();
  expect(host.querySelector('button[aria-label^="Тип столбца "]')).toBeNull();
  await act(async () => button("Жирный").click());
  const expected = before.rows!.slice(0, 3).flatMap(({ id: rowId }) =>
    before.columns.slice(0, 2).map(({ id: columnId }) => ({
      target: { kind: "cell", rowId, columnId },
      style: { bold: true },
    })),
  );
  expect(current.formatting).toHaveLength(expected.length);
  expect(current.formatting).toEqual(expect.arrayContaining(expected));
  await act(async () => button("Отменить изменение таблицы").click());
  expect(current).toEqual(before);
  const grid = host.querySelector<HTMLElement>(".sql-table-grid")!;
  await act(async () => {
    grid.dispatchEvent(new KeyboardEvent("keydown", {
      key: "Escape", bubbles: true, cancelable: true,
    }));
  });
  expect(host.querySelector(".table-format-bar")).toBeNull();
  expect(document.activeElement).toBe(grid);
  await act(async () => {
    const first = cell(0, 0);
    first.dispatchEvent(tablePointer("pointerdown", 200, 145));
    first.dispatchEvent(tablePointer("pointerup", 200, 145));
    first.click();
  });
  expect(host.querySelector('[aria-label="Форматирование ячейки"]')).not.toBeNull();
  expect(button(`Тип столбца ${current.columns[0].name}`)).toBeDefined();
});
async function dragTableGrip(axis: "строку" | "столбец") {
  await hoverTableGrips();
  const column = axis === "столбец";
  await act(async () => {
    button(`Форматировать ${axis}`).dispatchEvent(
      tablePointer("pointerdown", column ? 400 : 100, column ? 100 : 145),
    );
    for (const type of ["pointermove", "pointerup"])
      document.dispatchEvent(tablePointer(type, column ? 125 : 100, column ? 100 : 185));
  });
}
it("moves a column by its formatting grip without changing its identity", async () => {
  await act(async () =>
    root.render(createElement(Harness, { card: true, formattingActive: true })),
  );
  const [first, second, third] = current.columns;
  await dragTableGrip("столбец");
  expect(current.columns).toEqual([second, first, third]);
});
it("cycles each sort key independently and renumbers the remaining headers in click order", async () => {
  const initialSpec = tableWithHeadings();
  // Keep all headers inside AG Grid's virtualized range in jsdom.
  for (const column of initialSpec.columns) column.width = 64;
  await act(async () =>
    root.render(createElement(Harness, { card: true, formattingActive: true, initialSpec })),
  );
  const [a, b, c] = initialSpec.columns;
  const sortButton = (column: typeof a) => button(`Сортировка: ${column.name}`);
  const click = (column: typeof a) => act(async () => sortButton(column).click());
  const arrows = () => initialSpec.columns.map(col => sortButton(col).textContent);
  await click(a);
  expect(arrows()).toEqual(["↑", "↕", "↕"]);
  expect(sortButton(a).dataset.tooltip).not.toContain("Приоритет");
  await click(c);
  expect(arrows()).toEqual(["↑1", "↕", "↑2"]);
  expect(sortButton(a).dataset.tooltip).toContain("Приоритет 1");
  await click(b);
  expect(arrows()).toEqual(["↑1", "↑3", "↑2"]);
  await click(c);
  expect(arrows()).toEqual(["↑1", "↑3", "↓2"]);
  expect(current.sort).toEqual({
    columnId: a.id, direction: "asc",
    thenBy: [{ columnId: c.id, direction: "desc" }, { columnId: b.id, direction: "asc" }],
  });
  await click(c);
  expect(arrows()).toEqual(["↑1", "↑2", "↕"]);
  await click(a);
  await click(a);
  expect(current.sort).toEqual({ columnId: b.id, direction: "asc" });
  expect(arrows()).toEqual(["↕", "↑", "↕"]);
  expect(sortButton(b).querySelector("b")).toBeNull();
  expect(sortButton(b).getAttribute("aria-description")).not.toContain("Приоритет");
  await click(b);
  expect(arrows()).toEqual(["↕", "↓", "↕"]);
  await click(b);
  expect(current.sort).toBeUndefined();
  expect(arrows()).toEqual(["↕", "↕", "↕"]);
});
it("resets row moves on sort and keeps the sorted row grip available for formatting", async () => {
  await act(async () =>
    root.render(createElement(Harness, { card: true, formattingActive: true, initialSpec: tableWithHeadings() })),
  );
  const [first, second, ...rest] = current.rows!.map(({ id }) => id);
  await dragTableGrip("строку");
  expect(current.rowOrder).toEqual([second, first, ...rest]);
  await act(async () => button(`Сортировка: ${current.columns[0].name}`).click());
  expect(current.sort?.direction).toBe("asc");
  expect(current.rowOrder).toBeUndefined();
  const sorted = current;
  await dragTableGrip("строку");
  expect(current).toBe(sorted);
  await selectManualColumn(current.columns[0]);
  await hoverTableGrips();
  await act(async () => button("Форматировать строку").click());
  expect(host.querySelector('[aria-label="Форматирование строки"]')).not.toBeNull();
});
it("offers the type of the selected column, but never a whole row", async () => {
  await act(async () =>
    root.render(createElement(Harness, { card: true, formattingActive: true })),
  );
  const [first, second] = current.columns;
  await selectManualColumn(first);
  await hoverTableGrips();
  expect(button(`Тип столбца ${first.name}`)).toBeDefined();
  await act(async () => button("Форматировать столбец").click());
  expect(button("Форматировать столбец").getAttribute("aria-pressed")).toBe("true");
  expect(button(`Тип столбца ${first.name}`)).toBeUndefined();
  expect(button(`Тип столбца ${second.name}`).closest(".table-format-bar")).not.toBeNull();
  await act(async () => button("Форматировать строку").click());
  expect(button("Форматировать строку").getAttribute("aria-pressed")).toBe("true");
  expect(button("Форматировать столбец").getAttribute("aria-pressed")).toBe("false");
  expect(host.querySelector('[aria-label="Форматирование строки"]')).not.toBeNull();
  expect(host.querySelector('button[aria-label^="Тип столбца "]')).toBeNull();
});
async function openConditionalFormatting() {
  const trigger = button("Условное форматирование");
  expect(trigger.closest(".table-format-bar")).not.toBeNull();
  await act(async () => trigger.focus());
  await pressTableKey("ArrowDown");
  const group = document.querySelector<HTMLElement>('[role="menu"] [role="group"][aria-label="Оформление ячейки"]')!;
  expect(group).not.toBeNull();
  const menu = group.closest('[role="menu"]')!;
  expect(menu.textContent).toContain("Порог");
  expect(menu.textContent).not.toContain("Выберите цвет текста");
  expect(group.querySelector('[aria-pressed="true"]')?.getAttribute("aria-label")).toBe("Обычный текст");
  return group;
}

it("changes a threshold comparison in place without replacing its value, color or siblings", async () => {
  const initialSpec = tableWithHeadings();
  const numeric = initialSpec.columns[1];
  numeric.type = "number";
  const onColumnOptionsChange = vi.fn();
  const rules = [{ value: "1.25", color: "#123abc" }, { value: "50", color: "red" }];
  const render = (thresholds: TableColumnOptions["thresholds"]) => act(async () => root.render(createElement(Harness, {
    initialSpec, card: true, formattingActive: true, onColumnOptionsChange,
    layout: { ...visualTableLayout(initialSpec), columns: { [numeric.id]: { thresholds } } },
  })));
  await render(rules);
  await hoverTableGrips();
  await act(async () => button("Форматировать столбец").click());
  const group = await openConditionalFormatting();
  const menu = group.closest('[role="menu"]')!;
  const comparison = () => menu.querySelector<HTMLButtonElement>('[aria-label^="Условие порога 1"]')!;
  expect(comparison().querySelector(".table-threshold-symbol")?.textContent).toBe("≥");
  await chooseSelectOption(comparison(), "≠Не равно");
  const next = [{ ...rules[0], op: "neq" as const }, rules[1]];
  expect(onColumnOptionsChange).toHaveBeenCalledExactlyOnceWith(numeric.id, { thresholds: next });
  await render(next);
  expect(menu.isConnected).toBe(true);
  expect(comparison().querySelector(".table-threshold-symbol")?.textContent).toBe("≠");
  expect(menu.querySelector<HTMLInputElement>('[aria-label="Значение порога 1"]')!.value).toBe("1.25");
  expect(menu.querySelector('[aria-label^="Условие порога 2"] .table-threshold-symbol')?.textContent).toBe("≥");
});

it("offers a color scale for the numeric column selected by its grip, outside cell and row formatting", async () => {
  const initialSpec = tableWithHeadings();
  const numeric = initialSpec.columns[1];
  numeric.type = "number";
  const onColumnOptionsChange = vi.fn();
  const layout = visualTableLayout(initialSpec);
  await act(async () => root.render(createElement(Harness, {
    initialSpec, card: true, formattingActive: true, onColumnOptionsChange, layout,
  })));
  await hoverTableGrips();
  expect(button("Условное форматирование")).toBeUndefined();
  await act(async () => dataCell(0, 0).click());
  expect(button("Условное форматирование")).toBeUndefined();
  await act(async () => button("Форматировать строку").click());
  expect(button("Условное форматирование")).toBeUndefined();
  await act(async () => button("Форматировать столбец").click());
  const group = await openConditionalFormatting();
  expect(Array.from(group.querySelectorAll("button"), item => item.getAttribute("aria-label"))).toEqual([
    "Обычный текст", "Цвет текста", "Цвет фона", "Цветовая шкала", "Полоса значения",
  ]);
  await act(async () => group.querySelector<HTMLButtonElement>('[aria-label="Цветовая шкала"]')!.click());
  expect(onColumnOptionsChange.mock.calls).toEqual([[numeric.id, { display: "color-scale" }]]);
  await act(async () => root.render(createElement(Harness, {
    initialSpec, card: true, formattingActive: true, onColumnOptionsChange,
    layout: { ...layout, columns: { [numeric.id]: { display: "color-scale" } } },
  })));
  expect(button("Условное форматирование").getAttribute("aria-description")).toBe("Цветовая шкала");
  expect(group.querySelector('[aria-label="Цветовая шкала"]')?.getAttribute("aria-pressed")).toBe("true");
  const plain = group.querySelector<HTMLButtonElement>('[aria-label="Обычный текст"]')!;
  expect(plain.getAttribute("aria-pressed")).toBe("false");
  const menu = group.closest('[role="menu"]')!;
  expect(menu.querySelector('[aria-label="Цвет минимума"]')).not.toBeNull();
  expect(menu.querySelector('[aria-label="Цвет максимума"]')).not.toBeNull();
  expect(menu.textContent).not.toMatch(/#[a-f0-9]{6}|Чем ближе значение/i);
  await act(async () => plain.click());
  expect(onColumnOptionsChange).toHaveBeenLastCalledWith(numeric.id, { display: "auto" });
});

it("omits the color scale for a keyboard-selected text column and hides the menu for multiple columns", async () => {
  const initialSpec = tableWithHeadings();
  const onColumnOptionsChange = vi.fn();
  await act(async () => root.render(createElement(Harness, {
    initialSpec, card: true, formattingActive: true, onColumnOptionsChange,
  })));
  await hoverTableGrips();
  const api = getGridApi(host.querySelector<HTMLElement>(".ag-root-wrapper")!)!;
  await act(async () => api.setFocusedCell(0, initialSpec.columns[0].id));
  await vi.waitFor(() => expect(document.activeElement).toBe(dataCell(0, 0)));
  await pressTableKey("ArrowUp", { metaKey: true, shiftKey: true });
  expect(button("Условное форматирование")).toBeDefined();
  await pressTableKey("ArrowRight", { altKey: true, shiftKey: true });
  expect(button("Условное форматирование")).toBeUndefined();
  await pressTableKey("ArrowLeft", { altKey: true, shiftKey: true });
  const group = await openConditionalFormatting();
  expect(Array.from(group.querySelectorAll("button"), item => item.getAttribute("aria-label"))).toEqual([
    "Обычный текст", "Цвет текста", "Цвет фона",
  ]);
  await act(async () => group.querySelector<HTMLButtonElement>('[aria-label="Цвет фона"]')!.click());
  expect(onColumnOptionsChange).toHaveBeenCalledWith(initialSpec.columns[0].id, { display: "color-background" });
});

it("keeps slide column weights and cell nodes intact when selecting and deselecting a table", async () => {
  const initialSpec = tableWithHeadings();
  initialSpec.scrollable = true;
  const [text, flag] = initialSpec.columns;
  flag.type = "boolean";
  initialSpec.rows![0].values[text.id] = "Длинная подпись в несколько строк";
  const render = (editable: boolean) =>
    act(async () =>
      root.render(
        createElement(Harness, {
          initialSpec,
          card: true,
          editable,
          formattingActive: editable,
          presentationBackground: "#ffffff",
          layout: { version: 1, sourceSchema: "slide", wrap: true },
        }),
      ),
    );
  await render(false);
  const grid = host.querySelector<HTMLElement>(".ag-root-wrapper")!;
  const api = getGridApi(grid)!;
  expect(api.getGridOption("rowBuffer")).toBe(10);
  const defs = api.getGridOption("columnDefs");
  const cell = grid.querySelector(
    `.ag-row[row-index="0"] [col-id="${text.id}"]`,
  )!;
  const header = grid.querySelector(
    `.ag-header-cell[col-id="${text.id}"] .sql-table-column-title`,
  )!;
  const renders = evaluate.mock.calls.length;
  // Simulate the unequal weights produced by the content measurement pass.
  await act(async () => {
    api.applyColumnState({ state: [{ colId: text.id, flex: 3 }] });
  });
  for (const editable of [true, false, true]) {
    await render(editable);
    expect(api.getGridOption("columnDefs")).toBe(defs);
    expect(api.getColumn(text.id)?.getFlex()).toBe(3);
    expect(cell.isConnected).toBe(true);
    expect(header.isConnected).toBe(true);
    expect(header.querySelectorAll(".sql-table-column-action")).toHaveLength(1);
    expect(header.querySelectorAll("button")).toHaveLength(editable ? 2 : 0);
    expect(header.querySelectorAll('[aria-hidden="true"]')).toHaveLength(
      editable ? 0 : 1,
    );
    expect(Boolean(button(`Переименовать столбец ${text.name}`))).toBe(
      editable,
    );
    expect(header.querySelector(".sql-table-column-formula")).toBeNull();
    for (const label of ["Добавить строку", "Добавить столбец"]) {
      const control = button(label);
      expect(Boolean(control)).toBe(editable);
      if (!editable) continue;
      expect(control.getAttribute("aria-label")).toBe(label);
      expect(control.querySelector("svg")).not.toBeNull();
      expect(control.textContent).toBe("");
    }
    if (editable) await selectManualColumn(text);
    expect(Boolean(button(`Тип столбца ${text.name}`))).toBe(editable);
    expect(Boolean(button(`Сортировка: ${text.name}`))).toBe(editable);
    expect(
      grid.querySelector<HTMLInputElement>('input[type="checkbox"]')?.disabled,
    ).toBe(!editable);
    expect(evaluate.mock.calls).toHaveLength(renders);
  }
});
it("opens the same inspector from Alt-click and filters and reserves the formula editor for expressions", async () => {
  const inspect = vi.fn();
  await act(async () =>
    root.render(
      createElement(Harness, { card: true, onInspectSettings: inspect }),
    ),
  );
  const first = current.columns[0];
  await act(async () =>
    inspectColumn(button(`Переименовать столбец ${first.name}`)),
  );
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
async function openDeleteMenu() {
  const trigger = menuItem("Удалить")!;
  expect(trigger).toBeDefined();
  await act(async () => trigger.click());
  await vi.waitFor(() => expect(menuItem("Таблицу")).toBeDefined());
  return ["Строку", "Строки", "Столбец", "Столбцы", "Таблицу"].filter(label => !!menuItem(label));
}
function dataCell(row: number, column: number) {
  return host.querySelector<HTMLElement>(
    `.ag-row[row-index="${row}"] .ag-cell[col-id="${current.columns[column].id}"]`,
  )!;
}
it.each([false, true])("offers all three deletion targets only inside the selected cell (slide=%s)", async slide => {
  const initialSpec = createEmptyVisualTable();
  const value = slide ? {
    editor: true, start: 0, style: presentationTableStyle(undefined, undefined, "#ffffff"), report: vi.fn(),
  } : null;
  await act(async () => root.render(createElement(SlideTableContext.Provider, { value },
    createElement(Harness, { initialSpec, card: true, formattingActive: true, presentationBackground: slide ? "#ffffff" : undefined }),
  )));
  const cell = dataCell(0, 1);
  await act(async () => cell.click());
  await openCardMenu(cell);
  expect(menuItem("Удалить таблицу")).toBeUndefined();
  expect(await openDeleteMenu()).toEqual(["Строку", "Столбец", "Таблицу"]);
  await act(async () => menuItem("Столбец")!.click());
  expect(current.columns.map(c => c.id)).toEqual([initialSpec.columns[0].id, initialSpec.columns[2].id]);
  expect(current.rows).toEqual(initialSpec.rows);
});
it.each(["строку", "столбец"] as const)("limits deletion to the selected axis and the table for the %s grip", async axis => {
  await act(async () => root.render(createElement(Harness, { card: true, formattingActive: true })));
  await hoverTableGrips();
  const grip = button("Форматировать " + axis);
  const before = current;
  if (axis === "строку") {
    await act(async () => grip.click());
    await openCardMenu(dataCell(0, 0));
  } else {
    await openCardMenu(grip);
  }
  const command = axis === "строку" ? "Строку" : "Столбец";
  expect(await openDeleteMenu()).toEqual([command, "Таблицу"]);
  await act(async () => menuItem(command)!.click());
  if (axis === "строку") expect(current.rows).toEqual(before.rows!.slice(1));
  else expect(current.columns).toEqual(before.columns.filter((_, i) => i !== 1));
});
const groupDeletionCases = [
  { axis: "rows", command: "Строки", grip: "строку", key: "Delete" },
  { axis: "columns", command: "Столбцы", grip: "столбец", key: "Backspace" },
] as const;

it("removes two empty rows dragged across the entire table width with Backspace", async () => {
  const initialSpec = { ...tableWithRows(4), headerRow: true };
  initialSpec.columns = initialSpec.columns.slice(0, 2);
  const [above, , , below] = initialSpec.rows!;
  above.values[initialSpec.columns[0].id] = "Сверху";
  below.values[initialSpec.columns[1].id] = "Снизу";
  await act(async () => root.render(createElement(Harness, { initialSpec, card: true, formattingActive: true })));
  await hoverTableGrips();
  await act(async () => {
    dataCell(2, 1).dispatchEvent(tablePointer("pointerdown", 400, 205));
    for (const type of ["pointermove", "pointerup"])
      dataCell(1, 0).dispatchEvent(tablePointer(type, 200, 175));
  });
  expect(host.querySelector('.table-format-outline[data-selection="range"]')).not.toBeNull();
  expect((await pressTableKey("Backspace")).defaultPrevented).toBe(true);
  expect(current.rows).toEqual([above, below]);
  expect(current.columns).toEqual(initialSpec.columns);
  await pressTableKey("z", { metaKey: true });
  expect(current).toEqual(initialSpec);
});

it("clears a full-width rectangle before removing it on a fresh keypress", async () => {
  const initialSpec = tableWithRows(4);
  const first = initialSpec.rows![0];
  const column = initialSpec.columns[0].id;
  first.values[column] = "Тула";
  await dragBoardTableRange({ initialSpec });
  await pressTableKey("ArrowRight", { altKey: true, shiftKey: true });
  await pressTableKey("Backspace");
  expect(current.rows).toHaveLength(4);
  expect(current.edits).toEqual([{ rowId: first.id, columnId: column, value: null }]);
  await pressTableKey("Backspace", { repeat: true });
  expect(current.rows).toHaveLength(4);
  await pressTableKey("Delete");
  expectGroupRemoved(initialSpec, "rows");
});

it("keeps all rows and columns when the empty rectangle covers only part of each", async () => {
  const initialSpec = await dragBoardTableRange();
  await pressTableKey("Backspace");
  await pressTableKey("Backspace");
  expect(current).toBe(initialSpec);
});

it.each([true, false])("recognizes full-height rectangles only if every data row is covered (headings=%s)", async headerRow => {
  const initialSpec = { ...tableWithRows(2), headerRow };
  await dragBoardTableRange({ initialSpec });
  await pressTableKey("Backspace");
  if (headerRow) expectGroupRemoved(initialSpec, "columns");
  else expect(current).toBe(initialSpec);
});

async function selectWholeAxes(axis: "rows" | "columns") {
  await pressTableKey(axis === "rows" ? "ArrowRight" : "ArrowDown", { shiftKey: true, ctrlKey: true });
  expect(host.querySelector(".table-format-outline")?.getAttribute("data-selection")).toBe(axis);
}

function expectGroupRemoved(initialSpec: VisualTableSpec, axis: "rows" | "columns") {
  expect(current.rows).toEqual(axis === "rows" ? initialSpec.rows!.slice(2) : initialSpec.rows);
  expect(current.columns).toEqual(axis === "columns" ? initialSpec.columns.slice(2) : initialSpec.columns);
}

it.each(groupDeletionCases)("removes both selected $axis from the card menu in one undo step", async ({ axis, command }) => {
  mockManualCellEdits();
  const initialSpec = tableWithRows(3);
  initialSpec.edits = [{ rowId: initialSpec.rows![0].id, columnId: initialSpec.columns[0].id, value: "Москва" }];
  await dragBoardTableRange({ initialSpec });
  await selectWholeAxes(axis);
  await openCardMenu(dataCell(1, 1));
  expect(await openDeleteMenu()).toEqual([command, "Таблицу"]);
  await act(async () => menuItem(command)!.click());
  expectGroupRemoved(initialSpec, axis);
  expect(current.edits).toHaveLength(0);
  await openCardMenu();
  await act(async () => menuItem("Отменить изменение таблицы")!.click());
  expect(current).toEqual(initialSpec);
});

it.each(groupDeletionCases)("keeps the selected $axis when right-clicking a grip inside the group", async ({ axis, command, grip }) => {
  await dragBoardTableRange();
  await selectWholeAxes(axis);
  await act(async () => {
    dataCell(1, 1).dispatchEvent(new PointerEvent("pointermove", {
      bubbles: true, pointerType: "mouse", clientX: 400, clientY: 175,
    }));
  });
  const handle = button(`Форматировать ${grip}`);
  expect(handle.getAttribute("aria-pressed")).toBe("true");
  await openCardMenu(handle);
  expect(await openDeleteMenu()).toEqual([command, "Таблицу"]);
});

it.each(groupDeletionCases)("removes empty $axis immediately on a fresh $key press only", async ({ axis, key }) => {
  const initialSpec = await dragBoardTableRange();
  await selectWholeAxes(axis);
  await pressTableKey(key, { repeat: true });
  expect(current).toBe(initialSpec);
  expect((await pressTableKey(key)).defaultPrevented).toBe(true);
  expectGroupRemoved(initialSpec, axis);
});

it.each(groupDeletionCases)("clears mixed empty and populated $axis before removing them on the next $key", async ({ axis, key }) => {
  mockManualCellEdits();
  const initialSpec = tableWithRows(3);
  const rows = axis === "rows";
  // The only nonempty value lies beyond A2:B3 but inside the selected axes.
  const column = initialSpec.columns[rows ? 2 : 1];
  const row = initialSpec.rows![rows ? 1 : 2];
  column.type = rows ? "number" : "boolean";
  row.values[column.id] = rows ? 0 : false;
  const neighbour = initialSpec.columns[rows ? 0 : 2].id;
  initialSpec.rows![2].values[neighbour] = "Сосед";
  await dragBoardTableRange({ initialSpec });
  await selectWholeAxes(axis);
  expect((await pressTableKey(key)).defaultPrevented).toBe(true);
  const cleared = current;
  expect(cleared).toEqual({ ...initialSpec, edits: [{ rowId: row.id, columnId: column.id, value: null }] });
  await pressTableKey(key, { repeat: true });
  expect(current).toBe(cleared);
  expect(host.querySelector(".table-format-outline")?.getAttribute("data-selection")).toBe(axis);
  expect(document.activeElement).toBe(host.querySelector(".sql-table-grid"));

  expect((await pressTableKey(key)).defaultPrevented).toBe(true);
  expect(current.rows?.map(r => r.id)).toEqual(initialSpec.rows!.slice(rows ? 2 : 0).map(r => r.id));
  expect(current.columns).toEqual(initialSpec.columns.slice(rows ? 0 : 2));
  expect(current.rows!.at(-1)!.values).toEqual({ [neighbour]: "Сосед" });
  expect(current.edits).toHaveLength(0);
  await pressTableKey("z", { ctrlKey: true });
  expect(current).toEqual(cleared);
  await pressTableKey("z", { ctrlKey: true });
  expect(current).toEqual(initialSpec);
});

it("clears the only value of a column in the plain first row before dropping that column", async () => {
  const initialSpec = tableWithRows(2);
  const [first, selected, last] = initialSpec.columns;
  selected.name = "Москва";
  delete selected.autoName;
  await focusBoardTableCell(initialSpec, 0, 1);
  await pressTableKey("ArrowUp", { ctrlKey: true, shiftKey: true });
  await pressTableKey("Delete");
  expect(current.columns).toHaveLength(3);
  expect(current.columns[1]).toMatchObject({ id: selected.id, autoName: true });
  expect(host.querySelector('.table-format-outline[data-selection="column"]')).not.toBeNull();
  await pressTableKey("Delete");
  expect(current.columns).toEqual([first, last]);
});

it("does not delete rows whose only values are in a hidden column", async () => {
  const initialSpec = tableWithRows(3);
  const hidden = initialSpec.columns[2].id;
  initialSpec.rows![1].values[hidden] = "Скрытый текст";
  const layout = visualTableLayout(initialSpec);
  layout.columns = { [hidden]: { hidden: true } };
  await dragBoardTableRange({ initialSpec, layout });
  await selectWholeAxes("rows");
  await pressTableKey("Backspace");
  expect(current).toBe(initialSpec);
  expect(notify).toHaveBeenCalledWith(expect.stringContaining("скрытых столбцах"), "error");
});

it("clears the plain first row as data before removing it together with the next row", async () => {
  mockManualCellEdits();
  const initialSpec = tableWithRows(3);
  const column = initialSpec.columns[0];
  column.name = "Москва";
  delete column.autoName;
  const [first, second] = initialSpec.rows!;
  first.values[column.id] = "Тула";
  second.values[column.id] = "Казань";
  await focusBoardTableCell(initialSpec, 0, 0);
  await pressTableKey("ArrowRight", { metaKey: true, shiftKey: true });
  await pressTableKey("ArrowUp", { altKey: true, shiftKey: true });
  await pressTableKey("Backspace");
  expect(current.columns[0]).toMatchObject({ id: column.id, autoName: true });
  expect(current.edits).toEqual([{ rowId: first.id, columnId: column.id, value: null }]);
  expect(current.rows).toEqual(initialSpec.rows);
  expect(host.querySelector('.table-format-outline[data-selection="rows"]')).not.toBeNull();
  await pressTableKey("Backspace");
  expect(current.columns[0].name).toBe("Казань");
  expect(current.rows).toEqual(initialSpec.rows!.slice(2));
});

it("deletes the plain first row together with the anchor row and restores both on undo", async () => {
  const initialSpec = tableWithRows(3);
  const column = initialSpec.columns[0].id;
  initialSpec.rows![1].values[column] = "Казань";
  await focusBoardTableCell(initialSpec, 0, 0);
  await pressTableKey("ArrowRight", { metaKey: true, shiftKey: true });
  await pressTableKey("ArrowUp", { altKey: true, shiftKey: true });
  expect(document.activeElement).toBe(dataCell(0, 0));
  expect((await pressTableKey("Backspace")).defaultPrevented).toBe(true);
  expect(current.columns[0].name).toBe("Казань");
  expect(current.rows).toEqual(initialSpec.rows!.slice(2));
  await pressTableKey("z", { metaKey: true });
  expect(current).toEqual(initialSpec);
});

it("keeps manual rows intact when their selection includes SQL results", async () => {
  const initialSpec = sqlSpec();
  await focusBoardTableCell(initialSpec, 1, 0);
  await pressTableKey("ArrowRight", { ctrlKey: true, shiftKey: true });
  await pressTableKey("ArrowUp", { altKey: true, shiftKey: true });
  expect((await pressTableKey("Delete")).defaultPrevented).toBe(true);
  expect(current).toBe(initialSpec);
  expect(notify).toHaveBeenCalledWith(expect.stringContaining("SQL"), "error");
  await openCardMenu(dataCell(1, 0));
  expect(await openDeleteMenu()).toEqual(["Строки", "Таблицу"]);
  expect(menuItem("Строки")?.getAttribute("aria-disabled")).toBe("true");
});

it("protects the last visible column and keeps deletion shortcuts off the board", async () => {
  const initialSpec = tableWithRows(3);
  const layout = visualTableLayout(initialSpec);
  layout.columns = { [initialSpec.columns[2].id]: { hidden: true } };
  const onKeyDown = vi.fn();
  await dragBoardTableRange({ initialSpec, layout, onKeyDown });
  const api = getGridApi(host.querySelector<HTMLElement>(".ag-root-wrapper")!)!;
  expect(api.getAllDisplayedColumns()).toHaveLength(2);
  await selectWholeAxes("columns");
  for (const key of ["Delete", "Backspace"]) {
    expect((await pressTableKey(key)).defaultPrevented).toBe(true);
    expect(current).toBe(initialSpec);
  }
  expect(onKeyDown).not.toHaveBeenCalled();
});

function mockManualCellEdits() {
  const evaluateRows = evaluate.getMockImplementation()!;
  evaluate.mockImplementation(async ({ table }: { table: VisualTableSpec }) => {
    const result: VisualTableResult = await evaluateRows({ table });
    const rows = result.rows.map(row => ({ ...row, values: { ...row.values } }));
    for (const { rowId, columnId, value } of table.edits) {
      const row = rows.find(row => row.id === rowId);
      if (row) row.values[columnId] = value;
    }
    return { ...result, rows };
  });
}

function tableForCopy(headerRow: boolean) {
  const initialSpec = { ...tableWithRows(3), headerRow };
  initialSpec.columns.forEach((column, index) => {
    const letter = ["A", "B", "C"][index];
    column.name = letter + "1";
    delete column.autoName;
    initialSpec.rows!.forEach((row, i) => { row.values[column.id] = letter + (i + 2); });
  });
  return initialSpec;
}

async function expectCopiedTableText(shortcut: KeyboardEventInit, text: string) {
  await pressTableKey("c", shortcut);
  // jsdom does not dispatch the browser's copy event for a synthetic keydown.
  const copy = new Event("copy", { bubbles: true, cancelable: true });
  const clipboard = new Map<string, string>();
  Object.defineProperty(copy, "clipboardData", { value: { setData: clipboard.set.bind(clipboard) } });
  await act(async () => { document.activeElement!.dispatchEvent(copy); });
  expect(copy.defaultPrevented).toBe(true);
  expect(clipboard.get("text/plain")).toBe(text);
  return clipboard.get("text/plain")!;
}

it.each([false, true])("copies a rectangle, whole columns and the table as TSV (headings=%s)", async headerRow => {
  const initialSpec = tableForCopy(headerRow);
  await dragBoardTableRange({ initialSpec });
  await expectCopiedTableText({ ctrlKey: true }, "A2\tB2\nA3\tB3");
  await selectWholeAxes("columns");
  const body = "A2\tB2\nA3\tB3\nA4\tB4";
  await expectCopiedTableText({ metaKey: true }, headerRow ? body : "A1\tB1\n" + body);
  await pressTableKey("ArrowRight", { metaKey: true, shiftKey: true });
  await expectCopiedTableText({ ctrlKey: true }, "A1\tB1\tC1\nA2\tB2\tC2\nA3\tB3\tC3\nA4\tB4\tC4");
  expect(current).toBe(initialSpec);
});

it("copies complete rows without headings and uses edited values", async () => {
  mockManualCellEdits();
  const initialSpec = tableForCopy(true);
  const [first, second] = initialSpec.rows!;
  const [a, b] = initialSpec.columns;
  initialSpec.edits = [
    { rowId: first.id, columnId: a.id, value: "Москва" },
    { rowId: second.id, columnId: b.id, value: null },
  ];
  await dragBoardTableRange({ initialSpec });
  await selectWholeAxes("rows");
  await expectCopiedTableText({ metaKey: true }, "Москва\tB2\tC2\nA3\t\tC3");
  expect(current).toBe(initialSpec);
});

it("copies the selected rectangle from its context menu even after the grid loses focus", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  await dragBoardTableRange({ initialSpec: tableForCopy(false) });
  await openCardMenu(dataCell(1, 0));
  await act(async () => menuItem("Скопировать выделение")!.click());
  expect(writeText).toHaveBeenCalledWith("A2\tB2\nA3\tB3");
});

it("copies the cleared selection and honors a second fresh press before recalculation completes", async () => {
  const initialSpec = tableWithRows(2);
  initialSpec.rows![0].values[initialSpec.columns[0].id] = "Москва";
  await focusBoardTableCell(initialSpec, 0, 0);
  await pressTableKey("ArrowRight", { metaKey: true, shiftKey: true });
  const evaluateRows = evaluate.getMockImplementation()!;
  const pending = Promise.withResolvers<void>();
  evaluate.mockImplementationOnce(async request => {
    await pending.promise;
    return evaluateRows(request);
  });
  try {
    await pressTableKey("Delete");
    expect(current.rows).toHaveLength(2);
    await expectCopiedTableText({ metaKey: true }, "\t\t");
    await pressTableKey("Delete");
    expect(current.rows).toEqual(initialSpec.rows!.slice(1));
  } finally {
    await act(async () => pending.resolve());
  }
});

it("copies a real column heading or the whole header when explicitly selected", async () => {
  await focusBoardTableCell(tableForCopy(true), 0, 1);
  await pressTableKey("ArrowUp");
  await expectCopiedTableText({ ctrlKey: true }, "B1");
  await pressTableKey("ArrowLeft", { ctrlKey: true, shiftKey: true });
  await expectCopiedTableText({ metaKey: true }, "A1\tB1\tC1");
});

async function pasteTableText(text: string, shortcut: KeyboardEventInit = { metaKey: true }) {
  const cell = document.activeElement!;
  expect(cell.matches(".ag-cell")).toBe(true);
  await pressTableKey("v", shortcut);
  expect(document.activeElement).toBe(cell);
  const paste = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(paste, "clipboardData", {
    value: { types: ["text/plain"], getData: (type: string) => type === "text/plain" ? text : "" },
  });
  await act(async () => { cell.dispatchEvent(paste); });
  expect(paste.defaultPrevented).toBe(true);
}

function displayedTableValues() {
  const api = getGridApi(host.querySelector<HTMLElement>(".ag-root-wrapper")!)!;
  return Array.from({ length: api.getDisplayedRowCount() }, (_, index) => {
    const row = api.getDisplayedRowAtIndex(index)!.data;
    return api.getAllDisplayedColumns().map(column => row.values[column.getColId()] ?? "");
  });
}

it("pastes TSV from B4 through E6, growing both axes and undoing the entire paste at once", async () => {
  mockManualCellEdits();
  const initialSpec = tableForCopy(false);
  await focusBoardTableCell(initialSpec, 2, 1);
  const before = displayedTableValues();
  await pasteTableText("Москва\tМай\tПн\tСевер\nТула\tИюнь\tВт\tЮг\nКазань\tИюль\tСр\tВосток");
  expect(current.columns).toHaveLength(5);
  expect(current.rows).toHaveLength(5);
  expect(current.columns.slice(0, 3)).toEqual(initialSpec.columns);
  expect(current.rows!.slice(0, 3).map(row => row.id)).toEqual(initialSpec.rows!.map(row => row.id));
  expect(displayedTableValues()).toEqual([
    ["A2", "B2", "C2", "", ""],
    ["A3", "B3", "C3", "", ""],
    ["A4", "Москва", "Май", "Пн", "Север"],
    ["", "Тула", "Июнь", "Вт", "Юг"],
    ["", "Казань", "Июль", "Ср", "Восток"],
  ]);
  await pressTableKey("z", { metaKey: true });
  expect(current).toEqual(initialSpec);
  expect(displayedTableValues()).toEqual(before);
});

it("pastes a copied rectangle over overlapping cells without splitting quoted fields", async () => {
  mockManualCellEdits();
  const initialSpec = tableForCopy(false);
  const [a, b] = initialSpec.columns;
  const multiline = 'Текст "в кавычках"\nи продолжение';
  const tabbed = "Лево\tПраво";
  initialSpec.rows![0].values[b.id] = multiline;
  initialSpec.rows![1].values[a.id] = tabbed;
  await dragBoardTableRange({ initialSpec });
  const copied = await expectCopiedTableText(
    { metaKey: true }, 'A2\t"Текст ""в кавычках""\nи продолжение"\n"Лево\tПраво"\tB3',
  );
  const api = getGridApi(host.querySelector<HTMLElement>(".ag-root-wrapper")!)!;
  await act(async () => api.setFocusedCell(1, b.id));
  await vi.waitFor(() => {
    expect(document.activeElement).toBe(dataCell(1, 1));
    expect(host.querySelector('.table-format-outline[data-selection="cell"]')).not.toBeNull();
  });
  await pasteTableText(copied, { ctrlKey: true });
  expect(displayedTableValues()).toEqual([
    ["A2", multiline, "C2"],
    [tabbed, "A2", multiline],
    ["A4", tabbed, "B3"],
  ]);
});

it("rejects a paste with a late numeric error without applying earlier fields or adding rows or columns", async () => {
  mockManualCellEdits();
  const initialSpec = tableWithRows(2);
  const [, text, number] = initialSpec.columns;
  number.type = "number";
  initialSpec.rows![1].values = { [text.id]: "До вставки", [number.id]: "12" };
  await focusBoardTableCell(initialSpec, 1, 1);
  const before = displayedTableValues();
  await pasteTableText("Замена\t42\tНовый столбец\nНовая строка\tНе число\tКонец");
  expect(notify).toHaveBeenCalledWith(expect.stringContaining("Строка 2"), "error");
  expect(host.textContent).not.toContain("вставляемого диапазона");
  expect(current).toBe(initialSpec);
  expect(displayedTableValues()).toEqual(before);
});

it.each([
  { key: "Delete", undo: { ctrlKey: true } },
  { key: "Backspace", undo: { metaKey: true } },
])("clears A2:B3 with $key, keeping its formatting and selection, and restores all values in one undo", async ({ key, undo }) => {
  mockManualCellEdits();
  const initialSpec = tableWithRows(3);
  const [a, b] = initialSpec.columns;
  const [first, second, neighbour] = initialSpec.rows!;
  first.values = { [a.id]: "Москва", [b.id]: "Апрель" };
  second.values = { [a.id]: "Казань", [b.id]: "Июнь" };
  neighbour.values[a.id] = "Тула";
  initialSpec.edits = [{ rowId: first.id, columnId: b.id, value: "Май" }];
  initialSpec.formatting = [
    { target: { kind: "cell", rowId: first.id, columnId: a.id }, style: { italic: true } },
  ];
  await dragBoardTableRange({ initialSpec });
  const text = () => [0, 1].flatMap(row => [0, 1].map(col => dataCell(row, col).textContent));
  const before = ["Москва", "Май", "Казань", "Июнь"];
  expect(text()).toEqual(before);
  expect((await pressTableKey(key)).defaultPrevented).toBe(true);
  const cleared = [first, second].flatMap(row =>
    [a, b].map(col => ({ rowId: row.id, columnId: col.id, value: null })),
  );
  expect(current.edits).toHaveLength(4);
  expect(current).toEqual({ ...initialSpec, edits: expect.arrayContaining(cleared) });
  expect(text()).toEqual(["", "", "", ""]);
  expect(dataCell(2, 0).textContent).toBe("Тула");
  expect(dataCell(0, 0).style.fontStyle).toBe("italic");
  const outline = host.querySelector<HTMLElement>('.table-format-outline[data-selection="range"]')!;
  expect([outline.style.left, outline.style.top, outline.style.width, outline.style.height])
    .toEqual(["100px", "130px", "400px", "60px"]);
  expect(document.activeElement).toBe(host.querySelector(".sql-table-grid"));
  await pressTableKey("z", undo);
  expect(current).toEqual(initialSpec);
  expect(text()).toEqual(before);
});

it("clears only the focused cell on Backspace without starting a text editor", async () => {
  mockManualCellEdits();
  const initialSpec = tableWithRows(2);
  const [a, b] = initialSpec.columns;
  const row = initialSpec.rows![1];
  row.values = { [a.id]: "Тула", [b.id]: "Май" };
  const api = await focusBoardTableCell(initialSpec, 1, 1);
  expect((await pressTableKey("Backspace")).defaultPrevented).toBe(true);
  expect(current.edits).toEqual([{ rowId: row.id, columnId: b.id, value: null }]);
  expect(dataCell(1, 0).textContent).toBe("Тула");
  expect(dataCell(1, 1).textContent).toBe("");
  expect(api.getEditingCells()).toHaveLength(0);
  expect(document.activeElement).toBe(dataCell(1, 1));
  expect(host.querySelector('.table-format-outline[data-selection="cell"]')).not.toBeNull();
});

it.each(["ArrowRight", "ArrowDown"])("clears a narrow Alt+Shift+%s range without removing an axis", async key => {
  const initialSpec = tableWithRows(2);
  const [a, b] = initialSpec.columns;
  const [first, second] = initialSpec.rows!;
  first.values = { [a.id]: "A2", [b.id]: "B2" };
  second.values = { [a.id]: "A3", [b.id]: "B3" };
  await focusBoardTableCell(initialSpec, 0, 0);
  await pressTableKey(key, { altKey: true, shiftKey: true });
  await pressTableKey("Delete");
  expect(current).toEqual({ ...initialSpec, edits: [
    { rowId: first.id, columnId: a.id, value: null },
    key === "ArrowRight"
      ? { rowId: first.id, columnId: b.id, value: null }
      : { rowId: second.id, columnId: a.id, value: null },
  ] });
});

it("clears a manual first-row value and the cell below in one operation without breaking references", async () => {
  const initialSpec = tableWithRows(2);
  const [a, b] = initialSpec.columns;
  a.name = "Город";
  delete a.autoName;
  b.formula = '"Город"';
  initialSpec.rows![0].values[a.id] = "Москва";
  await focusBoardTableCell(initialSpec, 0, 0);
  await pressTableKey("ArrowUp", { altKey: true, shiftKey: true });
  await pressTableKey("Backspace");
  expect(current.columns[0]).toMatchObject({ id: a.id, autoName: true });
  expect(current.columns[1].formula).toBe('"' + current.columns[0].name + '"');
  expect(current.edits).toEqual([{ rowId: initialSpec.rows![0].id, columnId: a.id, value: null }]);
  await pressTableKey("z", { ctrlKey: true });
  expect(current).toEqual(initialSpec);
});

it("overrides SQL and calculated values locally while preserving their definitions", async () => {
  const initialSpec = sqlSpec();
  await focusBoardTableCell(initialSpec, 0, 0);
  await pressTableKey("ArrowRight", { altKey: true, shiftKey: true });
  await pressTableKey("Delete");
  expect(current).toEqual({ ...initialSpec, edits: initialSpec.columns.map(column => ({
    rowId: initialSpec.sourceResultSetId + ":0", columnId: column.id, value: null,
  })) });
});

it("leaves Delete and Backspace to the active cell text editor", async () => {
  const initialSpec = tableWithRows(2);
  const columnId = initialSpec.columns[0].id;
  initialSpec.rows![0].values[columnId] = "Исходное значение";
  const api = await focusBoardTableCell(initialSpec, 0, 0);
  await act(async () => api.startEditingCell({ rowIndex: 0, colKey: columnId }));
  const input = dataCell(0, 0).querySelector("textarea")!;
  await act(async () => enterFormula(input, "Черновик"));
  for (const key of ["Delete", "Backspace"]) {
    expect(document.activeElement).toBe(input);
    expect((await pressTableKey(key)).defaultPrevented).toBe(false);
    expect(current).toBe(initialSpec);
  }
  expect(api.getEditingCells()).toHaveLength(1);
  await act(async () => api.stopEditing(true));
});

it("leaves an empty rectangular range intact without writing null edits", async () => {
  const initialSpec = await dragBoardTableRange();
  await pressTableKey("Delete");
  expect(current).toBe(initialSpec);
});

it("does not offer column deletion on a plain first row outside the selection", async () => {
  await act(async () => root.render(createElement(Harness, { card: true, formattingActive: true })));
  await act(async () => dataCell(0, 1).click());
  await openCardMenu(host.querySelector<HTMLElement>(".ag-header-cell[col-id]")!);
  expect(menuItem("Удалить столбец")).toBeUndefined();
  expect(menuItem("Удалить")).toBeUndefined();
  expect(menuItem("Удалить таблицу")).toBeDefined();
});
it("never promotes a hidden row on a continuation slide", async () => {
  const value = {
    editor: true, start: 1, style: presentationTableStyle(undefined, undefined, "#ffffff"), report: vi.fn(),
  };
  await act(async () => root.render(createElement(SlideTableContext.Provider, { value },
    createElement(Harness, { card: true, formattingActive: true, presentationBackground: "#ffffff" }),
  )));
  const first = host.querySelector<HTMLElement>(".ag-header-cell[col-id]")!;
  await act(async () => first.click());
  await openCardMenu(first);
  expect(await openDeleteMenu()).toEqual(["Столбец", "Таблицу"]);
});
it("treats a selected plain first row cell as a cell and promotes the following row on delete", async () => {
  const initialSpec = createEmptyVisualTable();
  initialSpec.rows![0].values[initialSpec.columns[0].id] = "Вторая";
  await act(async () => root.render(createElement(Harness, { card: true, formattingActive: true, initialSpec })));
  const first = host.querySelector<HTMLElement>(".ag-header-cell[col-id]")!;
  await act(async () => first.click());
  await openCardMenu(first);
  expect(await openDeleteMenu()).toEqual(["Строку", "Столбец", "Таблицу"]);
  await act(async () => menuItem("Строку")!.click());
  expect(current.columns[0].name).toBe("Вторая");
  expect(current.rows).toEqual(initialSpec.rows!.slice(1));
  await openCardMenu();
  await act(async () => menuItem("Отменить изменение таблицы")!.click());
  expect(current).toEqual(initialSpec);
});
it.each([[0, 1, "Строку"], [1, 0, "Столбец"], [1, 1, null]] as const)(
  "never chooses an arbitrary axis in a range ending at %i,%i", async (row, column, command) => {
    await act(async () => root.render(createElement(Harness, { card: true, formattingActive: true })));
    await hoverTableGrips();
    const end = dataCell(row, column);
    await act(async () => {
      dataCell(0, 0).dispatchEvent(tablePointer("pointerdown", 200, 145));
      end.dispatchEvent(tablePointer("pointerup", column ? 400 : 200, row ? 175 : 145));
    });
    await openCardMenu(end);
    if (command) expect(await openDeleteMenu()).toEqual([command, "Таблицу"]);
    else {
      expect(menuItem("Удалить")).toBeUndefined();
      expect(menuItem("Удалить таблицу")).toBeDefined();
    }
  },
);
it("offers row deletion only for a selected manual cell and protects SQL source rows", async () => {
  const spec = sqlSpec();
  spec.rows!.push({ id: "second", values: { price: "50" } });
  await act(async () =>
    root.render(createElement(Harness, { card: true, formattingActive: true, initialSpec: spec })),
  );
  const clickRow = (index: number) =>
    openCardMenu(
      host.querySelector<HTMLElement>(
        `.ag-row[row-index="${index}"] [col-id="price"]`,
      )!,
    );
  const api = getGridApi(host.querySelector<HTMLElement>(".ag-root-wrapper")!)!;
  await act(async () => api.setFocusedCell(2, "price"));
  await vi.waitFor(() => expect(host.querySelector('[data-selection="cell"]')).not.toBeNull());
  await clickRow(2);
  expect(await openDeleteMenu()).toEqual(["Строку", "Таблицу"]);
  await act(async () => menuItem("Строку")!.click());
  expect(current.rows?.map((row) => row.id)).toEqual(["manual"]);
  await act(async () => api.setFocusedCell(1, "price"));
  await clickRow(0);
  // Delayed focus events must not retarget the menu to the editable row.
  await act(async () => {
    api.dispatchEvent({ type: "cellFocused", ...api.getFocusedCell()! });
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  await vi.waitFor(() => {
    expect(menuItem("Фильтры таблицы")).toBeDefined();
    expect(menuItem("Удалить")).toBeUndefined();
    expect(menuItem("Удалить таблицу")).toBeDefined();
  });
  expect(current.rows?.map((row) => row.id)).toEqual(["manual"]);
});
it("restores only the selected formula cell and supports undo", async () => {
  const initialSpec = createEmptyVisualTable();
  const [label, subtotal] = initialSpec.columns;
  subtotal.type = "number";
  subtotal.formula = "10 + 5";
  const [first, second] = initialSpec.rows!;
  const edits = [
    { rowId: first.id, columnId: label.id, value: "Позиция" },
    { rowId: first.id, columnId: subtotal.id, value: "11" },
    { rowId: second.id, columnId: subtotal.id, value: null },
  ];
  initialSpec.edits = edits;
  await act(async () =>
    root.render(createElement(Harness, { card: true, formattingActive: true, initialSpec })),
  );
  const cell = (index: number, id: string) =>
    host.querySelector<HTMLElement>(
      `.ag-row[row-index="${index}"] [col-id="${id}"]`,
    )!;
  expect(cell(0, label.id).classList.contains("sql-table-overridden")).toBe(
    false,
  );
  expect(cell(1, subtotal.id).classList.contains("sql-table-overridden")).toBe(
    true,
  );
  const api = getGridApi(host.querySelector<HTMLElement>(".ag-root-wrapper")!)!;
  await act(async () => api.setFocusedCell(1, subtotal.id));
  await openCardMenu(cell(1, subtotal.id));
  await vi.waitFor(() => expect(menuItem("Вернуть формулу")).toBeDefined());
  await act(async () => menuItem("Вернуть формулу")!.click());
  expect(current.edits).toEqual(edits.slice(0, 2));
  expect(current.columns[1].formula).toBe(subtotal.formula);
  expect(cell(1, subtotal.id).classList.contains("sql-table-overridden")).toBe(
    false,
  );
  await openCardMenu(cell(1, subtotal.id));
  await vi.waitFor(() => expect(menuItem("Вернуть формулу")).toBeUndefined());
  await act(async () => menuItem("Отменить изменение таблицы")!.click());
  expect(current.edits).toEqual(edits);
  expect(cell(1, subtotal.id).classList.contains("sql-table-overridden")).toBe(
    true,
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
it("adds rows and typed columns through the menu without hover controls on a board card", async () => {
  const initialSpec = { ...createEmptyVisualTable(), rows: [] };
  await act(async () => root.render(createElement(Harness, { card: true, initialSpec })));
  expect(host.querySelector(".sql-table-edge-action")).toBeNull();
  await openCardMenu();
  await act(async () => menuItem("Добавить строку")!.click());
  expect(current.rows).toHaveLength(1);
  await openCardColumnTypes();
  for (const label of ["Текст", "Число", "Да / нет", "Формула"])
    expect(menuItem(label)).toBeDefined();
  await act(async () => menuItem("Текст")!.click());
  expect(current.columns.at(-1)).toMatchObject({ name: "Столбец 4", type: "text" });
  await openCardColumnTypes();
  await act(async () => menuItem("Формула")!.click());
  const editor = host.querySelector(".sql-column-editor")!;
  expect(editor.querySelector("h2")?.textContent).toBe("Новый столбец");
  await cancelFormula(editor);
  expect(current.columns).toHaveLength(4);
});
it("keeps insertion controls available in the expanded editor", async () => {
  const initialSpec = { ...createEmptyVisualTable(), scrollable: true };
  await act(async () => root.render(createElement(Harness, { card: true, initialSpec })));
  await openCardMenu();
  await act(async () => menuItem("Развернуть таблицу")!.click());
  expect(host.querySelector(".sql-table-expanded .sql-table-grid")!.hasAttribute("data-table-scrollable")).toBe(false);
  expect(getGridApi(host.querySelector<HTMLElement>(".sql-table-expanded .ag-root-wrapper")!)!.getGridOption("rowBuffer")).toBe(10);
  expect(button("Прокрутка таблицы")).toBeUndefined();
  const addRow = button("Добавить строку");
  const addColumn = button("Добавить столбец");
  expect(addRow).toBeDefined();
  expect(addRow.textContent).toBe("Строка");
  expect(addColumn).toBeDefined();
  for (const control of [addRow, addColumn]) {
    expect(control.disabled).toBe(false);
    expect(control.classList.contains("nodrag")).toBe(true);
    expect(control.closest(".board-sql-table")).not.toBeNull();
    expect(control.closest(".sql-table-grid")).toBeNull();
    expect(control.closest(".sql-table-expanded")).not.toBeNull();
  }
  const rows = current.rows!.length;
  await act(async () => addRow.click());
  expect(current.rows).toHaveLength(rows + 1);
  const before = current;
  const menu = await openNewColumnMenu(addColumn);
  const types = menu.querySelectorAll<HTMLElement>('[role^="menuitem"]');
  expect(Array.from(types, (item) => item.textContent)).toEqual([
    "Текст",
    "Число",
    "Да / нет",
    "Формула",
  ]);
  const text = types[0];
  expect(document.activeElement).toBe(text);
  await act(async () => {
    text.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  expect(menu.isConnected).toBe(false);
  expect(current).toEqual(before);
  const reopened = await openNewColumnMenu(addColumn);
  await act(async () => {
    host
      .querySelector(".board-workspace")!
      .dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, composed: true }),
      );
  });
  expect(reopened.isConnected).toBe(false);
  expect(current).toEqual(before);
  const added = await addEmptyColumn("Текст", addColumn);
  const reopen = await selectManualColumn(added);
  expect(reopen.closest(".board-table-surface-expanded")).not.toBeNull();
  expect(reopen.getAttribute("aria-expanded")).toBe("false");
  await act(async () => reopen.click());
  await columnTypeMenu();
  expect(reopen.getAttribute("aria-expanded")).toBe("true");
  expect(document.activeElement).toBe(menuItem("Текст"));
  expect(menuItem("Текст")!.getAttribute("role")).toBe("menuitemradio");
  expect(menuItem("Текст")!.getAttribute("aria-checked")).toBe("true");
  await act(async () => menuItem("Число")!.click());
  expect(current.columns[3]).toEqual({ ...added, type: "number" });
  expect(host.querySelector('[role="menu"]')).toBeNull();
  expect(button(`Тип столбца ${added.name}`).getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(button(`Тип столбца ${added.name}`));
});

it("leaves empty text and number cells blank and respects a configured placeholder", async () => {
  const initialSpec = createEmptyVisualTable();
  const [text, number, custom] = initialSpec.columns;
  number.type = "number";
  initialSpec.rows![0].values[text.id] = null;
  const layout = { ...visualTableLayout(initialSpec), columns: { [custom.id]: { nullText: "Нет данных" } } };
  await act(async () =>
    root.render(createElement(Harness, { initialSpec, layout })),
  );
  const api = getGridApi(host.querySelector<HTMLElement>(".ag-root-wrapper")!)!;
  const first = (id: string) =>
    api.getCellValue({
      rowNode: api.getDisplayedRowAtIndex(0)!,
      colKey: id,
      useFormatter: true,
    });
  expect(first(text.id)).toBe("");
  expect(first(number.id)).toBe("");
  expect(first(custom.id)).toBe("Нет данных");
  expect(first((await addEmptyColumn("Число")).id)).toBe("");
});

it("wraps saved manual text without widening the column unless wrapping is disabled", async ({ onTestFinished }) => {
  vi.stubGlobal("CanvasRenderingContext2D", class {});
  const canvas = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    measureText: (text: string) => ({ width: text.length * 10 }),
  } as unknown as CanvasRenderingContext2D);
  onTestFinished(() => { canvas.mockRestore(); });

  const initialSpec = createEmptyVisualTable();
  const { id } = initialSpec.columns[0];
  initialSpec.rows![0].values[id] = "Длинный текст, который не должен раздвигать столбцы";
  const render = (layout: TableSpec) => act(async () =>
    root.render(createElement(Harness, { initialSpec, layout })),
  );
  const layout = visualTableLayout(initialSpec);
  await render(layout);
  const api = getGridApi(host.querySelector<HTMLElement>(".ag-root-wrapper")!)!;
  const column = () => api.getColumn(id)!;
  expect(column().getColDef()).toMatchObject({ wrapText: true, autoHeight: true });
  await vi.waitFor(() =>
    expect(preferredColumnWidth(column())).toBe(minimumColumnWidth(column())),
  );

  await render({ ...layout, wrap: false });
  expect(column().getColDef().wrapText).toBe(false);
  await vi.waitFor(() => expect(preferredColumnWidth(column())).toBeGreaterThan(300));
});

it("edits multiline text inside the cell and restores its height on Escape", async () => {
  let measure!: () => void;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly callback: () => void) {}
      observe(target: Element) {
        if (target.classList.contains("sql-table-cell-editor"))
          measure = this.callback;
      }
      unobserve() {}
      disconnect() {}
    },
  );
  const initialSpec = createEmptyVisualTable();
  const { id, name } = initialSpec.columns[0];
  initialSpec.rows![0].values[id] = "Строка";
  await act(async () => root.render(createElement(Harness, { initialSpec })));
  const api = getGridApi(host.querySelector<HTMLElement>(".ag-root-wrapper")!)!;
  const row = api.getDisplayedRowAtIndex(0)!;
  const originalHeight = row.rowHeight!;
  const cell = host.querySelector<HTMLElement>(
    `.ag-row[row-index="0"] [col-id="${id}"]`,
  )!;
  await act(async () => api.startEditingCell({ rowIndex: 0, colKey: id }));
  const editor = cell.querySelector<HTMLElement>(".sql-table-cell-editor")!;
  const input = editor.querySelector("textarea")!;
  expect(input.getAttribute("aria-label")).toBe(name);
  expect(input.value).toBe("Строка");
  expect(document.activeElement).toBe(input);
  const draft = "Строка\nДругая строка\n";
  await act(async () => {
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        shiftKey: true,
        bubbles: true,
      }),
    );
    let lines = 3;
    Object.defineProperty(editor, "offsetHeight", { get: () => originalHeight * lines });
    enterFormula(input, draft);
    // input must move the next row even before ResizeObserver delivers.
    expect(row.rowHeight).toBeGreaterThanOrEqual(originalHeight * lines);
    expect(api.getDisplayedRowAtIndex(1)?.rowTop).toBe(row.rowHeight);
    lines = 4;
    measure();
    expect(row.rowHeight).toBeGreaterThanOrEqual(originalHeight * lines);
    expect(document.activeElement).toBe(input);
  });
  expect(editor.dataset.text).toBe(draft);
  expect(row.rowHeight).toBeGreaterThan(originalHeight);
  expect(current.edits).toHaveLength(0);
  await act(async () => {
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    // AG Grid defers cancellation until after keyboard event dispatch.
    await vi.waitFor(() => expect(editor.isConnected).toBe(false));
  });
  expect(row.rowHeight).toBe(originalHeight);
  expect(current.edits).toHaveLength(0);
  await act(async () => api.startEditingCell({ rowIndex: 0, colKey: id }));
  await act(async () => {
    enterFormula(cell.querySelector("textarea")!, draft);
    api.stopEditing();
  });
  expect(current.edits).toEqual([
    { rowId: initialSpec.rows![0].id, columnId: id, value: draft },
  ]);
});
it("keeps the submitted text visible as the editor closes and rolls back only on failure", async () => {
  const initialSpec = createEmptyVisualTable();
  const { id } = initialSpec.columns[0];
  const original = "До правки";
  const next = "Длинный текст, который занимает несколько строк внутри одной ячейки";
  initialSpec.rows![0].values[id] = original;
  await act(async () => root.render(createElement(Harness, {
    initialSpec, layout: visualTableLayout(initialSpec),
  })));
  const api = getGridApi(host.querySelector<HTMLElement>(".ag-root-wrapper")!)!;
  const cell = () => host.querySelector<HTMLElement>(
    `.ag-row[row-index="0"] [col-id="${id}"]`,
  )!;
  const refresh = Promise.withResolvers<VisualTableResult>();
  evaluate.mockReturnValueOnce(refresh.promise);
  await act(async () => api.startEditingCell({ rowIndex: 0, colKey: id }));
  await act(async () => {
    enterFormula(cell().querySelector("textarea")!, next);
    api.stopEditing();
    // The grid must see the new value even before React updates the page.
    expect(api.getDisplayedRowAtIndex(0)?.data.values[id]).toBe(next);
  });
  expect(host.querySelector(".sql-table-grid")?.getAttribute("aria-busy")).toBe("true");
  expect(cell().textContent).toBe(next);
  expect(initialSpec.rows![0].values[id]).toBe(original);
  await act(async () => refresh.reject(new Error("Не удалось пересчитать таблицу")));
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
  expect(cell().textContent).toBe(original);
});

it("toggles an empty checkbox with one click and can undo the edit separately", async () => {
  await act(async () => root.render(createElement(Harness)));
  const { id } = await addEmptyColumn("Да / нет");
  const checkbox = host.querySelector<HTMLInputElement>(
    `.ag-row[row-index="0"] .ag-cell[col-id="${id}"] input[type="checkbox"]`,
  )!;
  expect(checkbox.disabled).toBe(false);
  expect(checkbox.checked).toBe(false);
  expect(current.edits).toHaveLength(0);
  const cell = checkbox.closest(".ag-cell");
  await act(async () => {
    checkbox.focus();
    checkbox.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(document.activeElement).toBe(cell);
  expect(current.edits).toEqual([
    { rowId: current.rows![0].id, columnId: id, value: true },
  ]);
  expect(host.querySelector(".sql-table-overridden")).toBeNull();
  await act(async () => button("Отменить изменение таблицы").click());
  expect(current.columns.at(-1)?.id).toBe(id);
  expect(current.edits).toHaveLength(0);
});

it.each([true, false])(
  "shows boolean values as checkboxes (editable: %s)",
  async (editable) => {
    const initialSpec = tableWithRows(3);
    const column = initialSpec.columns[0];
    column.type = "boolean";
    initialSpec.rows![0].values[column.id] = true;
    initialSpec.rows![1].values[column.id] = false;
    initialSpec.rows![2].values[column.id] = null;
    await act(async () =>
      root.render(createElement(Harness, { initialSpec, editable })),
    );
    const boxes = host.querySelectorAll<HTMLInputElement>(
      `.ag-cell[col-id="${column.id}"] input[type="checkbox"]`,
    );
    expect(boxes[0].checked).toBe(true);
    expect(boxes[1].checked).toBe(false);
    expect(boxes[2].checked).toBe(false);
    expect(boxes[0].disabled).toBe(!editable);
    await act(async () => {
      boxes[0].click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(current.edits).toEqual(
      editable
        ? [{ rowId: current.rows![0].id, columnId: column.id, value: false }]
        : [],
    );
  },
);

it("undoes and redoes adding a typed column in one step in the expanded table", async () => {
  await act(async () => root.render(createElement(Harness)));
  await act(async () => button("Развернуть таблицу").click());
  const original = current;
  await addEmptyColumn("Да / нет");
  const typed = current;
  const undo = button("Отменить изменение таблицы");
  expect(undo.disabled).toBe(false);
  await act(async () => undo.click());
  expect(current).toEqual(original);
  expect(undo.disabled).toBe(true);
  await act(async () => button("Повторить изменение таблицы").click());
  expect(current).toEqual(typed);
});
it("changes a pasted column to numeric after its old text was cleared and undoes it in one step", async () => {
  mockManualCellEdits();
  const initialSpec = tableWithHeadings();
  const column = initialSpec.columns[1];
  await focusBoardTableCell(initialSpec, 1, 1);
  await pasteTableText("1,5\nСтарый текст");
  const api = getGridApi(host.querySelector<HTMLElement>(".ag-root-wrapper")!)!;
  await act(async () => api.setFocusedCell(2, column.id));
  await vi.waitFor(() => expect(document.activeElement).toBe(dataCell(2, 1)));
  await pressTableKey("Backspace");
  expect(displayedTableValues().map(row => row[1])).toEqual(["", "1,5", ""]);
  const cleared = current;
  await pressTableKey("ArrowUp", { metaKey: true, shiftKey: true });
  await act(async () => button(`Тип столбца ${column.name}`).click());
  await act(async () => menuItem("Число")!.click());
  expect(current.columns[1].type).toBe("number");
  expect(displayedTableValues().map(row => row[1])).toEqual(["", "1.5", ""]);
  expect(notify).not.toHaveBeenCalled();
  await openCardMenu();
  await act(async () => menuItem("Отменить изменение таблицы")!.click());
  expect(current).toEqual(cleared);
});
it("keeps a manually entered value when an incompatible type is selected", async () => {
  await act(async () => root.render(createElement(Harness, { formattingActive: true })));
  const added = await addEmptyColumn("Текст");
  const api = getGridApi(host.querySelector<HTMLElement>(".ag-root-wrapper")!)!;
  await act(async () => api.setFocusedCell(0, added.id));
  const paste = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(paste, "clipboardData", {
    value: { getData: () => "Комментарий" },
  });
  await act(async () =>
    host.querySelector(".board-sql-table")!.dispatchEvent(paste),
  );
  expect(current.edits).toEqual([
    { rowId: current.rows![0].id, columnId: added.id, value: "Комментарий" },
  ]);
  const filled = current;
  const trigger = await selectManualColumn(added);
  await act(async () => trigger.click());
  await act(async () => menuItem("Число")!.click());
  expect(current).toEqual(filled);
  expect(notify).toHaveBeenCalledWith(expect.stringContaining("Проверьте значения в ячейках"), "error");
  expect(host.textContent).not.toContain("Проверьте значения в ячейках");
});
it("creates a distinct column name even if the default differs only in case", async () => {
  const initialSpec = createEmptyVisualTable();
  initialSpec.columns[0].name = "СТОЛБЕЦ 4";
  await act(async () =>
    root.render(createElement(Harness, { initialSpec, formattingActive: true })),
  );
  await openNewColumnMenu();
  await act(async () => menuItem("Число")!.click());
  expect(current.columns.at(-1)?.name).toBe("Столбец 5");
  const trigger = await selectManualColumn(current.columns.at(-1)!);
  await act(async () => trigger.click());
  expect((await columnTypeMenu()).getAttribute("aria-label")).toBe(
    "Тип столбца Столбец 5",
  );
});
it("discards a new formula without creating a column or an undo entry", async () => {
  await act(async () => root.render(createElement(Harness)));
  const before = current;
  await openNewColumnMenu();
  await act(async () => menuItem("Формула")!.click());
  const editor = host.querySelector(
    '[role="dialog"][aria-label="Редактор столбца"]',
  )!;
  const name = editor.querySelector<HTMLInputElement>('[aria-label="Название столбца"]')!;
  expect(name.value).toBe("");
  expect(name.placeholder).toBe("Столбец 4");
  const expression = editor.querySelector<HTMLTextAreaElement>(
    '[aria-label="SQL-выражение столбца"]',
  )!;
  await act(async () => enterFormula(expression, "1 + 1"));
  expect(current).toEqual(before);
  await cancelFormula(editor);
  expect(current).toEqual(before);
  expect(button("Отменить изменение таблицы").disabled).toBe(true);
});
it("keeps the expression when a manual column takes a pending formula's name", async () => {
  await act(async () => root.render(createElement(Harness)));
  const openFormula = async () => {
    await openNewColumnMenu();
    await act(async () => menuItem("Формула")!.click());
    return host.querySelector<HTMLTextAreaElement>(
      '[aria-label="SQL-выражение столбца"]',
    )!;
  };
  const expression = await openFormula();
  await act(async () => enterFormula(expression, "1 + 1"));
  await act(async () => {
    host
      .querySelector(".board-workspace")!
      .dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, composed: true }),
      );
  });
  await addEmptyColumn("Текст");
  expect((await openFormula()).value).toBe("1 + 1");
  const name = host.querySelector<HTMLInputElement>('[aria-label="Название столбца"]')!;
  expect(name.value).toBe("");
  expect(name.placeholder).toBe("Столбец 5");
});
it.each(["new", "existing"])(
  "commits a formula only on save and undoes it in one step (%s column)",
  async (mode) => {
    const initialSpec = tableWithHeadings();
    initialSpec.columns[1].type = initialSpec.columns[2].type = "number";
    await act(async () => root.render(createElement(Harness, { formattingActive: true, initialSpec })));
    if (mode === "existing") {
      const added = await addEmptyColumn("Число");
      const trigger = await selectManualColumn(added);
      await act(async () => trigger.click());
      await columnTypeMenu();
    } else await openNewColumnMenu();
    const before = current;
    await act(async () => menuItem("Формула")!.click());
    const picker = host.querySelector('[aria-label="Тип результата"]')!;
    expect(picker.querySelector('[aria-pressed="true"]')?.textContent).toBe(
      "Число",
    );
    const submit = host.querySelector<HTMLButtonElement>(
      '.sql-column-editor [type="submit"]',
    )!;
    expect(submit.disabled).toBe(true);
    const expression = host.querySelector<HTMLTextAreaElement>(
      '[aria-label="SQL-выражение столбца"]',
    )!;
    expect(
      picker.compareDocumentPosition(expression) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    const formula = '"Столбец 2" + "Столбец 3"';
    await act(async () => enterFormula(expression, formula));
    expect(current).toEqual(before);
    await act(async () => submit.click());
    expect(current.columns).toHaveLength(4);
    expect(current.columns.at(-1)).toMatchObject({
      id: before.columns[3]?.id ?? expect.any(String),
      name: "Столбец 4",
      autoName: true,
      type: "number",
      formula,
    });
    expect(button("Формула столбца Столбец 4")).toBeDefined();
    expect(button("Тип столбца Столбец 4")).toBeUndefined();
    await act(async () => button("Отменить изменение таблицы").click());
    expect(current).toEqual(before);
    if (mode === "existing") await selectManualColumn(current.columns[3]);
  },
);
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
  { zoom: 1, row: 2, shiftKey: false, cancel: false, slide: false },
  { zoom: 0.5, row: 4, shiftKey: true, cancel: false, slide: true },
  { zoom: 0.5, row: 2, shiftKey: true, cancel: true, slide: false },
  { zoom: 1, row: 3, shiftKey: false, cancel: false, slide: true, onRule: true },
  { zoom: 0.5, row: 0, shiftKey: false, cancel: false, slide: true, headerEdge: true },
])("resizes from row $row at zoom $zoom (Shift: $shiftKey, Escape: $cancel)", async ({
  zoom, row, shiftKey, cancel, slide, onRule, headerEdge,
}) => {
  const initialSpec = tableWithRows(5);
  for (const column of initialSpec.columns) column.width = 200;
  await act(async () => root.render(createElement(Harness, {
    initialSpec, card: true, formattingActive: true,
    presentationBackground: slide ? "#ffffff" : undefined,
  })));
  const grid = host.querySelector<HTMLElement>(".sql-table-grid")!;
  const api = getGridApi(grid.querySelector<HTMLElement>(".ag-root-wrapper")!)!;
  const [first, second] = current.columns.map(({ id }) => api.getColumn(id)!);
  // The grid, its headers and the hit row share the same scaled screen bounds.
  const place = (element: Element, x: number, y: number, width: number, height: number) => {
    vi.spyOn(element, "getBoundingClientRect").mockReturnValue(
      new DOMRect(100 + x * zoom, 100 + y * zoom, width * zoom, height * zoom),
    );
    Object.defineProperty(element, "offsetWidth", { configurable: true, value: width });
  };
  place(grid, 0, 0, 600, 180);
  place(grid.querySelector(".ag-header")!, 0, 0, 600, 30);
  place(grid.querySelector(".ag-grid-viewport")!, 0, 30, 600, 150);
  const cells = current.columns.slice(0, 2).map(({ id }, index) => {
    const header = grid.querySelector(`.ag-header-cell[col-id="${id}"]`)!;
    const cell = grid.querySelector(`.ag-row[row-index="${row}"] .ag-cell[col-id="${id}"]`)!;
    place(header, index * 200, 0, 200, 30);
    place(cell, index * 200, 30 + row * 30, 200, 30);
    return cell;
  });
  // Start one screen pixel either side of the same column divider.
  const x = 100 + 200 * zoom + (shiftKey || headerEdge ? 1 : -1);
  const y = 100 + (headerEdge ? 15 : (onRule ? 60 : 45) + row * 30) * zoom;
  const target = headerEdge
    ? grid.querySelector(`.ag-header-cell[col-id="${second.getColId()}"]`)!
    : onRule ? cells[0].closest(".ag-row")! : cells[shiftKey ? 1 : 0];
  await act(async () => {
    target.dispatchEvent(new PointerEvent("pointermove", {
      bubbles: true, pointerType: "mouse", clientX: x, clientY: y,
    }));
    expect(grid.hasAttribute("data-column-resize")).toBe(true);
    target.dispatchEvent(tablePointer("pointerdown", x, y, shiftKey));
    document.dispatchEvent(tablePointer("pointermove", x + 40 * zoom, y, shiftKey));
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  const expected = [240, shiftKey ? 160 : 200];
  const widths = () => [first.getActualWidth(), second.getActualWidth()];
  expect(widths()).toEqual(expected);
  expect(current.columns.map(c => c.width)).toEqual([200, 200, 200]);
  expect(host.querySelector(".table-format-outline")).toBeNull();
  await act(async () => {
    if (cancel) document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    document.dispatchEvent(tablePointer("pointerup", x + 40 * zoom, y, shiftKey));
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(widths()).toEqual(cancel ? [200, 200] : expected);
  expect(current.columns.map(c => c.width)).toEqual(cancel ? [200, 200, 200] : [...expected, 200]);
  expect(grid.hasAttribute("data-column-resize")).toBe(false);
});

it.each([
  { shiftKey: false, finish: "pointerup", adjacentWidth: 220 },
  { shiftKey: true, finish: "pointerup", adjacentWidth: 180 },
  { shiftKey: true, finish: "pointercancel", adjacentWidth: 180 },
] as const)(
  "drags a column boundary at 50% canvas zoom (Shift: $shiftKey, $finish)",
  async ({ shiftKey, finish, adjacentWidth }) => {
    const initialSpec = createEmptyVisualTable();
    initialSpec.columns[1].width = 220;
    await act(async () =>
      root.render(createElement(Harness, { card: true, initialSpec })),
    );
    const api = getGridApi(
      host.querySelector<HTMLElement>(".ag-root-wrapper")!,
    )!;
    const [first, second] = initialSpec.columns.map(({ id }) =>
      api.getColumn(id)!,
    );
    const header = host.querySelector<HTMLElement>(
      `.ag-header-cell[col-id="${first.getColId()}"]`,
    )!;
    const grip = header.querySelector<HTMLElement>(".ag-header-cell-resize")!;
    const startWidth = first.getActualWidth();
    // jsdom has no layout. Supply the header's screen bounds at the canvas zoom.
    vi.spyOn(header, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 0, first.getActualWidth() / 2, 18),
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
    expect(current.columns.map((column) => column.width)).toEqual([
      undefined,
      220,
      undefined,
    ]);

    await act(async () => {
      document.dispatchEvent(pointer(finish, 120));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    if (finish === "pointerup") {
      expect(current.columns.map((column) => column.width)).toEqual([
        startWidth + 40,
        adjacentWidth,
        undefined,
      ]);
    } else {
      expect(current.columns.map((column) => column.width)).toEqual([
        undefined,
        220,
        undefined,
      ]);
      expect(first.getFlex()).toBe(1);
      expect(second.getActualWidth()).toBe(220);
    }
  },
);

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
  const initialSpec = createResultVisualTable({
    id: "11111111-1111-4111-8111-111111111111",
    columns: [{ id: "price", name: "Цена", type: "Int64" }],
  });
  await act(async () =>
    root.render(
      createElement(Harness, { initialSpec, editable: false, allowReaderSort: true }),
    ),
  );
  const column = current.columns[0];
  await act(async () => button(`Сортировка: ${column.name}`).click());
  expect(evaluate.mock.lastCall?.[0].table.sort).toEqual({
    columnId: column.id,
    direction: "asc",
  });
  expect(current.sort).toBeUndefined();
  expect(button(`Переименовать столбец ${column.name}`)).toBeUndefined();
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
  await act(async () =>
    inspectColumn(button(`Переименовать столбец ${first.name}`)),
  );
  const sidebar = host.querySelector('[aria-label="Редактор столбца"]')!;
  expect(sidebar).not.toBeNull();
  expect(sidebar.closest(".react-flow__viewport")).toBeNull();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(host.querySelector(".ag-root-wrapper")).toBe(grid);
  const name = sidebar.querySelector<HTMLInputElement>(
    '[aria-label="Название столбца"]',
  )!;
  expect(name.value).toBe("");
  expect(name.placeholder).toBe(first.name);
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(name, "Черновик названия");
    name.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () =>
    inspectColumn(button(`Переименовать столбец ${second.name}`)),
  );
  expect(
    host.querySelector<HTMLInputElement>('[aria-label="Название столбца"]')!
      .placeholder,
  ).toBe(second.name);
  await act(async () =>
    inspectColumn(button(`Переименовать столбец ${first.name}`)),
  );
  expect(
    host.querySelector<HTMLInputElement>('[aria-label="Название столбца"]')!
      .value,
  ).toBe("Черновик названия");
  expect(current.columns[0].name).toBe(first.name);
  expect(host.querySelector(".ag-root-wrapper")).toBe(grid);
});
it("sorts without opening a sidebar and Escape closes only the column editor", async () => {
  await act(async () => root.render(createElement(Harness, { initialSpec: tableWithHeadings() })));
  const first = current.columns[0];
  await act(async () => button(`Сортировка: ${first.name}`).click());
  expect(current.sort?.columnId).toBe(first.id);
  expect(host.querySelector('[aria-label="Редактор столбца"]')).toBeNull();
  await act(async () => button("Развернуть таблицу").click());
  await act(async () =>
    inspectColumn(button(`Переименовать столбец ${first.name}`)),
  );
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
        createElement(
          "div",
          { className: "board-canvas" },
          ...tables.map((spec, key) =>
            createElement(SqlTableView, {
              key,
              spec,
              editable: true,
              formattingActive: key === 1,
              onChange: vi.fn(),
            }),
          ),
        ),
      ),
    ),
  );
  const grids = host.querySelectorAll(".board-sql-table");
  const openFirst = (index: number) =>
    inspectColumn(
      grids[index].querySelector<HTMLButtonElement>("[data-column-name]")!,
    );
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
      .placeholder,
  ).toBe(tables[1].columns[0].name);
  await act(async () => openFirst(0));
  expect(host.querySelectorAll('[aria-label="Редактор столбца"]')).toHaveLength(
    1,
  );
  expect(
    host.querySelector<HTMLInputElement>('[aria-label="Название столбца"]')!
      .value,
  ).toBe("Черновик первой таблицы");
  const trigger = await selectManualColumn(tables[1].columns[0], grids[1]);
  await act(async () => trigger.click());
  await columnTypeMenu();
  await act(async () => menuItem("Формула")!.click());
  const editors = host.querySelectorAll(".sql-column-editor");
  expect(editors).toHaveLength(1);
  expect(editors[0].getAttribute("aria-label")).toBe("Редактор формулы");
  expect(editors[0].querySelector("h2")?.textContent).toBe("Столбец 1");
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
      inspectColumn(
        board.querySelector<HTMLButtonElement>("[data-column-name]")!,
      ),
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
it.each([
  { sql: false, total: 21, scrollable: undefined, active: false },
  { sql: true, total: 20, scrollable: undefined, active: false },
  { sql: true, total: 21, scrollable: undefined, active: true },
  { sql: false, total: 21, scrollable: true, active: true },
  { sql: true, total: 21, scrollable: false, active: false },
])("toggles card scrolling without recalculating (SQL=$sql, rows=$total, saved=$scrollable)", async ({
  sql, total, scrollable, active,
}) => {
  const initialSpec = sql ? sqlSpec() : createEmptyVisualTable();
  initialSpec.scrollable = scrollable;
  evaluate.mockResolvedValueOnce({
    columns: initialSpec.columns, rows: initialSpec.rows, summaries: {},
    sourceRowCount: sql ? 100 : 0, totalRowCount: total,
    offset: 0, limit: 500, sql: "", parameters: [], elapsedMs: 1,
  });
  const render = (formattingActive: boolean) => act(async () =>
    root.render(createElement(Harness, { initialSpec, card: true, formattingActive })),
  );
  const toggle = () => host.querySelector<HTMLButtonElement>(
    '[aria-label="Форматирование таблицы"] button[aria-label="Прокрутка таблицы"]',
  );
  const activeGrid = () => getGridApi(host.querySelector<HTMLElement>(".ag-root-wrapper")!)!;
  const check = (enabled: boolean) => {
    expect(toggle()?.getAttribute("aria-pressed")).toBe(String(enabled));
    expect(host.querySelector(".sql-table-grid")!.getAttribute("data-table-scrollable")).toBe(String(enabled));
    expect(activeGrid().getGridOption("suppressHorizontalScroll")).toBe(!enabled);
    expect(activeGrid().getGridOption("rowBuffer")).toBe(enabled ? 2 : 10);
  };
  await render(false);
  expect(toggle()).toBeNull();
  const calls = evaluate.mock.calls.length;
  await render(true);
  expect(current.scrollable).toBe(scrollable);
  check(active);
  const api = activeGrid();
  await act(async () => toggle()!.click());
  expect(current.scrollable).toBe(!active);
  check(!active);
  expect(activeGrid()).toBe(api);
  expect(evaluate.mock.calls).toHaveLength(calls);
});
it("renders the first page without forcing a second cell render", async () => {
  const initialSpec = sqlSpec();
  let resolve!: (page: VisualTableResult) => void;
  evaluate.mockReturnValueOnce(new Promise<VisualTableResult>(done => { resolve = done; }));
  await act(async () => root.render(createElement(Harness, { card: true, initialSpec })));
  const api = getGridApi(host.querySelector<HTMLElement>(".ag-root-wrapper")!)!;
  const refresh = vi.spyOn(api, "refreshCells");
  await act(async () => resolve({
    columns: initialSpec.columns, rows: initialSpec.rows!, summaries: { price: "30" },
    sourceRowCount: 0, totalRowCount: 1, offset: 0, limit: 500,
    sql: "", parameters: [], elapsedMs: 1,
  }));
  expect(host.querySelector('.ag-row[row-index="0"] [col-id="price"]')?.textContent).toBe("30");
  expect(api.getPinnedBottomRowCount()).toBe(1);
  expect(refresh).not.toHaveBeenCalledWith(expect.objectContaining({ force: true }));
});
it("shows every SQL row from the top after turning scrolling off on a later page", async () => {
  const initialSpec = sqlSpec();
  const rows = Array.from({ length: 602 }, (_, i) => ({
    id: `${initialSpec.sourceResultSetId}:${i}`, values: { price: String(i) },
  }));
  evaluate.mockImplementation(async ({ offset, limit }) => ({
    columns: initialSpec.columns, rows: rows.slice(offset, offset + limit), summaries: {},
    sourceRowCount: rows.length, totalRowCount: rows.length, offset, limit,
    sql: "", parameters: [], elapsedMs: 1,
  }));
  await act(async () => root.render(createElement(Harness, { card: true, formattingActive: true, initialSpec })));
  const api = getGridApi(host.querySelector<HTMLElement>(".ag-root-wrapper")!)!;
  await act(async () => button("Следующие строки").click());
  expect(api.getDisplayedRowAtIndex(0)?.data.values.price).toBe("500");
  await act(async () => button("Прокрутка таблицы").click());
  expect(api.getDisplayedRowCount()).toBe(602);
  expect(api.getGridOption("suppressMaxRenderedRowRestriction")).toBe(true);
  expect(api.getDisplayedRowAtIndex(0)?.data.values.price).toBe("0");
  expect(api.getDisplayedRowAtIndex(601)?.data.values.price).toBe("601");
  expect(host.querySelector(".sql-table-pages")).toBeNull();
  await act(async () => button("Прокрутка таблицы").click());
  expect(api.getDisplayedRowCount()).toBe(500);
  expect(host.querySelector(".sql-table-pages")).not.toBeNull();
});
it("shows the formula action only on calculated columns in a SQL result", async () => {
  const initialSpec = sqlSpec();
  await act(async () =>
    root.render(createElement(Harness, { initialSpec, formattingActive: true })),
  );
  showFormattingLayer(host);
  for (const { id, name, formula: expression } of initialSpec.columns) {
    const cell = host.querySelector<HTMLElement>(
      `.ag-row[row-index="0"] .ag-cell[col-id="${id}"]`,
    )!;
    await act(async () => cell.click());
    expect(host.querySelector(".table-format-bar")).not.toBeNull();
    expect(button(`Тип столбца ${name}`)).toBeUndefined();
    const formula = button(`Формула столбца ${name}`);
    if (!expression) {
      expect(formula).toBeUndefined();
      continue;
    }
    expect(formula.closest(".ag-header-cell")?.getAttribute("col-id")).toBe(id);
    expect(formula.textContent).toBe("ƒ");
  }
});
it("adds a manual column from the SQL card menu and keeps it when formula editing is cancelled", async () => {
  const initialSpec = sqlSpec();
  await act(async () =>
    root.render(createElement(Harness, { card: true, initialSpec, formattingActive: true })),
  );
  await openCardColumnTypes();
  await act(async () => menuItem("Число")!.click());
  const added = current.columns.at(-1)!;
  expect(added).toMatchObject({ type: "number", name: "Столбец 3", autoName: true });
  expect(current.sourceResultSetId).toBe(initialSpec.sourceResultSetId);
  const trigger = await selectManualColumn(added);
  await act(async () => trigger.click());
  const menu = await columnTypeMenu();
  const formula = menuItem("Формула")!;
  expect(formula.getAttribute("role")).toBe("menuitem");
  await act(async () => formula.click());
  expect(menu.isConnected).toBe(false);
  const editor = host.querySelector(
    '[role="dialog"][aria-label="Редактор формулы"]',
  )!;
  expect(editor.querySelector("h2")?.textContent).toBe(added.name);
  expect(
    host.querySelector(
      `[col-id="${added.id}"] .sql-table-column-header.is-editing`,
    ),
  ).not.toBeNull();
  const expression = editor.querySelector<HTMLTextAreaElement>(
    '[aria-label="SQL-выражение столбца"]',
  )!;
  expect(expression.value).toBe("");
  await act(async () => enterFormula(expression, "Цена * 3"));
  await cancelFormula(editor);
  await vi.waitFor(() =>
    expect(document.activeElement).toBe(button("Тип столбца Столбец 3")),
  );
  expect(current.columns).toEqual([...initialSpec.columns, added]);
  await openCardMenu();
  await act(async () => menuItem("Отменить изменение таблицы")!.click());
  expect(current).toEqual(initialSpec);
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
  await act(async () =>
    root.render(createElement(Harness, { initialSpec: table })),
  );
  const api = getGridApi(host.querySelector<HTMLElement>(".ag-root-wrapper")!)!;
  await act(async () => api.setFocusedCell(1, "price"));
  await act(async () => button("Формула столбца Итог").click());
  const preview = host.querySelector('[aria-label="Результат формулы"]');
  expect(preview?.textContent).toBe("= 40");
  expect(host.querySelector(".sql-formula-preview-position")?.textContent).toBe(
    "2 из 2",
  );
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
    host.querySelector(
      '[col-id="price"] .sql-table-column-header.is-referenced',
    ),
  ).not.toBeNull();
  expect(button("Формула столбца Цена")).toBeUndefined();
  await act(async () => button("Формула столбца Итог").click());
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
    expect(button("Формула столбца Цена")).toBeUndefined();
    expect(inspect).not.toHaveBeenCalled();
    expect(popover.querySelector("h2")?.textContent).toBe("Итог");
    const expression = popover.querySelector<HTMLTextAreaElement>(
      '[aria-label="SQL-выражение столбца"]',
    )!;
    expect(expression.value).toBe("Цена * 2");
    expect(expression.readOnly).toBe(false);
    await act(async () => enterFormula(expression, "Цена * 3"));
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
it("starts a formula from the SQL header menu without changing the source column", async () => {
  const spec = sqlSpec();
  spec.columns[0].name = 'Цена "нетто"';
  spec.columns[1].formula = '"Цена ""нетто""" * 2';
  await act(async () =>
    root.render(createElement(Harness, { card: true, formattingActive: true, initialSpec: spec })),
  );
  // jsdom has no layout. Give the grid a viewport for its third header.
  host.querySelector<HTMLElement>(".ag-grid-viewport")!.style.width = "720px";
  expect(button('Формула столбца Цена "нетто"')).toBeUndefined();
  await openCardMenu(host.querySelector<HTMLElement>('.ag-header-cell[col-id="price"]')!);
  await act(async () => menuItem("Добавить столбец по формуле")!.click());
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
  expect(button('Формула столбца Цена "нетто"')).toBeUndefined();
  await vi.waitFor(() =>
    expect(button('Формула столбца Цена "нетто" (формула)')).toBeDefined(),
  );
});
it(
  "toggles the formula popover and keeps its draft after an outside click",
  async () => {
    await act(async () =>
      root.render(createElement(Harness, { initialSpec: sqlSpec() })),
    );
    const trigger = button("Формула столбца Итог");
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
      enterFormula(input, "Цена * 4");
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
it("keeps the expanded table open while editing a boolean filter from the keyboard", async () => {
  const initialSpec = createEmptyVisualTable();
  const flag = initialSpec.columns[1];
  flag.type = "boolean";
  await act(async () => root.render(createElement(Harness, { initialSpec })));
  await act(async () => button("Развернуть таблицу").click());
  await act(async () => button("Фильтры таблицы").click());
  await chooseSelectOption(button("Столбец фильтра"), flag.name);
  await chooseSelectOption(button("Условие фильтра"), "равно");
  const trigger = button("Значение фильтра");
  const submit = trigger.form!.querySelector<HTMLButtonElement>(
    '[type="submit"]',
  )!;
  expect(submit.disabled).toBe(true);
  await chooseSelectOption(trigger, "Да");
  expect(submit.disabled).toBe(false);
  await chooseSelectOption(trigger, "Выберите значение");
  expect(submit.disabled).toBe(true);
  await chooseSelectOption(trigger, "Нет");
  await act(async () => {
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
  });
  expect(host.querySelector(".board-table-surface-expanded")).not.toBeNull();
  expect(current.filters).toBeUndefined();
  await act(async () => submit.click());
  expect(current.filters).toEqual([
    { columnId: flag.id, op: "eq", value: "false" },
  ]);
});

it("prevents submitting an invalid numeric filter without changing the grid", async () => {
  await act(async () =>
    root.render(createElement(Harness, { initialSpec: sqlSpec() })),
  );
  await act(async () => button("Фильтры таблицы").click());
  const form = host.querySelector<HTMLFormElement>(".sql-table-filters form")!;
  await chooseSelectOption(button("Условие фильтра"), "больше");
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
  const source = () =>
    host.querySelector('.ag-row[row-index="0"] [col-id="price"]')!;
  expect(source().classList.contains("sql-table-source-cell")).toBe(true);
  expect(source().classList.contains("sql-table-overridden")).toBe(false);
  await act(async () => api.setFocusedCell(0, "price"));
  const paste = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(paste, "clipboardData", {
    value: { getData: () => "999" },
  });
  await act(async () => source().dispatchEvent(paste));
  expect(current.edits).toEqual([
    {
      rowId: `${sqlSpec().sourceResultSetId}:0`,
      columnId: "price",
      value: "999",
    },
  ]);
  expect(source().classList.contains("sql-table-overridden")).toBe(true);
  await act(async () => button("Отменить изменение таблицы").click());
  expect(current.edits).toHaveLength(0);
  expect(source().classList.contains("sql-table-overridden")).toBe(false);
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
  await render({
    ...layout,
    columns: { price: { display: "bar" }, total: { display: "color-scale" } },
  });
  expect(evaluate.mock.lastCall?.[0].rangeColumns).toEqual(["price", "total"]);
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
      root.render(
        createElement(Harness, {
          initialSpec: sqlSpec(),
          layout: {
            version: 1,
            sourceSchema: "test",
            columns: { price: { align: "right" } },
            appearance,
          },
        }),
      ),
    );
  await render();
  const table = host.querySelector<HTMLElement>(".board-sql-table")!;
  const wrapper = table.querySelector<HTMLElement>(".ag-root-wrapper")!;
  const api = getGridApi(wrapper)!;
  const header = () =>
    table.querySelector<HTMLElement>('[data-column-name="price"]')!;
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
  expect(table.style.getPropertyValue("--table-header-font-family")).toContain(
    "Georgia",
  );
  expect(table.style.getPropertyValue("--table-row-font-family")).toContain(
    "JetBrains Mono",
  );
  expect(api.getGridOption("headerHeight")).toBe(52);
  expect(api.getGridOption("rowHeight")).toBe(38);
  expect(table.style.getPropertyValue("--table-row-align")).toBe("left");
  const cell = table.querySelector<HTMLElement>(
    '.ag-row[row-index="0"] [col-id="price"]',
  )!;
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
  expect(button("Добавить строку").textContent).toBe("Строка");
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
  await openCardMenu();
  await act(async () => menuItem("Добавить строку")!.click());
  const api = getGridApi(host.querySelector<HTMLElement>(".ag-root-wrapper")!)!;
  expect(current.rows).toHaveLength(2);
  expect(current.filters).toBeUndefined();
  expect(current.sort).toBeUndefined();
  expect(evaluate.mock.calls.at(-1)![0].offset).toBe(500);
  expect(
    api.getDisplayedRowAtIndex(api.getFocusedCell()!.rowIndex)?.data?.id,
  ).toBe(current.rows!.at(-1)!.id);
  expect(notify).toHaveBeenCalledWith(expect.stringContaining("Фильтры и сортировка сняты"), "info");
  expect(host.textContent).not.toContain("Фильтры и сортировка сняты");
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
