import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  flexRender,
  getCoreRowModel,
  useReactTable,
  type ColumnDef,
  type SortingState,
} from "@tanstack/react-table";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ArrowDown,
  ArrowsDownUp,
  ArrowUp,
  CaretLeft,
  CaretRight,
  Copy,
  MarkdownLogo,
  Table,
} from "@phosphor-icons/react";
import type { Cell, ResultSet } from "../../shared/types";
import type { TableFormat, TableSpec } from "../../shared/tableTypes";
import { formatTableCell } from "../../shared/tableModel";
import { isNumericColumn, isDateColumn } from "../../shared/column-types";
import { ResultTableFormat } from "./ResultTableFormat";
import { api, getResultRows, resultSortQuery } from "../api";
import { describeError } from "../error-message";
import { ErrorBox, IconButton, Spinner } from "./UI";
import { tableToMarkdown } from "../../shared/markdown-table";
import { writeClipboardText } from "../clipboard-text";
import { useMemoryPressure } from "../memory-pressure";
import { bindTableScroll } from "../table-scroll";
import { SQL_IDLE_MS } from "./sql-model-retention";
export function cellText(value: Cell | undefined): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}
const originalOrder: SortingState = [];

function ResultTable({
  result,
  visible = true,
  actionsTarget,
  onNotify,
}: {
  result: ResultSet;
  visible?: boolean;
  actionsTarget?: HTMLElement | null;
  onNotify: (message: string, tone?: "error" | "success" | "info") => void;
}) {
  const [page, setPage] = useState<{
    resultId: string;
    offset: number;
    sorting: SortingState;
    rowCount: number;
    byteCount: number;
    reload: number;
    rows: Cell[][];
  }>();
  const [view, setView] = useState({
    resultId: result.id,
    offset: 0,
    sorting: originalOrder,
  });
  const sorting = view.resultId === result.id ? view.sorting : originalOrder;
  const sort = useMemo<NonNullable<TableSpec["sort"]>[] | undefined>(() => {
    if (!sorting.length) return;
    return sorting.map(({ id, desc }) => ({
      column: id, direction: desc ? "desc" : "asc",
    }));
  }, [sorting]);
  const limit = 500;
  const offset = Math.min(
    view.resultId === result.id ? view.offset : 0,
    Math.max(0, Math.ceil(result.rowCount / limit) - 1) * limit,
  );
  useEffect(() => {
    if (view.resultId !== result.id || view.offset !== offset)
      setView({ resultId: result.id, offset, sorting });
  }, [view, result.id, offset, sorting]);
  // Keep the virtualizer and its rows in place until the new order arrives.
  // A different result must never inherit these rows, even for one frame.
  const [error, setError] = useState("");
  const displayedPage = page?.resultId === result.id &&
    ((page.offset === offset && page.sorting === sorting) || !error) ? page : undefined;
  const rows = displayedPage?.rows ?? [];
  const currentOrder = displayedPage?.offset === offset && displayedPage.sorting === sorting;
  const displayedOffset = displayedPage?.offset ?? offset;
  const [busy, setBusy] = useState(true);
  const [reload, setReload] = useState(0);
  const [copyingMarkdown, setCopyingMarkdown] = useState(false);
  const [numberFormat, setNumberFormat] = useState<TableFormat>("auto");
  const [overrides, setOverrides] = useState(new Map<string, TableFormat>());
  const [compact, setCompact] = useState(true);
  const rowHeight = compact ? 24 : 30;
  const parent = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (parent.current) return bindTableScroll(parent.current);
  }, []);
  const pressure = useMemoryPressure();
  const restorePosition = useRef<{ top: number; left: number } | null>(null);
  useLayoutEffect(() => {
    if (!parent.current || !visible || !page || !restorePosition.current) return;
    parent.current.scrollTop = restorePosition.current.top;
    parent.current.scrollLeft = restorePosition.current.left;
    restorePosition.current = null;
  }, [page, visible]);
  useEffect(() => {
    if (visible || !page) return;
    const timer = setTimeout(() => {
      if (parent.current)
        restorePosition.current = { top: parent.current.scrollTop, left: parent.current.scrollLeft };
      setPage(undefined);
    }, pressure ? 0 : SQL_IDLE_MS);
    return () => clearTimeout(timer);
  }, [visible, page, pressure]);
  useEffect(() => {
    if (!visible) return;
    if (page?.resultId === result.id && page.offset === offset &&
        page.sorting === sorting && page.rowCount === result.rowCount &&
        page.byteCount === result.byteCount && page.reload === reload) {
      setBusy(false);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    setBusy(true);
    setError("");
    getResultRows(result.id, offset, limit, { sort, signal })
      .then(({ rows }) => {
        if (!signal.aborted)
          setPage({
            resultId: result.id, offset, sorting, rows, reload,
            rowCount: result.rowCount, byteCount: result.byteCount,
          });
      })
      .catch((e) => {
        if (!signal.aborted) setError(describeError(e).details);
      })
      .finally(() => {
        if (!signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [
    visible,
    page,
    result.id,
    result.rowCount,
    result.byteCount,
    offset,
    sort,
    sorting,
    reload,
  ]);
  const columns = useMemo<(ColumnDef<Cell[]> & { renderValue: (value: Cell) => ReactNode })[]>(
    () =>
      result.columns.map((col, index) => {
        const numeric = isNumericColumn(col);
        const date = isDateColumn(col);
        const format =
          overrides.get(col.id) ?? (numeric ? numberFormat : "auto");
        return {
          id: col.id,
          accessorFn: (r) => r[index],
          header: ({ column, table }) => {
            const direction = column.getIsSorted();
            const priority = direction && table.getState().sorting.length > 1
              ? column.getSortIndex() + 1
              : undefined;
            const order = priority ? ` · Приоритет ${priority}` : "";
            const Arrow =
              direction === "asc"
                ? ArrowUp
                : direction === "desc"
                  ? ArrowDown
                  : ArrowsDownUp;
            const action =
              direction === "desc"
                ? "Снять сортировку по столбцу"
                : direction === "asc"
                  ? "Сортировать по убыванию"
                  : "Сортировать по возрастанию";
            return (
              <>
                <button
                  type="button"
                  className="result-column-sort"
                  aria-label={`${action} · ${col.name}${order}`}
                  title={`${col.name} (${col.type})${order} · ${action}`}
                  onClick={column.getToggleSortingHandler()}
                >
                  <span>{col.name}</span>
                  <Arrow size={13} weight="bold" aria-hidden="true" />
                  {priority && <b aria-hidden="true">{priority}</b>}
                  <small>{col.type}</small>
                </button>
                {(numeric || date) && (
                  <ResultTableFormat
                    target={{ column: col.name, date }}
                    format={format}
                    onChange={(value) =>
                      setOverrides((previous) =>
                        new Map(previous).set(col.id, value),
                      )
                    }
                  />
                )}
              </>
            );
          },
          renderValue: (value: Cell) => {
            return (
              <span
                className={
                  value === null
                    ? "null-value"
                    : typeof value === "number" || numeric
                      ? "numeric-value"
                      : ""
                }
              >
                {format === "auto" || value == null
                  ? cellText(value)
                  : formatTableCell(value, col, { format }).text}
              </span>
            );
          },
          size: Math.min(
            270,
            Math.max(140, col.name.length * 9 + (numeric || date ? 68 : 48)),
          ),
          minSize: 80,
          maxSize: 800,
        };
      }),
    [result.columns, numberFormat, overrides],
  );
  const table = useReactTable({
    data: rows,
    columns,
    getCoreRowModel: getCoreRowModel(),
    columnResizeMode: "onChange",
    manualSorting: true,
    isMultiSortEvent: () => true,
    sortDescFirst: false,
    state: { sorting },
    onSortingChange: (update) => {
      const next = typeof update === "function" ? update(sorting) : update;
      setView({ resultId: result.id, offset: 0, sorting: next });
      if (parent.current) parent.current.scrollTop = 0;
    },
  });
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => parent.current,
    estimateSize: () => rowHeight,
    overscan: 10,
  });
  const previousHeight = useRef(rowHeight);
  useLayoutEffect(() => {
    if (previousHeight.current === rowHeight) return;
    previousHeight.current = rowHeight;
    virtual.measure();
  }, [rowHeight, virtual]);
  const virtualRows = virtual.getVirtualItems();
  const paddingTop = virtualRows[0]?.start ?? 0;
  const paddingBottom = virtualRows.length
    ? Math.max(0, virtual.getTotalSize() - virtualRows.at(-1)!.end)
    : 0;
  const headers = table.getHeaderGroups()[0].headers;
  const wide = headers.length > 32;
  const horizontal = useVirtualizer({
    horizontal: true,
    enabled: wide,
    count: wide ? headers.length : 0,
    getScrollElement: () => parent.current,
    estimateSize: i => headers[i].getSize(),
    paddingStart: 48,
    overscan: 4,
  });
  const sizing = table.getState().columnSizing;
  useLayoutEffect(() => {
    if (wide) horizontal.measure();
  }, [horizontal, wide, columns, sizing]);
  const virtualColumns = wide ? horizontal.getVirtualItems() : [];
  const start = virtualColumns[0]?.index ?? 0;
  const end = virtualColumns.length ? virtualColumns.at(-1)!.index + 1 : wide ? 16 : headers.length;
  const displayed = headers.slice(start, end);
  const before = virtualColumns.length ? Math.max(0, virtualColumns[0].start - 48) : 0;
  const after = virtualColumns.length
    ? Math.max(0, horizontal.getTotalSize() - virtualColumns.at(-1)!.end)
    : wide ? headers.slice(end).reduce((sum, h) => sum + h.getSize(), 0) : 0;
  const columnCount = displayed.length + 1 + Number(before > 0) + Number(after > 0);
  async function copy() {
    try {
      const text = [
        result.columns.map((c) => c.name).join("\t"),
        ...rows.map((r) =>
          r
            .map((v) => (v === null ? "" : cellText(v).replaceAll("\t", " ")))
            .join("\t"),
        ),
      ].join("\n");
      await navigator.clipboard.writeText(text);
      onNotify("Текущая страница скопирована", "success");
    } catch {
      onNotify("Не удалось скопировать. Выделите данные вручную.", "error");
    }
  }
  async function copyMarkdown() {
    if (copyingMarkdown) return;
    setCopyingMarkdown(true);
    const controller = new AbortController();
    try {
      // Date-batch results grow under the same ID; never put a partial SQL
      // result into the board's immutable snapshot cache.
      const order = sort ? "?" + resultSortQuery(sort) : "";
      const snapshot = api<{ rows: Cell[][] }>(
        `/api/result-sets/${encodeURIComponent(result.id)}/table${order}`,
        { signal: controller.signal },
      );
      await writeClipboardText(
        snapshot.then(({ rows: allRows }) =>
          tableToMarkdown(
            result.columns.map((column) => column.name),
            allRows.map((row) => row.map(cellText)),
          ),
        ),
      );
      onNotify("Таблица скопирована в Markdown", "success");
    } catch {
      onNotify(
        "Не удалось скопировать таблицу в Markdown. Попробуйте ещё раз.",
        "error",
      );
    } finally {
      controller.abort();
      setCopyingMarkdown(false);
    }
  }
  const actions = (
    <>
      {error && (
        <button
          type="button"
          className="text-button"
          onClick={() => setReload((value) => value + 1)}
        >
          Повторить загрузку
        </button>
      )}
      {result.rowCount > limit && (
        <span
          className="result-pagination"
          role="group"
          aria-label="Страницы результата"
        >
          <IconButton
            label="Предыдущая страница"
            disabled={offset === 0 || busy}
            onClick={() => {
              setView({ resultId: result.id, offset: offset - limit, sorting });
              if (parent.current) parent.current.scrollTop = 0;
            }}
          >
            <CaretLeft size={14} />
          </IconButton>
          <span>
            {displayedOffset + 1}–{Math.min(displayedOffset + limit, result.rowCount)}
          </span>
          <IconButton
            label="Следующая страница"
            disabled={offset + limit >= result.rowCount || busy}
            onClick={() => {
              setView({ resultId: result.id, offset: offset + limit, sorting });
              if (parent.current) parent.current.scrollTop = 0;
            }}
          >
            <CaretRight size={14} />
          </IconButton>
        </span>
      )}
      <ResultTableFormat
        target={{
          compact,
          setCompact,
          hasNumbers: result.columns.some(isNumericColumn),
        }}
        format={numberFormat}
        onChange={(value) => {
          setNumberFormat(value);
          setOverrides((previous) => {
            const next = new Map(previous);
            for (const column of result.columns)
              if (isNumericColumn(column)) next.delete(column.id);
            return next;
          });
        }}
      />
      <IconButton
        label="Скопировать текущую страницу"
        disabled={!currentOrder || busy || !!error || !rows.length}
        onClick={copy}
      >
        {busy ? <Spinner /> : <Copy size={15} />}
      </IconButton>
      <IconButton
        label="Скопировать таблицу в Markdown"
        disabled={!currentOrder || busy || !!error || copyingMarkdown || !result.columns.length}
        onClick={() => void copyMarkdown()}
      >
        {copyingMarkdown ? <Spinner /> : <MarkdownLogo size={15} />}
      </IconButton>
    </>
  );
  return (
    <div className="result-table-shell">
      {actionsTarget
        ? createPortal(actions, actionsTarget)
        : actionsTarget === undefined && (
            <div className="result-table-actions">{actions}</div>
          )}
      {error && (
        <div className="result-refresh-error">
          <ErrorBox
            error={error}
            title="Не удалось загрузить строки результата."
            hint="Повторите загрузку. Это прочитает сохранённый результат без повторного выполнения SQL."
          />
        </div>
      )}
      <div className="result-table-scroll" ref={parent} aria-busy={busy}>
        <table
          className={`result-table${compact ? " is-compact" : ""}`}
          style={{ width: table.getTotalSize() + 48 }}
          aria-colcount={headers.length + 1}
        >
          <thead>
            <tr>
              <th className="row-number" style={{ width: 48 }}>
                #
              </th>
              {before > 0 && <th aria-hidden="true" style={{ width: before, padding: 0 }} />}
              {displayed.map((h, i) => (
                <th
                  key={h.id}
                  aria-colindex={start + i + 2}
                  scope="col"
                  style={{ width: h.getSize() }}
                  aria-sort={
                    h.column.getIsSorted() === "asc"
                      ? "ascending"
                      : h.column.getIsSorted() === "desc"
                        ? "descending"
                        : undefined
                  }
                >
                  {flexRender(h.column.columnDef.header, h.getContext())}
                  <div
                    role="separator"
                    aria-label={`Ширина столбца ${h.column.id}`}
                    aria-orientation="vertical"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                        e.preventDefault();
                        table.setColumnSizing((s) => ({
                          ...s,
                          [h.column.id]: Math.max(
                            80,
                            h.getSize() + (e.key === "ArrowRight" ? 16 : -16),
                          ),
                        }));
                      }
                    }}
                    onMouseDown={h.getResizeHandler()}
                    onTouchStart={h.getResizeHandler()}
                    className={`column-resizer ${h.column.getIsResizing() ? "is-resizing" : ""}`}
                  />
                </th>
              ))}
              {after > 0 && <th aria-hidden="true" style={{ width: after, padding: 0 }} />}
            </tr>
          </thead>
          <tbody>
            {paddingTop > 0 && (
              <tr aria-hidden="true" className="result-table-spacer">
                <td colSpan={columnCount} style={{ height: paddingTop }} />
              </tr>
            )}
            {virtualRows.map((v) => {
              // Manual sorting already arrived in page order. Reading the
              // raw row avoids building a Cell object per offscreen column.
              const row = rows[v.index];
              return (
                <tr
                  key={v.index}
                  className={`result-data-row${v.index % 2 === 0 ? " is-striped" : ""}`}
                >
                  <td className="row-number">{displayedOffset + v.index + 1}</td>
                  {before > 0 && <td aria-hidden="true" style={{ width: before, padding: 0 }} />}
                  {displayed.map((h, i) => (
                    <td
                      key={h.id}
                      aria-colindex={start + i + 2}
                      style={{ width: h.getSize() }}
                      title={cellText(row[start + i])}
                    >
                      {columns[start + i].renderValue(row[start + i])}
                    </td>
                  ))}
                  {after > 0 && <td aria-hidden="true" style={{ width: after, padding: 0 }} />}
                </tr>
              );
            })}
            {paddingBottom > 0 && (
              <tr aria-hidden="true" className="result-table-spacer">
                <td colSpan={columnCount} style={{ height: paddingBottom }} />
              </tr>
            )}
          </tbody>
        </table>
        {!busy && !error && rows.length === 0 && (
          <div className="table-empty">
            <Table size={22} />
            <span>Запрос выполнен. Строк нет.</span>
          </div>
        )}
      </div>
    </div>
  );
}

export default memo(ResultTable);
