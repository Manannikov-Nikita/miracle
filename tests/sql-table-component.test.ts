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
import { visualTableLayout } from "../src/shared/board-table-layout";
import {
  minimumColumnWidth,
  preferredColumnWidth,
} from "../src/client/board/board-table-column-sizing";
import SqlTableView from "../src/client/board/SqlTableView";
import BoardCardMenu from "../src/client/board/BoardCardMenu";
import { BoardActions } from "../src/client/board/ArtifactNode";
import { chooseSelectOption } from "./helpers/select";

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
  formattingActive = false,
  onKeyDown,
  initialSpec,
  layout,
  onInspectSettings,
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
    createElement("div", { className: "board-canvas" }, content),
  );
}
beforeEach(() => {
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

it("shows a Markdown copy error on a board card and clears it silently on retry", async () => {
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
  expect(host.querySelector(".sql-table-row-notice")?.textContent).toContain(
    "Не удалось скопировать таблицу",
  );
  await copy();
  expect(writeText).toHaveBeenCalledTimes(2);
  expect(writeText).toHaveBeenLastCalledWith(
    expect.stringContaining("| Столбец 1 |"),
  );
  expect(host.querySelector(".sql-table-row-notice")).toBeNull();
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
  expect(button(`Сортировка: ${name}`)).toBeDefined();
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
function tablePointer(type: string, clientX: number, clientY: number) {
  return new PointerEvent(type, {
    bubbles: true, cancelable: true, pointerId: 7, isPrimary: true,
    pointerType: "mouse", button: 0, buttons: type === "pointerup" ? 0 : 1,
    clientX, clientY,
  });
}
it("shows the effective alignment on the trigger and keeps Auto selected in its menu", async () => {
  const initialSpec = createEmptyVisualTable();
  const [text, number] = initialSpec.columns;
  initialSpec.rows![0].values = { [text.id]: "Москва", [number.id]: 12 };
  await act(async () => root.render(createElement(Harness, { initialSpec, formattingActive: true })));
  showFormattingLayer(host);
  const select = async (id: string, row = 0) => {
    const cell = host.querySelector<HTMLElement>(`.ag-row[row-index="${row}"] .ag-cell[col-id="${id}"]`)!;
    await act(async () => cell.click());
    const trigger = button("Выравнивание текста по горизонтали");
    expect(trigger.textContent).not.toContain("Авто");
    return trigger.getAttribute("aria-description");
  };
  expect(await select(text.id)).toBe("Авто · Текст по левому краю");
  expect(await select(number.id, 1)).toBe("Авто · Текст по центру");
  expect(await select(number.id)).toBe("Авто · Текст по правому краю");
  await act(async () => {
    button("Выравнивание текста по горизонтали").dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
  });
  const selected = document.querySelector('[role="menuitemradio"][aria-checked="true"]');
  expect(selected?.getAttribute("aria-label")).toBe("Авто");
  expect(current.formatting).toBeUndefined();
});
it("previews only the range outline during a drag and shows the controls on release", async () => {
  await act(async () => root.render(createElement(Harness, { formattingActive: true })));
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
it("formats a backwards rectangular selection in one undo step, then returns to a single cell", async () => {
  await act(async () => root.render(createElement(Harness, { formattingActive: true })));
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
it("resets row moves on sort and keeps the sorted row grip available for formatting", async () => {
  await act(async () =>
    root.render(createElement(Harness, { card: true, formattingActive: true })),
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
it("keeps slide column weights and cell nodes intact when selecting and deselecting a table", async () => {
  const initialSpec = createEmptyVisualTable();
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
  await clickRow(2);
  await vi.waitFor(() =>
    expect(
      menuItem("Удалить выбранную строку")?.hasAttribute("aria-disabled"),
    ).toBe(false),
  );
  await act(async () => menuItem("Удалить выбранную строку")!.click());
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
    expect(menuItem("Удалить выбранную строку")).toBeUndefined();
  });
  expect(current.rows?.map((row) => row.id)).toEqual(["manual"]);
});
it("restores only the selected formula cell and supports undo", async () => {
  const initialSpec = createEmptyVisualTable();
  const [label, subtotal] = initialSpec.columns;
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
  await act(async () => root.render(createElement(Harness, { card: true })));
  await openCardMenu();
  await act(async () => menuItem("Развернуть таблицу")!.click());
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
  initialSpec.rows![0].values[text.id] = null;
  const layout = { columns: { [custom.id]: { nullText: "Нет данных" } } };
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
    const initialSpec = createEmptyVisualTable();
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
  expect(host.querySelector(".sql-table-row-notice")?.textContent).toContain(
    "Проверьте значения в ячейках",
  );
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
  expect(
    editor.querySelector<HTMLInputElement>('[aria-label="Название столбца"]')
      ?.value,
  ).toBe("Столбец 4");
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
  expect(
    host.querySelector<HTMLInputElement>('[aria-label="Название столбца"]')
      ?.value,
  ).toBe("Столбец 5");
});
it.each(["new", "existing"])(
  "commits a formula only on save and undoes it in one step (%s column)",
  async (mode) => {
    await act(async () => root.render(createElement(Harness, { formattingActive: true })));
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
  expect(name.value).toBe(first.name);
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
      .value,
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
  await act(async () => root.render(createElement(Harness)));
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
it("keeps formula actions in the header for SQL and calculated columns", async () => {
  const initialSpec = sqlSpec();
  await act(async () =>
    root.render(createElement(Harness, { initialSpec, formattingActive: true })),
  );
  showFormattingLayer(host);
  for (const { id, name } of initialSpec.columns) {
    const cell = host.querySelector<HTMLElement>(
      `.ag-row[row-index="0"] .ag-cell[col-id="${id}"]`,
    )!;
    await act(async () => cell.click());
    expect(host.querySelector(".table-format-bar")).not.toBeNull();
    expect(button(`Тип столбца ${name}`)).toBeUndefined();
    const formula = button(`Формула столбца ${name}`);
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
  expect(added).toMatchObject({ type: "number", name: "Столбец 3" });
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
it.each(["Формула столбца Итог", "Формула столбца Цена"])(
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
