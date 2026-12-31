// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { VisualTableSpec } from "../src/shared/visual-table";
import SqlTableColumnEditor, {
  type SqlTableColumnDraft,
} from "../src/client/board/SqlTableColumnEditor";

const evaluate = vi.hoisted(() => vi.fn());
const editorMount = vi.hoisted(() => vi.fn());
vi.mock("../src/client/api", () => ({ evaluateVisualTable: evaluate }));
vi.mock("../src/client/components/DeferredEditor", () => ({
  DeferredEditor: ({ value, onChange, onMount, options }: any) => {
    editorMount(onMount);
    return createElement("textarea", {
      "aria-label": options.ariaLabel,
      value,
      readOnly: options.readOnly,
      onChange: (event: any) => onChange(event.target.value),
    });
  },
}));

const table = (): VisualTableSpec => ({
  version: 1,
  columns: [{ id: "quantity", name: "Количество", type: "number" }],
  rows: [{ id: "row-1", values: { quantity: "3" } }],
  edits: [],
});
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
  evaluate.mockReset().mockResolvedValue({ rows: [] });
  editorMount.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  vi.unstubAllGlobals();
});
function field(label: string) {
  return document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    `[aria-label="${label}"]`,
  )!;
}
async function fill(label: string, value: string) {
  const element = field(label);
  const prototype =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(
      element,
      value,
    );
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const button = (name: string) =>
  Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
    (element) => element.textContent === name,
  )!;
const actionTrigger = (label: string) =>
  host.querySelector<HTMLButtonElement>(
    `button[aria-label="${label}"][aria-haspopup="menu"]`,
  )!;
const selectTrigger = (label: string) =>
  host.querySelector<HTMLButtonElement>(
    `button[role="combobox"][aria-label="${label}"]`,
  )!;
async function press(element: HTMLElement, key: string) {
  expect(element).not.toBeNull();
  await act(async () => {
    element.focus();
    element.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
  });
}
async function openMenu(trigger: HTMLButtonElement, role: "menu" | "listbox") {
  await press(trigger, "ArrowDown");
  const menu = document.getElementById(trigger.getAttribute("aria-controls")!);
  expect(menu?.getAttribute("role")).toBe(role);
  return menu!;
}
function menuItem(menu: HTMLElement, role: "menuitem" | "option", name: string) {
  const item = [...menu.querySelectorAll<HTMLElement>(`[role="${role}"]`)].find(
    (element) => element.textContent?.trim() === name,
  );
  expect(item, name).toBeDefined();
  return item!;
}
async function chooseAction(label: string, name: string) {
  const menu = await openMenu(actionTrigger(label), "menu");
  await act(async () => menuItem(menu, "menuitem", name).click());
  expect(menu.isConnected).toBe(false);
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}
async function chooseValue(label: string, name: string) {
  const menu = await openMenu(selectTrigger(label), "listbox");
  await press(menuItem(menu, "option", name), "Enter");
  expect(menu.isConnected).toBe(false);
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}

async function mountFormulaInput() {
  const close = vi.fn();
  const spec = table();
  spec.columns.push(
    { id: "price", name: "Цена", type: "number" },
    { id: "brand", name: "BMW", type: "text" },
  );
  await act(async () =>
    root.render(
      createElement(SqlTableColumnEditor, {
        spec,
        anchored: true,
        onSave: vi.fn(),
        onClose: close,
      }),
    ),
  );
  const expression = field("SQL-выражение столбца") as HTMLTextAreaElement;
  const updateValue = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    "value",
  )!.set!;
  const position = (offset: number) => ({ lineNumber: 1, column: offset + 1 });
  const model = {
    getValue: () => expression.value,
    getPositionAt: position,
    getOffsetAt: ({ column }: { column: number }) => column - 1,
  };
  const instance = {
    getModel: () => model,
    getSelections: () => [
      {
        isEmpty: () => expression.selectionStart === expression.selectionEnd,
        getPosition: () => position(expression.selectionEnd),
      },
    ],
    hasTextFocus: () => document.activeElement === expression,
    executeEdits: (
      _source: string,
      [{ range, text }]: [
        { range: { startColumn: number; endColumn: number }; text: string },
      ],
    ) => {
      updateValue.call(
        expression,
        expression.value.slice(0, range.startColumn - 1) +
          text +
          expression.value.slice(range.endColumn - 1),
      );
      expression.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    },
    setPosition: ({ column }: { column: number }) =>
      expression.setSelectionRange(column - 1, column - 1),
    setSelection: ({
      startColumn,
      endColumn,
    }: {
      startColumn: number;
      endColumn: number;
    }) => expression.setSelectionRange(startColumn - 1, endColumn - 1),
    focus: () => expression.focus(),
    pushUndoStop() {},
    addAction: () => ({ dispose() {} }),
    createDecorationsCollection: () => ({ set() {} }),
    onDidChangeCursorSelection: () => ({ dispose() {} }),
    onDidDispose() {},
  };
  await act(async () =>
    editorMount.mock.lastCall![0](instance, {
      KeyMod: { CtrlCmd: 1 },
      KeyCode: { Enter: 2 },
      Range: class Range {},
    }),
  );
  const type = (value: string, cursor: number) =>
    act(async () => {
      updateValue.call(expression, value);
      expression.setSelectionRange(cursor, cursor);
      expression.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const key = async (key: string, modifiers: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent("keydown", {
      key,
      bubbles: true,
      cancelable: true,
      ...modifiers,
    });
    await act(async () => expression.dispatchEvent(event));
    return event.defaultPrevented;
  };
  const list = () => host.querySelector('[role="listbox"]');
  const activeOption = () => list()?.querySelector('[aria-selected="true"]');
  return { close, expression, type, key, list, activeOption };
}

it("completes a function and its column argument with the keyboard", async () => {
  const { close, expression, type, key, list, activeOption } =
    await mountFormulaInput();
  expect(list()).toBeNull();
  await type("SU", 2);
  expect(activeOption()?.textContent ?? "").toContain("SUM");
  expect(await key("Tab")).toBe(true);
  expect(expression.value).toBe("SUM()");
  expect(expression.selectionStart).toBe(4);
  expect(activeOption()?.textContent).toContain("Количество");
  expect(await key("ArrowDown")).toBe(true);
  expect(activeOption()?.textContent).toContain("Цена");
  expect(expression.getAttribute("aria-activedescendant")).toBe(
    activeOption()?.id,
  );
  expect(await key("Tab")).toBe(true);
  expect(expression.value).toBe('SUM("Цена")');
  expect(document.activeElement).toBe(expression);
  expect(list()).toBeNull();

  await type("SUM(", 4);
  expect(list()).not.toBeNull();
  expect(await key("Escape")).toBe(true);
  expect(list()).toBeNull();
  expect(close).not.toHaveBeenCalled();
  expect(await key(" ", { ctrlKey: true })).toBe(true);
  expect(list()).not.toBeNull();
  await key("Escape");
  expect(await key("Tab")).toBe(false);
  await key("Escape");
  expect(close).toHaveBeenCalledOnce();
});

it("accepts ILIKE inside IF and describes the active pattern without capturing Tab", async () => {
  const { expression, type, key, list, activeOption } =
    await mountFormulaInput();
  await act(async () => button("Текст").click());
  expression.focus();
  await type("if", 2);
  expect(await key("Enter")).toBe(true);
  expect(expression.value).toBe("IF(TRUE, 'Есть', 'Нет')");
  expect(
    expression.value.slice(expression.selectionStart, expression.selectionEnd),
  ).toBe("TRUE");
  const start = 'IF("BMW" il';
  await type(`${start}, 'yes', 'no')`, start.length);
  expect(activeOption()?.textContent).toContain("ILIKE");
  expect(await key("Tab")).toBe(true);
  expect(expression.value).toBe(`IF("BMW" ILIKE '%%', 'yes', 'no')`);
  expect(expression.selectionStart).toBe(`IF("BMW" ILIKE '%`.length);
  expect(list()).toBeNull();
  const detail = document.getElementById(
    expression.getAttribute("aria-describedby")!,
  );
  expect(detail?.textContent).toContain("без учёта регистра");
  expect(detail?.textContent).toContain("%дом");
  expect(await key("Tab")).toBe(false);
  expect(await key("Escape")).toBe(true);
  expect(expression.hasAttribute("aria-describedby")).toBe(false);
});

it("blocks aggregate menu items around an aggregate but leaves scalar functions available", async () => {
  await act(async () =>
    root.render(
      createElement(SqlTableColumnEditor, {
        spec: table(),
        anchored: true,
        onSave: vi.fn(),
        onClose: vi.fn(),
      }),
    ),
  );
  await fill("SQL-выражение столбца", 'SUM("Количество")');
  const menu = await openMenu(actionTrigger("Выбрать функцию"), "menu");
  for (const name of ["SUM", "AVG", "MIN", "MAX", "COUNT"]) {
    const item = menuItem(menu, "menuitem", name);
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(item.title).toContain("Нельзя вкладывать");
  }
  await act(async () => menuItem(menu, "menuitem", "ABS").click());
  expect(field("SQL-выражение столбца").value).toBe('ABS(SUM("Количество"))');
});

it("requires a valid expression and saves only after its table evaluates", async () => {
  const save = vi.fn();
  await act(async () =>
    root.render(
      createElement(SqlTableColumnEditor, {
        spec: table(),
        onSave: save,
        onClose: vi.fn(),
      }),
    ),
  );
  expect(button("Добавить столбец").disabled).toBe(true);
  await act(async () => button("Добавить столбец").click());
  expect(save).not.toHaveBeenCalled();
  expect(evaluate).not.toHaveBeenCalled();
  expect(host.textContent).toContain("Введите SQL-выражение");
  await fill("Название столбца", "Стоимость");
  await fill("SQL-выражение столбца", "[Количество] * 10");
  await fill("Название столбца", "Количество");
  expect(button("Добавить столбец").disabled).toBe(true);
  await act(async () =>
    field("Название столбца").dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        ctrlKey: true,
        bubbles: true,
      }),
    ),
  );
  expect(evaluate).not.toHaveBeenCalled();
  await fill("Название столбца", "Стоимость");
  expect(button("Добавить столбец").disabled).toBe(false);
  await act(async () => button("Добавить столбец").click());
  expect(evaluate).toHaveBeenCalledOnce();
  expect(evaluate.mock.calls[0][0].table.columns).toHaveLength(2);
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({
      name: "Стоимость",
      formula: '"Количество" * 10',
      type: "number",
    }),
  );
});

it("displays legacy references in quotes without changing the saved formula", async () => {
  const spec = table();
  const formula = "[Количество] / 2";
  spec.columns.push({ id: "half", name: "Половина", type: "number", formula });
  const onSave = vi.fn();
  await act(async () =>
    root.render(
      createElement(SqlTableColumnEditor, {
        spec,
        columnId: "half",
        anchored: true,
        expressionOnly: true,
        onSave,
        onClose: vi.fn(),
      }),
    ),
  );
  expect(field("SQL-выражение столбца").value).toBe('"Количество" / 2');
  expect(spec.columns[1].formula).toBe(formula);
  expect(onSave).not.toHaveBeenCalled();
});

it("scopes the apply shortcut to this formula editor and unregisters it when disposed", async () => {
  const save = vi.fn(),
    dispose = vi.fn();
  const addAction = vi.fn((_action: { run: () => void }) => ({ dispose }));
  const onDidDispose = vi.fn((_fn: () => void) => {});
  await act(async () =>
    root.render(
      createElement(SqlTableColumnEditor, {
        spec: table(),
        onSave: save,
        onClose: vi.fn(),
      }),
    ),
  );
  editorMount.mock.lastCall![0](
    {
      addAction,
      onDidDispose,
      focus() {},
      hasTextFocus: () => false,
      onDidChangeCursorSelection: () => ({ dispose() {} }),
    },
    { KeyMod: { CtrlCmd: 1 }, KeyCode: { Enter: 2 } },
  );
  expect(addAction).toHaveBeenCalledWith(
    expect.objectContaining({ keybindings: [3] }),
  );
  await fill("SQL-выражение столбца", '"Количество" * 2');
  await act(async () => addAction.mock.calls[0][0].run());
  expect(save).toHaveBeenCalledOnce();
  onDidDispose.mock.calls[0][0]();
  expect(dispose).toHaveBeenCalledOnce();
});

it("wraps a selection or the whole expression with a picked function", async () => {
  await act(async () =>
    root.render(
      createElement(SqlTableColumnEditor, {
        spec: table(),
        onSave: vi.fn(),
        onClose: vi.fn(),
      }),
    ),
  );
  const expression = "=2 + 3";
  const fullRange = { getStartPosition: () => 0 };
  const selection = { getStartPosition: () => 5, isEmpty: vi.fn(() => false) };
  const model = {
    getFullModelRange: () => fullRange,
    getOffsetAt: (offset: number) => offset,
    getPositionAt: (offset: number) => offset,
    getValueInRange: (range: typeof fullRange) =>
      expression.slice(range.getStartPosition()),
  };
  const instance = {
    getModel: () => model,
    getSelection: () => selection,
    executeEdits: vi.fn(),
    setPosition: vi.fn(),
    pushUndoStop: vi.fn(),
    focus: vi.fn(),
    addAction: () => ({ dispose() {} }),
    onDidChangeCursorSelection: () => ({ dispose() {} }),
    onDidDispose() {},
  };
  editorMount.mock.lastCall![0](instance, {
    KeyMod: { CtrlCmd: 1 },
    KeyCode: { Enter: 2 },
  });
  const picker = actionTrigger("Выбрать функцию");
  const menu = await openMenu(picker, "menu");
  expect(host.contains(menu)).toBe(false);
  const groups = [...menu.querySelectorAll<HTMLElement>('[role="group"]')];
  expect(groups.map((group) => group.getAttribute("aria-label"))).toEqual([
    "Для строки",
    "Для всех строк",
  ]);
  await act(async () => menuItem(groups[0], "menuitem", "ABS").click());
  expect(menu.isConnected).toBe(false);
  expect(instance.executeEdits).toHaveBeenLastCalledWith(
    "apply-table-function",
    [{ range: selection, text: "ABS(3)" }],
  );
  selection.isEmpty.mockReturnValue(true);
  const reopened = await openMenu(picker, "menu");
  const aggregate = reopened.querySelectorAll<HTMLElement>('[role="group"]')[1];
  await press(menuItem(aggregate, "menuitem", "SUM"), "Enter");
  expect(instance.executeEdits).toHaveBeenLastCalledWith(
    "apply-table-function",
    [{ range: fullRange, text: "SUM(2 + 3)" }],
  );
  expect(instance.setPosition).toHaveBeenLastCalledWith(9);
});

it("returns to the selected expression after inserting a reference from the menu", async () => {
  await act(async () =>
    root.render(
      createElement(SqlTableColumnEditor, {
        spec: table(),
        anchored: true,
        onSave: vi.fn(),
        onClose: vi.fn(),
      }),
    ),
  );
  const expression = field("SQL-выражение столбца");
  const selection = { getStartPosition: () => 4 };
  const steps: string[] = [];
  const instance = {
    getModel: () => ({
      getOffsetAt: (offset: number) => offset,
      getPositionAt: (offset: number) => offset,
    }),
    getSelection: () => selection,
    executeEdits: vi.fn(() => steps.push("insert")),
    setPosition: vi.fn(),
    pushUndoStop: () => steps.push("undo stop"),
    focus: () => expression.focus(),
    addAction: () => ({ dispose() {} }),
    createDecorationsCollection: () => ({ set() {} }),
    onDidChangeCursorSelection: () => ({ dispose() {} }),
    onDidDispose() {},
  };
  editorMount.mock.lastCall![0](instance, {
    KeyMod: { CtrlCmd: 1 },
    KeyCode: { Enter: 2 },
  });
  await chooseAction("Вставить столбец", "Количество");
  expect(instance.executeEdits).toHaveBeenCalledWith("column-reference", [
    { range: selection, text: '"Количество"', forceMoveMarkers: true },
  ]);
  expect(steps).toEqual(["undo stop", "insert", "undo stop"]);
  expect(instance.setPosition).toHaveBeenCalledWith(16);
  expect(document.activeElement).toBe(expression);
});

it("keeps the draft after both local argument errors and DuckDB errors until corrected", async () => {
  const save = vi.fn();
  evaluate.mockRejectedValueOnce(new Error("Неверный тип результата"));
  await act(async () =>
    root.render(
      createElement(SqlTableColumnEditor, {
        spec: table(),
        onSave: save,
        onClose: vi.fn(),
      }),
    ),
  );
  await fill("SQL-выражение столбца", 'lower("Количество")');
  await act(async () => button("Добавить столбец").click());
  expect(save).not.toHaveBeenCalled();
  expect(field("SQL-выражение столбца").value).toBe('lower("Количество")');
  expect(evaluate).not.toHaveBeenCalled();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(
    "LOWER ожидает текст в аргументе №1. Столбец «Количество» имеет тип «Число»",
  );
  await fill("SQL-выражение столбца", "lower('Москва')");
  await act(async () => button("Добавить столбец").click());
  expect(evaluate).toHaveBeenCalledOnce();
  expect(save).not.toHaveBeenCalled();
  expect(field("SQL-выражение столбца").value).toBe("lower('Москва')");
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(
    "Неверный тип результата",
  );
  await fill("SQL-выражение столбца", '"Количество" + 1');
  await act(async () => button("Добавить столбец").click());
  expect(evaluate).toHaveBeenCalledTimes(2);
  expect(save).toHaveBeenCalledOnce();
});

it("cancels an in-flight validation without applying its late result", async () => {
  const save = vi.fn(),
    close = vi.fn();
  let resolve!: (value: unknown) => void;
  evaluate.mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  await act(async () =>
    root.render(
      createElement(SqlTableColumnEditor, {
        spec: table(),
        onSave: save,
        onClose: close,
      }),
    ),
  );
  await fill("SQL-выражение столбца", '"Количество" * 2');
  await act(async () => button("Добавить столбец").click());
  const signal = evaluate.mock.calls[0][1] as AbortSignal;
  await act(async () => button("Отмена").click());
  expect(signal.aborted).toBe(true);
  await act(async () => resolve({ rows: [] }));
  expect(close).toHaveBeenCalledOnce();
  expect(save).not.toHaveBeenCalled();
});

it("keeps source expressions and types read-only while allowing their display name", async () => {
  const spec = table();
  spec.sourceResultSetId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  spec.sourceSchema = "source";
  delete spec.rows;
  spec.columns[0].sourceColumnId = "original";
  const save = vi.fn();
  await act(async () =>
    root.render(
      createElement(SqlTableColumnEditor, {
        spec,
        columnId: "quantity",
        onSave: save,
        onClose: vi.fn(),
      }),
    ),
  );
  expect(field("SQL-выражение столбца").readOnly).toBe(true);
  expect(selectTrigger("Тип столбца").disabled).toBe(true);
  await fill("Название столбца", "Штук");
  await act(async () => button("Сохранить").click());
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({
      name: "Штук",
      sourceColumnId: "original",
      type: "number",
    }),
  );
});

it.each([false, true])("distinguishes an untouched automatic name from the same name typed by hand (typed=%s)", async typed => {
  const spec = table();
  const name = "Столбец 1";
  spec.columns[0] = { ...spec.columns[0], autoName: true, name };
  const save = vi.fn();
  await act(async () => root.render(createElement(SqlTableColumnEditor, {
    spec, columnId: spec.columns[0].id, onSave: save, onClose: vi.fn(),
  })));
  expect(field("Название столбца").value).toBe("");
  expect(field("Название столбца").placeholder).toBe(name);
  if (typed) await fill("Название столбца", name);
  await act(async () => button("Сохранить").click());
  expect(save).toHaveBeenCalledOnce();
  expect(save.mock.calls[0][0].name).toBe(name);
  expect(save.mock.calls[0][0].autoName).toBe(typed ? undefined : true);
});

it("restores the numbered placeholder when the column name is cleared in settings", async () => {
  const spec = table();
  const save = vi.fn();
  await act(async () => root.render(createElement(SqlTableColumnEditor, {
    spec, columnId: "quantity", onSave: save, onClose: vi.fn(),
  })));
  await fill("Название столбца", "");
  expect(field("Название столбца").placeholder).toBe("Столбец 1");
  await act(async () => button("Сохранить").click());
  expect(save).toHaveBeenCalledWith(expect.objectContaining({
    id: "quantity", name: "Столбец 1", autoName: true,
  }));
});

it("renames references in the validation candidate and preserves an empty manual expression", async () => {
  const spec = table();
  spec.columns.push({
    id: "total",
    name: "Итого",
    type: "number",
    formula: '"Количество" * 2',
  });
  const save = vi.fn();
  await act(async () =>
    root.render(
      createElement(SqlTableColumnEditor, {
        spec,
        columnId: "quantity",
        onSave: save,
        onClose: vi.fn(),
      }),
    ),
  );
  await fill("Название столбца", "Штук");
  await act(async () => button("Сохранить").click());
  expect(evaluate.mock.calls[0][0].table.columns[1].formula).toBe('"Штук" * 2');
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({
      id: "quantity",
      name: "Штук",
      formula: undefined,
    }),
  );
});

it("rejects unsupported syntax before requesting evaluation and cancels the draft with Escape", async () => {
  const save = vi.fn(),
    close = vi.fn();
  await act(async () =>
    root.render(
      createElement(SqlTableColumnEditor, {
        spec: table(),
        onSave: save,
        onClose: close,
      }),
    ),
  );
  await fill("SQL-выражение столбца", "SELECT 1");
  await act(async () => button("Добавить столбец").click());
  expect(evaluate).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
  expect(document.querySelector('[role="alert"]')).not.toBeNull();
  await act(async () =>
    field("SQL-выражение столбца").dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(close).toHaveBeenCalledOnce();
});

it("ignores an obsolete failure after the expression changes", async () => {
  let reject!: (failure: Error) => void;
  evaluate.mockImplementation(
    () =>
      new Promise((_, fail) => {
        reject = fail;
      }),
  );
  await act(async () =>
    root.render(
      createElement(SqlTableColumnEditor, {
        spec: table(),
        onSave: vi.fn(),
        onClose: vi.fn(),
      }),
    ),
  );
  await fill("SQL-выражение столбца", '"Количество" * 2');
  await act(async () => button("Добавить столбец").click());
  await fill("SQL-выражение столбца", '"Количество" * 3');
  await act(async () => reject(new Error("Ошибка предыдущего выражения")));
  expect(document.querySelector('[role="alert"]')).toBeNull();
  expect(field("SQL-выражение столбца").value).toBe('"Количество" * 3');
});

it("keeps a referenced column and lists the dependent formulas instead of deleting it", async () => {
  const spec = table();
  spec.columns.push({
    id: "total",
    name: "Стоимость",
    type: "number",
    formula: '"Количество" * 10',
  });
  const remove = vi.fn(),
    close = vi.fn();
  await act(async () =>
    root.render(
      createElement(SqlTableColumnEditor, {
        spec,
        columnId: "quantity",
        onSave: vi.fn(),
        onClose: close,
        onRemove: remove,
      }),
    ),
  );
  expect(button("Удалить столбец").disabled).toBe(true);
  expect(button("Удалить столбец").title).toContain("Стоимость");
  await act(async () => button("Удалить столбец").click());
  expect(remove).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  expect(document.querySelector('[role="complementary"]')).not.toBeNull();
  expect(document.querySelector('[role="alert"]')).toBeNull();
});

it("previews the inspector draft by row and applies the chosen type only on save", async () => {
  const spec = table();
  spec.columns.push({ id: "total", name: "Итог", type: "text" });
  const save = vi.fn();
  evaluate.mockResolvedValue({
    totalRowCount: 2,
    offset: 0,
    rows: [{ values: { total: 6 } }, { values: { total: 10 } }],
  });
  vi.useFakeTimers();
  try {
    await act(async () =>
      root.render(
        createElement(SqlTableColumnEditor, {
          spec,
          columnId: "total",
          expressionOnly: true,
          onSave: save,
          onClose: vi.fn(),
        }),
      ),
    );
    expect(button("Текст").getAttribute("aria-pressed")).toBe("true");
    expect(host.querySelector("output")).toBeNull();
    await act(async () => button("Число").click());
    await act(async () => button("Количество").click());
    expect(field("SQL-выражение столбца").value).toBe('"Количество"');
    await fill("SQL-выражение столбца", '"Количество" * 2');
    await act(async () => vi.advanceTimersByTimeAsync(300));
    expect(host.querySelector("output")?.textContent).toBe("= 6");
    await act(async () => field("Следующая строка").click());
    expect(host.querySelector("output")?.textContent).toBe("= 10");
    expect(evaluate).toHaveBeenCalledOnce();
    expect(save).not.toHaveBeenCalled();
    expect(spec.columns[1].type).toBe("text");
    await act(async () => button("Сохранить").click());
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ type: "number", formula: '"Количество" * 2' }),
    );
  } finally {
    vi.useRealTimers();
  }
});

it("keeps the numeric column used by a pivot editable inside its expression editor", async () => {
  const spec = table();
  spec.columns.push(
    { id: "city", name: "Город", type: "text" },
    { id: "day", name: "День", type: "text" },
  );
  const remove = vi.fn();
  await act(async () =>
    root.render(
      createElement(SqlTableColumnEditor, {
        spec,
        expressionOnly: true,
        columnId: "quantity",
        layout: {
          version: 1,
          sourceSchema: "test",
          pivot: {
            row: "day",
            column: "city",
            value: "quantity",
            aggregate: "sum",
          },
        },
        onSave: vi.fn(),
        onClose: vi.fn(),
        onRemove: remove,
      }),
    ),
  );
  expect(button("Число").getAttribute("aria-pressed")).toBe("true");
  for (const type of ["Число", "Текст", "Да / нет"])
    expect(button(type).disabled).toBe(true);
  expect(field("SQL-выражение столбца").readOnly).toBe(false);
  expect(button("Удалить столбец").disabled).toBe(true);
  await act(async () => button("Удалить столбец").click());
  expect(remove).not.toHaveBeenCalled();
});

it("aborts pending validation before deleting an unreferenced column", async () => {
  const spec = table();
  spec.columns.push({
    id: "total",
    name: "Стоимость",
    type: "number",
    formula: "10",
  });
  const remove = vi.fn(),
    save = vi.fn();
  let resolve!: (value: unknown) => void;
  evaluate.mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  await act(async () =>
    root.render(
      createElement(SqlTableColumnEditor, {
        spec,
        columnId: "total",
        onSave: save,
        onClose: vi.fn(),
        onRemove: remove,
      }),
    ),
  );
  await act(async () => button("Сохранить").click());
  const signal = evaluate.mock.calls[0][1] as AbortSignal;
  await act(async () => button("Удалить столбец").click());
  expect(signal.aborted).toBe(true);
  expect(remove).toHaveBeenCalledWith("total");
  await act(async () => resolve({ rows: [] }));
  await act(async () => button("Сохранить").click());
  expect(save).not.toHaveBeenCalled();
  expect(evaluate).toHaveBeenCalledOnce();
});

it("rewrites an unchanged self reference before validating a renamed formula", async () => {
  const spec = table();
  spec.columns[0].formula = '"Количество" + 1';
  evaluate.mockRejectedValueOnce(
    new Error("Циклическая зависимость между формулами столбцов."),
  );
  const save = vi.fn();
  await act(async () =>
    root.render(
      createElement(SqlTableColumnEditor, {
        spec,
        columnId: "quantity",
        onSave: save,
        onClose: vi.fn(),
      }),
    ),
  );
  await fill("Название столбца", "Штук");
  await act(async () => button("Сохранить").click());
  expect(evaluate.mock.calls[0][0].table.columns[0].formula).toBe('"Штук" + 1');
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(
    "Циклическая",
  );
  expect(save).not.toHaveBeenCalled();
});

it("opens a nonmodal side editor for the selected column without locking other controls", async () => {
  const outside = vi.fn();
  await act(async () =>
    root.render(
      createElement(
        "div",
        null,
        createElement("button", { onClick: outside }, "Другой столбец"),
        createElement(SqlTableColumnEditor, {
          spec: table(),
          columnId: "quantity",
          onSave: vi.fn(),
          onClose: vi.fn(),
        }),
      ),
    ),
  );
  const panel = host.querySelector(
    '[role="complementary"][aria-label="Редактор столбца"]',
  );
  expect(panel).not.toBeNull();
  expect(panel?.querySelector("h2")?.textContent).toBe("Количество");
  expect(document.querySelector('[role="dialog"],.modal-backdrop')).toBeNull();
  expect(document.body.style.overflow).toBe("");
  expect(document.activeElement).toBe(field("Название столбца"));
  await act(async () => button("Другой столбец").click());
  expect(outside).toHaveBeenCalledOnce();
});

it("reports changed drafts and restores them when the column editor is reopened", async () => {
  const drafts: SqlTableColumnDraft[] = [];
  const spec = table();
  await act(async () =>
    root.render(
      createElement(SqlTableColumnEditor, {
        spec,
        columnId: "quantity",
        onSave: vi.fn(),
        onClose: vi.fn(),
        onDraftChange: (draft: SqlTableColumnDraft) => drafts.push(draft),
      }),
    ),
  );
  expect(drafts).toHaveLength(0);
  await fill("Название столбца", "Черновик");
  await fill("SQL-выражение столбца", "10 * 2");
  const cached = drafts.at(-1)!;
  expect(cached).toEqual({
    name: "Черновик",
    formula: "10 * 2",
    type: "number",
    summary: "none",
  });
  await act(async () => root.render(null));
  await act(async () =>
    root.render(
      createElement(SqlTableColumnEditor, {
        spec,
        columnId: "quantity",
        draft: cached,
        onSave: vi.fn(),
        onClose: vi.fn(),
        onDraftChange: (draft: SqlTableColumnDraft) => drafts.push(draft),
      }),
    ),
  );
  expect(field("Название столбца").value).toBe("Черновик");
  expect(field("SQL-выражение столбца").value).toBe("10 * 2");
  expect(drafts).toHaveLength(2);
});

it("closes the side editor with Escape from its header and does not bubble to the board", async () => {
  const close = vi.fn(),
    boardKey = vi.fn();
  await act(async () =>
    root.render(
      createElement(
        "div",
        { onKeyDown: boardKey },
        createElement(SqlTableColumnEditor, {
          spec: table(),
          columnId: "quantity",
          onSave: vi.fn(),
          onClose: close,
        }),
      ),
    ),
  );
  const panel = host.querySelector('[role="complementary"]')!;
  const escape = new KeyboardEvent("keydown", {
    key: "Escape",
    bubbles: true,
    cancelable: true,
  });
  await act(async () => panel.querySelector("button")!.dispatchEvent(escape));
  expect(close).toHaveBeenCalledOnce();
  expect(escape.defaultPrevented).toBe(true);
  expect(boardKey).not.toHaveBeenCalled();
});

it("leaves Escape consumed by the SQL editor alone", async () => {
  const close = vi.fn();
  await act(async () =>
    root.render(
      createElement(SqlTableColumnEditor, {
        spec: table(),
        columnId: "quantity",
        onSave: vi.fn(),
        onClose: close,
      }),
    ),
  );
  const input = field("SQL-выражение столбца");
  input.addEventListener("keydown", (event) => event.preventDefault());
  await act(async () =>
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(close).not.toHaveBeenCalled();
});

it("inserts a column from the compact formula editor and reveals its settings on demand", async () => {
  const spec = table();
  spec.columns.push({
    id: "total",
    name: "Стоимость",
    type: "number",
    formula: "2 * ",
  });
  await act(async () =>
    root.render(
      createElement(SqlTableColumnEditor, {
        spec,
        columnId: "total",
        anchored: true,
        expressionOnly: true,
        onSave: vi.fn(),
        onClose: vi.fn(),
      }),
    ),
  );
  await chooseAction("Вставить столбец", "Количество");
  expect(field("SQL-выражение столбца").value).toBe('2 * "Количество"');
  expect(selectTrigger("Тип столбца")).toBeNull();
  await chooseAction("Выбрать функцию", "ABS");
  await chooseAction("Выбрать функцию", "ABS");
  expect(field("SQL-выражение столбца").value).toBe('ABS(ABS(2 * "Количество"))');
  const settings = host.querySelector<HTMLButtonElement>(
    '[aria-label="Параметры формулы"]',
  )!;
  await act(async () => settings.click());
  expect(selectTrigger("Тип столбца").textContent).toBe("Число");
  expect(field("Название столбца")).toBeNull();
  await act(async () => settings.click());
  expect(selectTrigger("Тип столбца")).toBeNull();
  expect(field("SQL-выражение столбца").value).toBe('ABS(ABS(2 * "Количество"))');
});

it("clears a numeric summary when the column changes to text", async () => {
  const save = vi.fn();
  await act(async () =>
    root.render(
      createElement(SqlTableColumnEditor, {
        spec: table(),
        columnId: "quantity",
        onSave: save,
        onClose: vi.fn(),
      }),
    ),
  );
  await chooseValue("Итог столбца", "Сумма");
  expect(selectTrigger("Итог столбца").textContent).toBe("Сумма");
  await chooseValue("Тип столбца", "Текст");
  expect(selectTrigger("Итог столбца").textContent).toBe("Без итога");

  const summaryMenu = await openMenu(selectTrigger("Итог столбца"), "listbox");
  expect(
    [...summaryMenu.querySelectorAll('[role="option"]')].map(
      (option) => option.textContent,
    ),
  ).toEqual(["Без итога", "Минимум", "Максимум", "Количество"]);
  await press(menuItem(summaryMenu, "option", "Количество"), "Enter");
  await act(async () => button("Сохранить").click());
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({ type: "text", summary: "count" }),
  );
});

it("dismisses a portaled formula menu with Escape before closing the editor", async () => {
  const close = vi.fn();
  await act(async () =>
    root.render(
      createElement(SqlTableColumnEditor, {
        spec: table(),
        anchored: true,
        onSave: vi.fn(),
        onClose: close,
      }),
    ),
  );
  const trigger = actionTrigger("Вставить столбец");
  const menu = await openMenu(trigger, "menu");
  await press(menuItem(menu, "menuitem", "Количество"), "Escape");
  expect(menu.isConnected).toBe(false);
  expect(close).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(document.activeElement).toBe(trigger));
  await press(trigger, "Escape");
  expect(close).toHaveBeenCalledOnce();
});

it("reports distinct formula references while editing and clears them when closed", async () => {
  const spec = table();
  spec.columns.push({
    id: "total",
    name: "Стоимость",
    type: "number",
    formula: "Количество + ",
  });
  const onReferencedColumnsChange = vi.fn();
  await act(async () =>
    root.render(
      createElement(SqlTableColumnEditor, {
        spec,
        columnId: "total",
        anchored: true,
        expressionOnly: true,
        onReferencedColumnsChange,
        onSave: vi.fn(),
        onClose: vi.fn(),
      }),
    ),
  );
  expect(onReferencedColumnsChange.mock.calls).toEqual([[["quantity"]]]);
  await fill("SQL-выражение столбца", '"Количество" + [Количество]');
  expect(onReferencedColumnsChange.mock.calls).toEqual([[["quantity"]]]);
  await act(async () => root.render(null));
  expect(onReferencedColumnsChange.mock.calls).toEqual([[["quantity"]], [[]]]);
});
