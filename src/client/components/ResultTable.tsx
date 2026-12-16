import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  flexRender,
  getCoreRowModel,
  useReactTable,
  type ColumnDef,
} from "@tanstack/react-table";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  CaretLeft,
  CaretRight,
  Copy,
  MarkdownLogo,
  Table,
} from "@phosphor-icons/react";
import type { Cell, ResultSet } from "../../shared/types";
import type { TableFormat } from "../../shared/tableTypes";
import { formatTableCell } from "../../shared/tableModel";
import { isNumericColumn, isDateColumn } from "../../shared/column-types";
import { ResultTableFormat } from "./ResultTableFormat";
import { api, getResultRows } from "../api";
import { describeError } from "../error-message";
import { ErrorBox, IconButton, Spinner } from "./UI";
import { tableToMarkdown } from "../../shared/markdown-table";
import { writeClipboardText } from "../clipboard-text";
export function cellText(value: Cell | undefined): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}
function ResultTable({
  result,
  actionsTarget,
  onNotify,
}: {
  result: ResultSet;
  actionsTarget?: HTMLElement | null;
  onNotify: (message: string, tone?: "error" | "success" | "info") => void;
}) {
  const [page, setPage] = useState<{
    resultId: string;
    offset: number;
    rows: Cell[][];
  }>();
  const [requestedOffset, setOffset] = useState(0);
  const limit = 500;
  const offset = Math.min(
    requestedOffset,
    Math.max(0, Math.ceil(result.rowCount / limit) - 1) * limit,
  );
  useEffect(() => setOffset(offset), [offset]);
  // Keep rows during refreshes of this page, never under another page's label.
  const rows =
    page?.resultId === result.id && page.offset === offset ? page.rows : [];
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [copyingMarkdown, setCopyingMarkdown] = useState(false);
  const [numberFormat, setNumberFormat] = useState<TableFormat>("compact");
  const [overrides, setOverrides] = useState(new Map<string, TableFormat>());
  const [compact, setCompact] = useState(true);
  const rowHeight = compact ? 24 : 30;
  const parent = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setOffset(0);
    setPage(undefined);
  }, [result.id]);
  useEffect(() => {
    let valid = true;
    setBusy(true);
    setError("");
    getResultRows(result.id, offset, limit)
      .then((r) => {
        if (valid) setPage({ resultId: result.id, offset, rows: r.rows });
      })
      .catch((e) => {
        if (valid) setError(describeError(e).details);
      })
      .finally(() => {
        if (valid) setBusy(false);
      });
    return () => {
      valid = false;
    };
  }, [result.id, result.rowCount, result.byteCount, offset, reload]);
  const columns = useMemo<ColumnDef<Cell[]>[]>(
    () =>
      result.columns.map((col, index) => {
        const numeric = isNumericColumn(col);
        const date = isDateColumn(col);
        const format =
          overrides.get(col.id) ?? (numeric ? numberFormat : "auto");
        return {
          id: col.id,
          accessorFn: (r) => r[index],
          header: () => (
            <>
              <span title={col.name}>{col.name}</span>
              <small title={col.type}>{col.type}</small>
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
          ),
          cell: (c) => {
            const value = c.getValue() as Cell;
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
          size: Math.min(270, Math.max(140, col.name.length * 9 + 52)),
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
  const columnCount = table.getVisibleLeafColumns().length + 1;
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
      const snapshot = api<{ rows: Cell[][] }>(
        `/api/result-sets/${encodeURIComponent(result.id)}/table`,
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
              setOffset(offset - limit);
              parent.current?.scrollTo(0, 0);
            }}
          >
            <CaretLeft size={14} />
          </IconButton>
          <span>
            {offset + 1}–{Math.min(offset + limit, result.rowCount)}
          </span>
          <IconButton
            label="Следующая страница"
            disabled={offset + limit >= result.rowCount || busy}
            onClick={() => {
              setOffset(offset + limit);
              parent.current?.scrollTo(0, 0);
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
        disabled={!rows.length}
        onClick={copy}
      >
        {busy ? <Spinner /> : <Copy size={15} />}
      </IconButton>
      <IconButton
        label="Скопировать таблицу в Markdown"
        disabled={busy || !!error || copyingMarkdown || !result.columns.length}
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
        >
          <thead>
            <tr>
              <th className="row-number" style={{ width: 48 }}>
                #
              </th>
              {table.getHeaderGroups()[0].headers.map((h) => (
                <th key={h.id} style={{ width: h.getSize() }}>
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
            </tr>
          </thead>
          <tbody>
            {paddingTop > 0 && (
              <tr aria-hidden="true" className="result-table-spacer">
                <td colSpan={columnCount} style={{ height: paddingTop }} />
              </tr>
            )}
            {virtualRows.map((v) => {
              const row = table.getRowModel().rows[v.index];
              return (
                <tr
                  key={row.id}
                  className={`result-data-row${v.index % 2 === 0 ? " is-striped" : ""}`}
                >
                  <td className="row-number">{offset + v.index + 1}</td>
                  {row.getVisibleCells().map((c) => (
                    <td
                      key={c.id}
                      style={{ width: c.column.getSize() }}
                      title={cellText(c.getValue() as Cell)}
                    >
                      {flexRender(c.column.columnDef.cell, c.getContext())}
                    </td>
                  ))}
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
