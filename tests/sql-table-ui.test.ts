// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  VisualTableResult,
  VisualTableSpec,
} from "../src/shared/visual-table";
import {
  parseSqlTableCell,
  formatSqlTableCell,
  formatVisualTableCell,
} from "../src/client/board/sql-table-model";
import { useVisualTableEvaluation } from "../src/client/board/useVisualTableEvaluation";
import { visualTableMarkdown } from "../src/client/board/visual-table-markdown";

const evaluate = vi.hoisted(() => vi.fn());
vi.mock("../src/client/api", () => ({ evaluateVisualTable: evaluate }));
const spec = (formula = "") =>
  ({
    version: 1,
    columns: [{ id: "amount", name: "Сумма", type: "number", formula }],
    rows: [{ id: "row-1", values: { amount: "12" } }],
    edits: [],
  }) as VisualTableSpec;
const response = (value: string): VisualTableResult => ({
  columns: spec().columns,
  rows: [{ id: "row-1", values: { amount: value } }],
  summaries: { amount: value },
  sourceRowCount: 1,
  totalRowCount: 1,
  offset: 0,
  limit: 500,
  sql: "SELECT 1",
  parameters: [],
  elapsedMs: 1,
});
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
let host: HTMLDivElement, root: Root;
let output: ReturnType<typeof useVisualTableEvaluation>;
function Harness({ table, offset = 0, fullRowLimit }: {
  table: VisualTableSpec;
  offset?: number;
  fullRowLimit?: number;
}) {
  output = useVisualTableEvaluation(table, offset, undefined, fullRowLimit);
  return createElement("div", null, output.data?.rows[0]?.values.amount);
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  evaluate.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("keeps exact numeric input and text whitespace without JS Number coercion", () => {
  expect(parseSqlTableCell("9007199254740993.123456789", "number")).toBe(
    "9007199254740993.123456789",
  );
  expect(parseSqlTableCell("1,25", "number")).toBe("1.25");
  expect(parseSqlTableCell("", "number")).toBeNull();
  expect(parseSqlTableCell("  note  ", "text")).toBe("  note  ");
  expect(parseSqlTableCell("false", "boolean")).toBe(false);
  expect(() => parseSqlTableCell("Infinity", "number")).toThrow();
  expect(() => parseSqlTableCell("1e1000", "number")).toThrow(/38/);
  expect(() => parseSqlTableCell("maybe", "boolean")).toThrow();
  expect(
    formatSqlTableCell("9007199254740993.123456789", "number").replaceAll(
      /\s/g,
      "",
    ),
  ).toBe("9007199254740993,123456789");
});
it("applies explicit precision below the first compact scale as well", () => {
  const column = spec().columns[0];
  expect(formatVisualTableCell("123", column, { decimals: 2 })).toBe("123.00");
  expect(formatVisualTableCell("9.8", column, { decimals: 0 })).toBe("10");
  expect(formatVisualTableCell("1234", column, { decimals: 2 })).toBe("1.23k");
  expect(formatVisualTableCell("9.8", column, {})).toBe("9,8");
  expect(
    formatVisualTableCell("9.8", column, { format: "auto", decimals: 0 }),
  ).toBe("9,8");
});
it("copies every evaluated row in table order and with grid formatting", async () => {
  const table = spec("1");
  const firstPage = { ...response("1234.5"), totalRowCount: 2 };
  evaluate.mockResolvedValueOnce({ ...response("0"), offset: 1 });
  expect(await visualTableMarkdown(table, firstPage)).toBe(
    "| Сумма |\n| --- |\n| 1.2k |\n| 0 |",
  );
  expect(evaluate).toHaveBeenCalledExactlyOnceWith({
    table,
    offset: 1,
    limit: 2000,
  });
});
it("copies empty manual captions and keeps an explicitly named column in Markdown", async () => {
  const table = spec();
  table.headerRow = false;
  table.columns = [
    { id: "amount", name: "Столбец 1", type: "number", autoName: true },
    { id: "city", name: "Столбец 2", type: "text" },
  ];
  const page = {
    ...response("12"), columns: table.columns,
    rows: [{ id: "row-1", values: { amount: "12", city: "Омск" } }],
  };
  expect(await visualTableMarkdown(table, page)).toBe(
    "|  | Столбец 2 |\n| --- | --- |\n| 12 | Омск |",
  );
});
it("skips layout-only resizes while still tracking changes to a column named width", async () => {
  evaluate.mockResolvedValue(response("12"));
  const render = (width: number, value: number) => {
    const table = spec();
    table.columns[0] = { id: "width", name: "Ширина", type: "number", width };
    table.rows![0].values = { width: value };
    return act(async () => root.render(createElement(Harness, { table })));
  };
  await render(150, 12);
  await render(240, 12);
  expect(evaluate).toHaveBeenCalledOnce();
  expect(output.stale).toBe(false);
  await render(240, 13);
  expect(evaluate).toHaveBeenCalledTimes(2);
  expect(evaluate.mock.lastCall?.[0].table.rows[0].values.width).toBe(13);
});

function page(offset: number, limit: number, total = 2750) {
  return {
    ...response("42"),
    offset,
    limit,
    rows: Array.from({ length: Math.min(limit, total - offset) }, (_, index) => ({
      id: String(offset + index),
      values: { amount: offset + index },
    })),
    totalRowCount: total,
    sourceRowCount: 4000,
  };
}
const renderPage = (fullRowLimit?: number, offset = 0) => act(async () => {
  root.render(createElement(Harness, {
    table: { ...spec(), sourceResultSetId: "source", scrollable: fullRowLimit === undefined },
    offset,
    fullRowLimit,
  }));
});
it("loads every filtered row in order, reusing the initial page when scrolling changes", async () => {
  evaluate.mockImplementation(async ({ offset, limit }) => page(offset, limit));
  await renderPage();
  expect(output.data?.rows).toHaveLength(500);
  await renderPage(Infinity);
  expect(evaluate.mock.calls.map(([{ offset, limit }]) => [offset, limit])).toEqual([
    [0, 500], [500, 2000], [2500, 250],
  ]);
  expect(output.data?.rows.map(row => row.id)).toEqual(
    Array.from({ length: 2750 }, (_, i) => String(i)),
  );
  expect(output.data?.summaries).toEqual({ amount: "42" });
  expect(output.stale).toBe(false);
  await renderPage();
  expect(output.data?.rows).toHaveLength(500);
  expect(evaluate).toHaveBeenCalledTimes(3);
});
it("keeps all previous rows until a recalculation finishes, including on continuation failure", async () => {
  const pending = deferred<VisualTableResult>();
  evaluate.mockResolvedValueOnce(page(0, 500, 602))
    .mockResolvedValueOnce(page(500, 102, 602))
    .mockResolvedValueOnce(page(0, 500, 600))
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(page(500, 100, 600));
  const renderFormula = (formula: string) => act(async () => {
    root.render(createElement(Harness, { table: spec(formula), fullRowLimit: Infinity }));
  });
  await renderFormula("1");
  const previous = output.data;
  expect(previous?.rows).toHaveLength(602);
  await renderFormula("2");
  expect(output.stale).toBe(true);
  expect(output.data).toBe(previous);
  await act(async () => pending.reject(new Error("Ошибка загрузки")));
  expect(output.error).toContain("Ошибка загрузки");
  expect(output.data).toBe(previous);
  await act(async () => output.retry());
  expect(output.data?.rows).toHaveLength(600);
  expect(output.stale).toBe(false);
});
it("respects the slide's start and explicit range without changing the table total", async () => {
  evaluate.mockImplementation(async ({ offset, limit }) => page(offset, limit));
  await renderPage(630, 400);
  expect(output.data?.rows).toHaveLength(630);
  expect(output.data?.rows.at(-1)?.id).toBe("1029");
  expect(output.data?.totalRowCount).toBe(2750);
  expect(evaluate.mock.lastCall?.[0]).toMatchObject({ offset: 900, limit: 130 });
  await renderPage(4, 400);
  expect(output.data?.rows.map(row => row.id)).toEqual(["400", "401", "402", "403"]);
  expect(evaluate).toHaveBeenCalledTimes(2);
});
it("does not restart a small table's in-flight request on scroll toggles", async () => {
  const pending = deferred<VisualTableResult>();
  evaluate.mockReturnValue(pending.promise);
  await renderPage();
  await renderPage(Infinity);
  await act(async () => pending.resolve(page(0, 500, 21)));
  await renderPage();
  expect(output.data?.rows).toHaveLength(21);
  expect(evaluate).toHaveBeenCalledOnce();
});
it("aborts pending continuation pages when scrolling is re-enabled", async () => {
  const pending = deferred<VisualTableResult>();
  evaluate.mockResolvedValueOnce(page(0, 500)).mockReturnValueOnce(pending.promise);
  await renderPage(Infinity);
  expect(output.busy).toBe(true);
  expect(output.stale).toBe(true);
  const signal = evaluate.mock.calls[1][1] as AbortSignal;
  await renderPage();
  expect(signal.aborted).toBe(true);
  expect(output.busy).toBe(false);
  expect(output.stale).toBe(false);
  await act(async () => pending.resolve(page(500, 2000)));
  expect(evaluate).toHaveBeenCalledTimes(2);
  expect(output.data?.rows).toHaveLength(500);
});
it("stops an empty continuation and retries from the last successful page", async () => {
  evaluate.mockResolvedValueOnce(page(0, 500, 510))
    .mockResolvedValueOnce({ ...page(500, 10, 510), rows: [] })
    .mockResolvedValueOnce(page(500, 10, 510));
  await renderPage(Infinity);
  expect(output.error).toContain("строки");
  expect(output.busy).toBe(false);
  expect(output.stale).toBe(true);
  await act(async () => output.retry());
  expect(output.data?.rows).toHaveLength(510);
  expect(output.stale).toBe(false);
  expect(output.error).toBeUndefined();
  expect(evaluate).toHaveBeenCalledTimes(3);
});
it("does not replace newer query data when an aborted older request resolves", async () => {
  const older = deferred<VisualTableResult>(),
    newer = deferred<VisualTableResult>();
  evaluate
    .mockReturnValueOnce(older.promise)
    .mockReturnValueOnce(newer.promise);
  await act(async () =>
    root.render(createElement(Harness, { table: spec("1") })),
  );
  const signal = evaluate.mock.calls[0][1] as AbortSignal;
  await act(async () =>
    root.render(createElement(Harness, { table: spec("2") })),
  );
  expect(signal.aborted).toBe(true);
  await act(async () => newer.resolve(response("2")));
  await act(async () => older.resolve(response("1")));
  expect(output.data?.rows[0].values.amount).toBe("2");
  expect(host.textContent).toBe("2");
});
it("keeps the last successful rows and marks them stale after a formula error", async () => {
  evaluate.mockResolvedValueOnce(response("24"));
  await act(async () =>
    root.render(createElement(Harness, { table: spec("12 * 2") })),
  );
  evaluate.mockRejectedValueOnce(new Error("Нет столбца «Ошибка»"));
  await act(async () =>
    root.render(createElement(Harness, { table: spec("Ошибка * 2") })),
  );
  expect(output.data?.rows[0].values.amount).toBe("24");
  expect(output.stale).toBe(true);
  expect(output.error).toContain("Ошибка");
});
it("translates serialized validation issues from older servers and keeps other diagnostics", async () => {
  const issue = {
    code: "invalid_type",
    expected: "int",
    format: "safeint",
    path: ["columns", 0, "width"],
    message: "Invalid input: expected int, received number",
  };
  evaluate.mockRejectedValueOnce(new Error(JSON.stringify([issue])));
  await act(async () =>
    root.render(createElement(Harness, { table: spec("1") })),
  );
  expect(output.error).toBe(
    "Ширина столбца должна быть целым числом от 48 до 2000 пикселей.",
  );
  const diagnostic = "[DuckDB] Connection closed";
  evaluate.mockRejectedValueOnce(new Error(diagnostic));
  await act(async () =>
    root.render(createElement(Harness, { table: spec("2") })),
  );
  expect(output.error).toBe(diagnostic);
  const unrelated = JSON.stringify([
    { code: "DB_ERROR", path: ["table"], message: "Connection closed" },
  ]);
  evaluate.mockRejectedValueOnce(new Error(unrelated));
  await act(async () =>
    root.render(createElement(Harness, { table: spec("3") })),
  );
  expect(output.error).toBe(unrelated);
});
it("limits simultaneous evaluations and skips cards removed while waiting", async () => {
  const pending = deferred<VisualTableResult>();
  evaluate.mockReturnValue(pending.promise);
  const renderCards = (ids: number[]) =>
    act(async () => {
      root.render(
        createElement(
          "div",
          null,
          ids.map((id) =>
            createElement(Harness, { key: id, table: spec(String(id)) }),
          ),
        ),
      );
    });
  await renderCards([1, 2, 3, 4, 5]);
  expect(evaluate).toHaveBeenCalledTimes(2);
  await renderCards([1, 2, 3, 5]);
  await act(async () => pending.resolve(response("0")));
  expect(
    evaluate.mock.calls.map(([{ table }]) => table.columns[0].formula),
  ).toEqual(["1", "2", "3", "5"]);
});
it("aborts an evaluation when its table is unmounted", async () => {
  evaluate.mockImplementation(
    (_input, signal: AbortSignal) =>
      new Promise((_resolve, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason)),
      ),
  );
  await act(async () => root.render(createElement(Harness, { table: spec() })));
  const signal = evaluate.mock.calls[0][1] as AbortSignal;
  await act(async () => root.render(null));
  expect(signal.aborted).toBe(true);
});

it("opens the selected column from its title while sorting remains independent", async () => {
  const { SqlTableHeader } = await import("../src/client/board/SqlTableHeader");
  const openEditor = vi.fn(),
    sort = vi.fn();
  const header = new SqlTableHeader();
  const params = {
    eGridHeader: document.createElement("div"),
    definition: {
      id: "amount",
      name: "Сумма",
      type: "number",
      formula: "Цена * 2",
      summary: "sum",
    },
    editable: true,
    selected: false,
    openEditor,
    sort,
  };
  header.init(params as never);
  host.append(header.getGui());
  expect(
    host.querySelector("input,select,.sql-table-column-formula"),
  ).toBeNull();
  const name = host.querySelector<HTMLButtonElement>(
    '[data-column-name="amount"]',
  )!;
  expect(name.tagName).toBe("BUTTON");
  name.focus();
  expect(openEditor).not.toHaveBeenCalled();
  name.click();
  expect(openEditor).toHaveBeenCalledOnce();
  expect(sort).not.toHaveBeenCalled();
  host.querySelector<HTMLButtonElement>(".sql-table-column-sort")!.click();
  expect(sort).toHaveBeenCalledOnce();
  expect(openEditor).toHaveBeenCalledOnce();
  header.refresh({
    ...params,
    selected: true,
    definition: { ...params.definition, name: "Итог" },
  } as never);
  expect(host.querySelector('[data-column-name="amount"]')).toBe(name);
  expect(name.textContent).toBe("Итог");
  expect(name.getAttribute("aria-expanded")).toBe("true");
});
it("keeps read-only headers as plain names without editor or sorting controls", async () => {
  const { SqlTableHeader } = await import("../src/client/board/SqlTableHeader");
  const header = new SqlTableHeader();
  header.init({
    eGridHeader: document.createElement("div"),
    definition: {
      id: "amount",
      name: "Сумма",
      type: "number",
      formula: "Цена * 2",
    },
    editable: false,
    openEditor: vi.fn(),
    sort: vi.fn(),
  } as never);
  host.append(header.getGui());
  expect(host.querySelector("button,input,select")).toBeNull();
  expect(host.textContent).toBe("Сумма");
});
