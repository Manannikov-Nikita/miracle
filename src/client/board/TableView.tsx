import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  CaretLeft,
  CaretRight,
  CheckSquare,
  MarkdownLogo,
  Square,
} from "@phosphor-icons/react";
import type { Cell, ResultSet } from "../../shared/types";
import { visualTableErrorMessage, type VisualTableSpec } from "../../shared/visual-table";
import type { TableSpec, TableViewColumn } from "../../shared/tableTypes";
import { tableColumnWidths } from "../../shared/tableTypes";
import { cycleSort, sortPriorities } from "../../shared/table-sort";
import { ariaSort, sortArrow, sortDescription } from "./table-sort-display";
import { getResultRows } from "../api";
import { ErrorBox } from "../components/UI";
import { cellText, isNumericColumn } from "./model";
import { tableCellDisplay, tableSummaryDisplay } from "./table-cell-display";
import { branchColumns, branchLabel, branchWidthEm, nestedRows } from "./table-nesting";
import { editTableColumnName } from "./table-column-rename";
import { fitTableColumnWidths, measureTableColumns, shrinkTableColumnWidths } from "./table-column-widths";
import {
  buildTable,
  needsFullTableSnapshot,
  snapshotTableSpec,
  formatTableCell,
  summaryNames,
  tablePalette,
  tableBarPercent,
  tableCellBackground,
} from "./tableModel";
import { selectedTableLayout } from "./board-sql-table";
import {
  acquireTableSnapshot,
  acquireVisualTableSnapshot,
} from "./tableSnapshot";
import { tableToMarkdown } from "../../shared/markdown-table";
import { writeClipboardText } from "../clipboard-text";
import { useBoardTableMenu } from "./board-table-menu";
import { htmlTableHeight, measureHtmlTableContent, observeBoardTableHeight } from "./table-content-size";
import { tableAppearanceProps, tableRowHeight } from "./table-appearance";
import { useRoleColors } from "../colors/role-colors";
import { resolveTableColors } from "../../shared/board-role-colors";
import { useSlideTable, useSlideTableMeasure } from "./slide-table-context";
import { useBoardFont } from "../font-preferences";
import BoardTableSurface from "./BoardTableSurface";
import "./table-view.css";

const SnapshotTableGrid = lazy(() => import("./SnapshotTableGrid"));

const pageSize = 200;

function stretchHtmlRows(
  table: HTMLTableElement,
  viewport: HTMLElement,
  fill: boolean,
) {
  const body = table.tBodies[0];
  if (!body) return;
  if (table.dataset.tableNaturalHeight) {
    for (const row of body.rows) row.style.removeProperty("height");
    delete table.dataset.tableNaturalHeight;
  }
  // A virtual spacer represents offscreen rows. Stretch only a complete page.
  if (!fill || !body.rows.length || body.querySelector(".table-view-spacer"))
    return;
  const naturalHeight = htmlTableHeight(table);
  const space = viewport.clientHeight - naturalHeight;
  if (!naturalHeight || space <= 0) return;

  // Measure before writing so wrapped rows keep their intrinsic height and
  // sticky headings and totals never receive any of the extra space.
  const heights = Array.from(
    body.rows,
    (row) => Number.parseFloat(getComputedStyle(row).height) || row.offsetHeight,
  );
  table.dataset.tableNaturalHeight = String(naturalHeight);
  const extra = Math.floor(space / heights.length);
  const remainder = space % heights.length;
  heights.forEach((height, index) => {
    const added = index < remainder ? extra + 1 : extra;
    body.rows[index].style.height = `${height + added}px`;
  });
}

function contentKey(value: unknown) {
  return JSON.stringify(value, (_key, part) =>
    part && typeof part === "object" && !Array.isArray(part)
      ? Object.fromEntries(
          Object.keys(part)
            .sort()
            .map((key) => [key, part[key]]),
        )
      : part,
  );
}

export default function TableView({
  result,
  initialRows,
  spec: savedSpec,
  visibleColumns,
  onChange,
  boardGrid = false,
  visualTable,
  onEditSourceFormula,
}: {
  result: Pick<ResultSet, "id" | "columns" | "rowCount">;
  initialRows: Cell[][];
  boardGrid?: boolean;
  visualTable?: VisualTableSpec;
  onEditSourceFormula?: (id: string) => void;
  spec?: TableSpec;
  visibleColumns?: string[];
  onChange?: (spec: TableSpec) => void;
}) {
  const authoredSpec = useMemo(
    () =>
      selectedTableLayout(
        result.columns,
        savedSpec && snapshotTableSpec(result.columns, savedSpec),
        visibleColumns,
      ),
    [savedSpec, result.columns, visibleColumns],
  );
  const sourceKey = useMemo(
    () => (visualTable ? JSON.stringify(visualTable) : result.id),
    [result.id, visualTable],
  );
  const currentGrid = useRef(visualTable);
  currentGrid.current = visualTable;
  const sortScope = contentKey([
    result.id,
    authoredSpec.sort,
    authoredSpec.sourceSchema,
    authoredSpec.pivot,
    authoredSpec.reshape,
  ]);
  const [localSort, setLocalSort] = useState<{
    scope: string;
    sort: TableSpec["sort"];
  } | null>(null);
  const spec = useMemo(
    () =>
      localSort?.scope === sortScope
        ? { ...authoredSpec, sort: localSort.sort }
        : authoredSpec,
    [authoredSpec, localSort, sortScope],
  );
  useEffect(() => {
    setLocalSort(null);
  }, [sortScope]);
  // Identical server echoes must not reset the reader's page or scroll.
  const pageKey = contentKey([result.id, spec]);
  const full = !!visualTable || needsFullTableSnapshot(spec);
  const [expanded, setExpanded] = useState(false);
  const [gridOffset, setOffset] = useState(0);
  const frame = useSlideTable();
  const slide = !expanded ? frame : null;
  // Pivot and snapshot tables keep the sort gutter when the slide loses focus.
  const separateSort = Boolean(slide?.editor || onChange);
  const priorities = useMemo(() => sortPriorities(spec.sort), [spec.sort]);
  const offset = slide?.start ?? gridOffset;
  const [rows, setRows] = useState<Cell[][]>(initialRows);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [retry, setRetry] = useState(0);
  const [copyStatus, setCopyStatus] = useState("");
  const [renameError, setRenameError] = useState("");
  const [copying, setCopying] = useState(false);
  const [visible, setVisible] = useState(false);
  const [loadedFull, setLoadedFull] = useState(false);
  const [loadedOffset, setLoadedOffset] = useState(0);
  const [loadedId, setLoadedId] = useState(sourceKey);
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const card = host?.closest("[data-board-card-menu]");
    if (!card || !onEditSourceFormula) return;
    const edit = (event: Event) => {
      const id = (event as CustomEvent).detail;
      if (typeof id === "string") onEditSourceFormula(id);
    };
    card.addEventListener("miracle:edit-column-formula", edit);
    return () => card.removeEventListener("miracle:edit-column-formula", edit);
  }, [host, onEditSourceFormula]);
  useEffect(() => {
    if (!host || !full) return;
    // The canvas card already gates its first mount. Keep its AG Grid and
    // native scroll position when the user pans away, including in expanded view.
    if (frame || (boardGrid && (expanded || host.closest("[data-board-table-card]"))) ||
        typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => setVisible(entries.some((entry) => entry.isIntersecting)),
      { rootMargin: "100px" },
    );
    observer.observe(host);
    return () => observer.disconnect();
  }, [host, boardGrid, expanded, full, !!frame]);
  useEffect(() => {
    setOffset(0);
    scroll.current?.scrollTo(0, 0);
  }, [pageKey]);
  useEffect(() => {
    let live = true;
    setError(null);
    if (full && !visible) {
      setLoadedFull(false);
      setRows([]);
      return;
    }
    setBusy(true);
    const read = currentGrid.current
      ? acquireVisualTableSnapshot(currentGrid.current)
      : full
        ? acquireTableSnapshot(result.id)
        : undefined;
    const pending =
      read?.promise ??
      (offset === 0
        ? Promise.resolve({ rows: initialRows })
        : getResultRows(result.id, offset, pageSize));
    pending
      .then((data) => {
        if (!live) return;
        setRows(data.rows);
        setLoadedFull(full);
        setLoadedOffset(full ? 0 : offset);
        setLoadedId(sourceKey);
      })
      .catch((e) => {
        if (live) setError(e instanceof Error ? e : new Error(String(e)));
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
      read?.release();
    };
  }, [
    result.id,
    sourceKey,
    full,
    full ? 0 : offset,
    initialRows,
    retry,
    full ? visible : true,
  ]);
  const prepared = useMemo(() => {
    if (
      sourceKey !== loadedId ||
      full !== loadedFull ||
      (!full && offset !== loadedOffset)
    )
      return null;
    try {
      return { data: buildTable(result.columns, rows, spec) };
    } catch (e) {
      return { error: (e as Error).message };
    }
  }, [
    result.columns,
    sourceKey,
    loadedId,
    rows,
    spec,
    full,
    loadedFull,
    offset,
    loadedOffset,
  ]);
  const data = prepared?.data;
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const nestingKey = contentKey([result.id, spec.nesting]);
  useEffect(() => setCollapsed(previous => previous.size ? new Set() : previous), [nestingKey]);
  const nested = useMemo(() => data?.rowGroups?.length ? nestedRows(data, collapsed) : undefined,
    [data, collapsed]);
  const visibleRows = nested?.rows ?? data?.rows;
  const toggleGroup = (key: string) => setCollapsed(previous => {
    const next = new Set(previous);
    if (!next.delete(key)) next.add(key);
    return next;
  });
  const total = full ? (visibleRows?.length ?? 0) : result.rowCount;
  const safeOffset = slide ? offset : Math.min(
    offset,
    Math.max(0, Math.floor((total - 1) / pageSize) * pageSize),
  );
  const pageRows = useMemo(() => {
    const limit = Math.min(slide?.limit ?? pageSize, pageSize);
    if (full) return visibleRows?.slice(safeOffset, safeOffset + limit) ?? [];
    return (slide?.limit !== undefined ? visibleRows?.slice(0, limit) : visibleRows) ?? [];
  }, [visibleRows, full, safeOffset, slide?.limit]);
  const columns = data?.columns ?? [];
  const branchIndexes = useMemo(
    () => branchColumns(columns, spec.nesting),
    [columns, spec.nesting],
  );
  const roles = useRoleColors();
  const displayed = useMemo(() => slide
    ? { ...spec, appearance: slide.style.appearance }
    : resolveTableColors(spec, roles), [spec, roles, slide]);
  const rowHeight = tableRowHeight(displayed, slide ? 30 : 28);
  const rowFont = useBoardFont("table", spec.appearance?.rowFontFamily);
  const headerFont = useBoardFont("table", spec.appearance?.headerFontFamily);
  const virtual = useVirtualizer({
    count: boardGrid ? 0 : pageRows.length,
    getScrollElement: () => scroll.current,
    estimateSize: () => rowHeight,
    overscan: 6,
  });
  const items = virtual.getVirtualItems();
  const rowsReady = !pageRows.length || items.length > 0;
  useSlideTableMeasure(expanded ? null : host, data && rowsReady ? total : undefined, displayed);
  const htmlCard = !boardGrid && Boolean(host?.closest("[data-canvas-table]"));
  const [fit, setFit] = useState<{ widths: number[]; preferred: number }>();
  const measureCard = htmlCard && !!columns.length && !error && rowsReady;
  // Board drags can recreate the projection. Measure text only for new page
  // content, settings or fonts, and reuse those measurements during a drag.
  useLayoutEffect(() => {
    const viewport = scroll.current;
    if (!measureCard || !viewport || !data) return;
    let fixed = 0;
    const automatic = data.columns.flatMap((column, i) => {
      if (column.options.width !== undefined) {
        fixed += column.options.width;
        return [];
      }
      return [
        {
          name: column.options.label || column.name,
          controlsWidth: separateSort || priorities.has(column.id) ? 24 : 0,
          extraWidthEm: nested && i === branchIndexes[0]
            ? (index: number) => branchWidthEm(nested.branches.get(pageRows[index]))
            : undefined,
          values: function* () {
            for (const row of pageRows)
              yield tableCellDisplay(row[i], column).text;
          },
          summary: Object.hasOwn(data.summaries, column.id)
            ? tableSummaryDisplay(data.summaries[column.id], column)
            : undefined,
        },
      ];
    });
    const slideCard = !!viewport.closest(".presentation-artifact");
    if (!automatic.length && !slideCard) {
      setFit(undefined);
      return;
    }

    const { min, max } = tableColumnWidths.snapshot;
    let preferred: number[] | undefined;
    let minimums: number[] | undefined;
    let wrapped: number[] | undefined;
    let preferredWidth = 0;
    let lastWidth = 0;
    const resize = () => {
      const width = viewport.clientWidth;
      if (!preferred || !width || width === lastWidth) return;
      lastWidth = width;
      if (slideCard && fixed) {
        let auto = 0;
        const targets = preferred;
        const basis = data.columns.map(column =>
          column.options.width ?? Math.max(min, Math.min(160, targets[auto++])),
        );
        const compressed = shrinkTableColumnWidths(width, basis, basis.map(() => min));
        if (compressed) {
          setFit({ widths: compressed, preferred: preferredWidth });
          return;
        }
      }
      const fitted = fitTableColumnWidths(
        Math.max(0, width - fixed),
        preferred,
        minimums ?? min,
        max,
        wrapped,
      );
      let index = 0;
      setFit({
        widths: data.columns.map(
          (column) => column.options.width ?? fitted[index++],
        ),
        preferred: preferredWidth,
      });
    };
    const measure = () => {
      const sizes = measureTableColumns(viewport, automatic, max);
      preferred = sizes?.preferred ?? (automatic.length ? undefined : []);
      wrapped = sizes?.wrapped;
      minimums = wrapped ? undefined : sizes?.summaries.map(width => Math.max(min, width));
      if (!preferred) {
        setFit(undefined);
        return;
      }
      const total = preferred.reduce(
        (sum, value) => sum + Math.min(max, Math.max(min, value)),
        0,
      );
      preferredWidth = fixed + Math.max(preferred.length * 160, total);
      lastWidth = 0;
      resize();
    };
    measure();
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(resize);
    observer?.observe(viewport);
    const fonts = viewport.ownerDocument.fonts;
    fonts?.addEventListener?.("loadingdone", measure);
    return () => {
      observer?.disconnect();
      fonts?.removeEventListener?.("loadingdone", measure);
    };
  }, [measureCard, rows, pageKey, safeOffset, collapsed, rowFont, headerFont, slide?.limit, separateSort]);
  const widths = columns.map(
    (column, i) =>
      (htmlCard ? fit?.widths[i] : undefined) ?? column.options.width ?? 160,
  );
  useEffect(() => {
    virtual.measure();
  }, [
    collapsed,
    spec.wrap,
    rowHeight,
    rowFont,
    spec.appearance?.rowFontSize,
    htmlCard && spec.wrap
      ? widths.join(",")
      : columns.map((c) => c.options.width).join(","),
  ]);
  const top = items[0]?.start ?? 0;
  const bottom = items.length
    ? virtual.getTotalSize() - items[items.length - 1].end
    : 0;
  const frozen = Math.min(spec.frozenColumns ?? 0, columns.length);
  const left = [0];
  for (let i = 1; i < frozen; i++) left.push(left[i - 1] + widths[i - 1]);
  const cellStyle = (
    column: TableViewColumn,
    index: number,
    section: "header" | "row" = "row",
  ): CSSProperties => ({
    width: widths[index],
    textAlign:
      (section === "header"
        ? spec.appearance?.headerAlign ?? column.options.align ?? (slide ? "left" : undefined)
        : column.options.align ?? spec.appearance?.rowAlign) ??
      (isNumericColumn(column) ? "right" : slide && /\bBool(?:ean)?\b/i.test(column.type) ? "center" : "left"),
    ...(index < frozen
      ? {
          position: "sticky",
          left: left[index],
          zIndex: 2,
        }
      : {}),
  });
  const sort = (column: TableViewColumn) => {
    const next = cycleSort(spec.sort, { column: column.id, direction: "asc" });
    if (onChange) {
      onChange({ ...authoredSpec, sort: next });
      return;
    }
    setLocalSort({
      scope: sortScope,
      sort: next,
    });
  };
  const rename = onChange && ((id: string, label: string) => {
    const columns = { ...authoredSpec.columns };
    columns[id] = { ...columns[id], label };
    try {
      onChange({ ...authoredSpec, columns });
      setRenameError("");
      return true;
    } catch (error) {
      setRenameError(visualTableErrorMessage(error));
      return false;
    }
  });
  const failure = error || prepared?.error;
  const pageRendered = items.length === pageRows.length;
  useLayoutEffect(() => {
    const viewport = scroll.current;
    const table = viewport?.querySelector("table");
    if (boardGrid || busy || failure || !rowsReady || !host || !viewport || !table) return;
    const empty = viewport.querySelector<HTMLElement>(".board-loading");
    const elements: HTMLElement[] = [viewport, table];
    if (table.tHead) elements.push(table.tHead);
    if (table.tFoot) elements.push(table.tFoot);
    if (empty) elements.push(empty);
    const sizing = observeBoardTableHeight(
      host,
      elements,
      (article) => measureHtmlTableContent(article)?.height,
      (_, fill) => stretchHtmlRows(table, viewport, fill && pageRendered),
    );
    return () => {
      sizing?.disconnect();
      stretchHtmlRows(table, viewport, false);
    };
  }, [host, pageRows, boardGrid, busy, failure, rowsReady, pageRendered]);
  async function copyMarkdown() {
    if (copying || !data) return;
    setCopying(true);
    setCopyStatus("");
    const snapshot = full ? undefined : acquireTableSnapshot(result.id);
    try {
      const exported = snapshot
        ? snapshot.promise.then(({ rows }) =>
            buildTable(result.columns, rows, spec),
          )
        : Promise.resolve(data);
      await writeClipboardText(
        exported.then((table) =>
          tableToMarkdown(
            table.columns.map((column) => column.options.label || column.name),
            table.rows.map((row) =>
              table.columns.map(
                (column, index) =>
                  formatTableCell(row[index], column, column.options).text,
              ),
            ),
          ),
        ),
      );
      if (!inTableCard) setCopyStatus("Скопировано в Markdown");
    } catch {
      setCopyStatus("Не удалось скопировать таблицу");
    } finally {
      snapshot?.release();
      setCopying(false);
    }
  }
  const inTableCard = useBoardTableMenu(
    !failure && data && columns.length
      ? [
          ...(boardGrid
            ? [
                {
                  label: "Развернуть таблицу",
                  onSelect: () => setExpanded(true),
                },
              ]
            : []),
          {
            label: "Скопировать таблицу в Markdown",
            disabled: copying || busy,
            onSelect: () => void copyMarkdown(),
          },
        ]
      : [],
  );
  const inlineControls = !inTableCard || expanded;
  const showRowCount = !boardGrid || inlineControls;
  const hasPages = total > pageSize || safeOffset > 0;
  const content = (
    <div
      className={
        boardGrid
          ? `board-sql-table ${inTableCard && !expanded ? "board-table-draggable-grid" : "nodrag"} nopan nowheel nokey`
          : `board-result table-view${spec.wrap ? " table-view-wrap" : ""}`
      }
      ref={setHost}
      {...tableAppearanceProps(displayed.appearance, {
        "--table-row-height": `${rowHeight}px`,
        ...(slide && {
          "--table-surface": slide.style.fill ?? "transparent",
          "--board-border": slide.style.grid,
          "--board-border-subtle": slide.style.grid,
          "--slide-alt-color": slide.style.alternateColor,
          backgroundColor: slide.style.fill,
          maxHeight: slide.maxHeight,
        }),
      } as CSSProperties)}
    >
      {failure ? (
        <ErrorBox
          className="board-error"
          error={failure}
          title={
            error
              ? "Не удалось загрузить таблицу."
              : spec.reshape
                ? "Не удалось изменить форму таблицы."
                : "Не удалось подготовить таблицу."
          }
          hint={
            error
              ? "Повторите загрузку сохранённого снимка."
              : spec.reshape && prepared?.error
                ? prepared.error.replace(/^Таблица: /, "")
                : "Проверьте настройки таблицы в свойствах блока."
          }
          actions={
            error ? (
              <button type="button" onClick={() => setRetry((n) => n + 1)}>
                Повторить загрузку
              </button>
            ) : undefined
          }
        />
      ) : !data ? (
        <div className="board-loading" role="status">
          {full ? "Загрузка полного снимка…" : "Загрузка страницы…"}
        </div>
      ) : !columns.length ? (
        <div className="board-loading">
          Все столбцы скрыты. Выберите столбцы в свойствах таблицы.
        </div>
      ) : (
        <>
          {boardGrid ? (
            <Suspense
              fallback={
                <div className="board-loading" role="status">
                  Загрузка таблицы…
                </div>
              }
            >
              <SnapshotTableGrid
                data={data}
                rows={pageRows}
                branches={nested?.branches}
                branchIndexes={branchIndexes}
                onToggle={toggleGroup}
                spec={spec}
                onSort={sort}
                onRename={rename}
                onResize={
                  onChange
                    ? (widths) => {
                        const columns = { ...authoredSpec.columns };
                        for (const [id, width] of widths)
                          columns[id] = { ...columns[id], width };
                        onChange({ ...authoredSpec, columns });
                      }
                    : undefined
                }
              />
            </Suspense>
          ) : (
            <div
              className="board-table-scroll nowheel"
              ref={scroll}
              aria-busy={busy}
            >
              <table
                data-table-preferred-width={htmlCard ? fit?.preferred : undefined}
                style={{
                  width: widths.reduce((sum, width) => sum + width, 0),
                  minWidth: 0,
                }}
              >
                <colgroup>
                  {columns.map((column, index) => (
                    <col key={column.id} style={{ width: widths[index] }} />
                  ))}
                </colgroup>
                <thead>
                  <tr
                    className={
                      inTableCard && onChange
                        ? "board-table-column-drag"
                        : undefined
                    }
                  >
                    {columns.map((column, index) => {
                      const order = priorities.get(column.id);
                      const label = column.options.label || column.name;
                      const indicator = (
                        <span className={order ? "table-sort-indicator is-sorted" : "table-sort-indicator"} aria-hidden="true">
                          {sortArrow(order)}
                          {order?.priority !== undefined && <b>{order.priority}</b>}
                        </span>
                      );
                      return <th
                        key={column.id}
                        data-column-id={column.id}
                        style={{
                          ...cellStyle(column, index, "header"),
                          color: displayed.appearance?.headerColor,
                          backgroundColor: displayed.appearance?.headerBackground,
                          zIndex: index < frozen ? 4 : 3,
                        }}
                        aria-sort={ariaSort(order)}
                      >
                        <button
                          type="button"
                          className="table-header-sort"
                          aria-label={rename ? `Переименовать столбец ${label}` : undefined}
                          aria-description={rename ? undefined : sortDescription(order)}
                          title={rename ? "Переименовать столбец" : `${label} · ${sortDescription(order)}`}
                          onClick={(event) => {
                            if (rename)
                              editTableColumnName(
                                event.currentTarget,
                                event.nativeEvent,
                                label,
                                (name) => rename(column.id, name),
                              );
                            else sort(column);
                          }}
                        >
                          <span title={htmlCard ? label : undefined}>
                            {label}
                          </span>
                          {!separateSort && order && indicator}
                        </button>
                        {separateSort && (
                          <button
                            type="button"
                            className="table-header-direction nodrag"
                            disabled={!rename}
                            aria-hidden={!rename || undefined}
                            title={`${label} · ${sortDescription(order)}`}
                            aria-label={`Сортировка: ${label}`}
                            aria-description={sortDescription(order)}
                            onClick={() => sort(column)}
                          >
                            {indicator}
                          </button>
                        )}
                        <small title={column.type}>{column.type}</small>
                      </th>;
                    })}
                  </tr>
                </thead>
                <tbody>
                  {top > 0 && (
                    <tr aria-hidden="true" className="table-view-spacer">
                      <td colSpan={columns.length} style={{ height: top }} />
                    </tr>
                  )}
                  {items.map((item) => (
                    <tr
                      key={item.key}
                      data-index={item.index}
                      ref={virtual.measureElement}
                      className="table-view-row"
                      data-alternate={(displayed.appearance?.striped && item.index % 2 === 1) || undefined}
                    >
                      {columns.map((column, index) => {
                        const row = pageRows[item.index];
                        const value = row[index];
                        const branch = index === branchIndexes[0] ? nested?.branches.get(row) : undefined;
                        const display = tableCellDisplay(value, column);
                        const color = display.color
                          ? tablePalette[display.color]
                          : undefined;
                        const mode = column.options.display;
                        const range = data.ranges[column.id];
                        return (
                          <td
                            key={column.id}
                            style={{
                              ...cellStyle(column, index),
                              color: slide ? undefined : displayed.appearance?.rowColor,
                              ...(mode === "color-text" && color
                                ? { color }
                                : {}),
                              backgroundColor: tableCellBackground(value, column.options, range, color),
                            }}
                            className={`${value === null ? "board-null " : ""}${index < frozen ? "table-cell-frozen" : ""}`}
                            title={cellText(value)}
                          >
                            {mode === "bar" && range && value !== null && (
                              <span
                                aria-hidden="true"
                                className="table-cell-bar"
                                style={{
                                  width: `${tableBarPercent(value, range)}%`,
                                  backgroundColor: color ?? tablePalette.blue,
                                }}
                              />
                            )}
                            <span className="table-cell-text"
                              style={branch ? { "--table-branch-depth": branch.depth } as CSSProperties : undefined}>
                              {branch && (branch.child ? (
                                <span className="table-branch-child" aria-hidden="true">└</span>
                              ) : (
                                <button type="button" className="table-branch-toggle nodrag nopan"
                                  aria-label={branchLabel(branch, row, columns, branchIndexes)}
                                  aria-expanded={branch.expanded}
                                  onClick={event => {
                                    event.stopPropagation();
                                    toggleGroup(branch.key);
                                  }}>
                                  {branch.expanded ? "▾" : "▸"}
                                </button>
                              ))}
                              {slide && typeof value === "boolean" && display.text === (value ? "☑" : "☐")
                                ? value
                                  ? <CheckSquare size="1.1em" weight="fill" role="img" aria-label="Да" />
                                  : <Square size="1.1em" role="img" aria-label="Нет" />
                                : display.text}
                            </span>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                  {bottom > 0 && (
                    <tr aria-hidden="true" className="table-view-spacer">
                      <td colSpan={columns.length} style={{ height: bottom }} />
                    </tr>
                  )}
                </tbody>
                {Object.keys(data.summaries).length > 0 && (
                  <tfoot>
                    <tr>
                      {columns.map((column, index) => (
                        <td key={column.id} style={cellStyle(column, index)}>
                          {Object.hasOwn(data.summaries, column.id) && (
                            <>
                              <small>
                                {summaryNames[column.options.summary ?? "none"]}
                              </small>
                              <span title={cellText(data.summaries[column.id])}>
                                {tableSummaryDisplay(
                                  data.summaries[column.id],
                                  column,
                                )}
                              </span>
                            </>
                          )}
                        </td>
                      ))}
                    </tr>
                  </tfoot>
                )}
              </table>
              {!pageRows.length && (
                <p className="board-loading">
                  {spec.filters?.length
                    ? "Нет строк, подходящих под фильтры."
                    : "В результате нет строк."}
                </p>
              )}
            </div>
          )}
          {renameError && <p role="alert">{renameError}</p>}
          {(showRowCount || hasPages || copyStatus) && (
            <div
              className={boardGrid ? "sql-table-footer" : "board-table-footer"}
            >
              {showRowCount && (
                <span
                  title={
                    full
                      ? `Исходный снимок: ${result.rowCount} строк; после фильтров: ${data.filteredRowCount}. Итоги по всему представлению.`
                      : "Сохранённый снимок запроса"
                  }
                >
                  {boardGrid ? (
                    `${spec.filters?.length ? "После фильтров" : "Строк"}: ${total.toLocaleString("ru-RU")}`
                  ) : (
                    <>
                      {total ? safeOffset + 1 : 0}–
                      {Math.min(safeOffset + pageRows.length, total)} из{" "}
                      {total.toLocaleString("ru-RU")}
                      {spec.pivot
                        ? " · сводная"
                        : spec.reshape
                          ? ` · ${spec.reshape.kind}`
                          : ""}
                      {spec.filters?.length
                        ? ` · от ${result.rowCount.toLocaleString("ru-RU")}`
                        : ""}
                      {busy ? " · загрузка" : ""}
                    </>
                  )}
                </span>
              )}
              <span className="table-copy-status" role="status">
                {copyStatus}
              </span>
              {inlineControls && (
                <button
                  type="button"
                  aria-label="Скопировать таблицу в Markdown"
                  title={
                    copying
                      ? "Копирование таблицы…"
                      : "Скопировать всю таблицу в Markdown"
                  }
                  disabled={copying || busy}
                  onClick={() => void copyMarkdown()}
                >
                  <MarkdownLogo size={16} aria-hidden="true" />
                </button>
              )}
              {hasPages && (
                <>
                  <button
                    disabled={safeOffset === 0 || busy}
                    aria-label="Предыдущая страница"
                    title="Предыдущая страница"
                    onClick={() => {
                      setOffset(Math.max(0, safeOffset - pageSize));
                      scroll.current?.scrollTo(0, 0);
                    }}
                  >
                    <CaretLeft size={16} aria-hidden="true" />
                  </button>
                  {boardGrid && (
                    <span>
                      {safeOffset + 1}–{Math.min(safeOffset + pageSize, total)}
                    </span>
                  )}
                  <button
                    disabled={safeOffset + pageSize >= total || busy}
                    aria-label="Следующая страница"
                    title="Следующая страница"
                    onClick={() => {
                      setOffset(safeOffset + pageSize);
                      scroll.current?.scrollTo(0, 0);
                    }}
                  >
                    <CaretRight size={16} aria-hidden="true" />
                  </button>
                </>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
  return boardGrid ? (
    <BoardTableSurface expanded={expanded} onClose={() => setExpanded(false)}>
      {content}
    </BoardTableSurface>
  ) : (
    content
  );
}
