import { useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { GridApi } from "ag-grid-community";
import type { Cell } from "../../shared/types";
import { isDateColumn } from "../../shared/column-types";
import type { TableColumnOptions, TableSpec, TableViewColumn } from "../../shared/tableTypes";
import { visualTableErrorMessage } from "../../shared/visual-table";
import {
  hasTableFormatting, patchTableFormatting, type createTableFormatLookup, type TableFormatSelection, type TableFormatStyle,
} from "../../shared/visual-table-format";
import { writeClipboardText } from "../clipboard-text";
import { NotifyContext } from "../notifications";
import { BoardActions } from "./board-actions";
import { useBoardTableMenu } from "./board-table-menu";
import { isNumericColumn } from "./model";
import { moveColumn } from "./table-column-move";
import { containsSequence, formatCellAt, tableKeyCell, type Cell as TableCell, type TableCellGesture } from "./table-cell-selection";
import { plainTableClipboardText, writeTableClipboard } from "./table-clipboard-text";
import { copyGridSelection } from "./table-selection-copy";
import { tableSelectionShortcut, type TableSelectionSpan } from "./table-selection-shortcuts";
import { tableValueAlignment } from "./tableModel";
import TableConditionalMenu from "./TableConditionalMenu";
import TableFormatOverlay from "./TableFormatOverlay";
import TableValueFormatMenu from "./TableValueFormatMenu";
import { useTableEnter, useTableFormatStyle } from "./useTableFormatting";

const whole = { kind: "table" } as const;

type Props = {
  host: HTMLElement;
  api: RefObject<GridApi<Cell[]> | undefined>;
  rows: Cell[][];
  rowIds: Map<Cell[], string>;
  columns: TableViewColumn[];
  spec: TableSpec;
  format: ReturnType<typeof createTableFormatLookup>;
  onChange: (spec: TableSpec) => void;
  scrollable?: boolean;
  onToggleScroll?: () => void;
};

/** The projected cells belong to the result, not to an editable source row.
 * Selection and appearance work on the output IDs, even for generated fields. */
export default function SnapshotTableControls({
  host, api, rows, rowIds, columns, spec, format, onChange, scrollable, onToggleScroll,
}: Props) {
  const notify = useContext(NotifyContext);
  const { clearTableSelection } = useContext(BoardActions);
  const [selected, setSelected] = useState<TableFormatSelection>();
  const span = useRef<TableSelectionSpan | undefined>(undefined);
  const select = useCallback((target?: TableFormatSelection, anchor?: TableCell) => {
    span.current = target && anchor ? { target, anchor } : undefined;
    setSelected(target);
  }, []);
  const gesture = useRef<TableCellGesture>({ api, dragging: false, suppressClick: false, select });
  const focusGrid = useCallback((target?: TableFormatSelection) => {
    api.current?.clearFocusedCell();
    select(target);
    host.focus({ preventScroll: true });
  }, [api, host, select]);
  const visible = useMemo(() => rows.map(row => ({ id: rowIds.get(row)!, row })), [rows, rowIds]);
  const column = selected && "columnId" in selected
    ? columns.find(c => c.id === selected.columnId) : undefined;
  const valid = selected &&
    (!("columnId" in selected) || column) &&
    (!("columnIds" in selected) || containsSequence(columns, selected.columnIds)) &&
    (!("rowId" in selected) || visible.some(r => r.id === selected.rowId)) &&
    (!("rowIds" in selected) || containsSequence(visible, selected.rowIds, selected.includeHeader));
  const active = valid ? selected : undefined;
  const target = active ?? (onToggleScroll ? whole : undefined);
  const tableSelected = target?.kind === "table" || !!(active && (
    active.kind === "columns" && active.columnIds.length === columns.length ||
    (active.kind === "range" || active.kind === "rows") && active.includeHeader &&
      active.rowIds.length === rows.length && (active.kind === "rows" || active.columnIds.length === columns.length)
  ));
  useTableEnter(host, gesture, tableSelected, active, !!onToggleScroll);
  const style = useTableFormatStyle(target, spec, format);
  const resolvedAlign = useMemo(() => {
    if (style.textAlign || !active || !column) return style.textAlign;
    if (active.kind === "headerCell") return spec.appearance?.headerAlign ?? column.options.align ?? "left";
    const index = columns.indexOf(column);
    const numeric = isNumericColumn(column);
    const align = column.options.align ?? spec.appearance?.rowAlign;
    let common: TableFormatStyle["textAlign"];
    for (const { id, row } of visible) {
      if (active.kind === "cell" && id !== active.rowId) continue;
      const next = format({ kind: "cell", columnId: column.id, rowId: id }).textAlign ??
        align ?? tableValueAlignment(row[index], numeric);
      if (common && common !== next) return;
      common = next;
    }
    return common;
  }, [active, column, columns, visible, format, spec.appearance, style.textAlign]);

  useLayoutEffect(() => {
    if (selected && !valid) select();
  }, [select, selected, valid]);
  useLayoutEffect(() => {
    if (!active) return;
    const table = host.closest<HTMLElement>(".board-sql-table");
    if (table) table.dataset.formatSelection = active.kind;
    if (clearTableSelection && onToggleScroll) clearTableSelection.current = focusGrid;
    return () => {
      if (table) delete table.dataset.formatSelection;
      if (clearTableSelection?.current === focusGrid) clearTableSelection.current = null;
    };
  }, [active, host, onToggleScroll, clearTableSelection, focusGrid]);

  const copy = useCallback(() => {
    if (!active) return;
    const indexes = new Map(columns.map((c, i) => [c.id, i]));
    const text = copyGridSelection(active, columns, visible,
      c => c.options.label || c.name,
      ({ row }, c) => {
        const value = row[indexes.get(c.id)!];
        return value !== null && typeof value === "object" ? JSON.stringify(value) : value;
      });
    if (text !== undefined) return { text, single: active.kind === "cell" || active.kind === "headerCell" };
  }, [active, columns, visible]);
  useBoardTableMenu([], hit => {
    if (!active || !host.contains(hit)) return;
    return { copySelection: () => {
      const content = copy();
      if (content) void writeClipboardText(plainTableClipboardText(content.text, content.single))
        .catch(() => notify("Не удалось скопировать выделение", "error"));
    } };
  });

  useLayoutEffect(() => {
    const listeners = new AbortController();
    const capture = { signal: listeners.signal, capture: true };
    host.addEventListener("focusin", event => {
      const element = event.target;
      if (gesture.current.dragging || !(element instanceof Element) ||
          !element.matches(".ag-cell[col-id], .ag-header-cell[col-id]")) return;
      select(formatCellAt(element));
    }, capture);
    host.addEventListener("click", event => {
      if (gesture.current.suppressClick && event.detail) {
        gesture.current.suppressClick = false;
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      const element = event.target;
      if (!(element instanceof Element) || event.button || event.altKey || event.shiftKey ||
          event.ctrlKey || event.metaKey || element.closest(".sql-table-column-action, .ag-header-cell-resize, .table-branch-toggle")) return;
      const cell = formatCellAt(element);
      if (cell) select(cell);
    }, capture);
    host.addEventListener("keydown", event => {
      if (!api.current || gesture.current.dragging || event.defaultPrevented) return;
      const next = tableSelectionShortcut(event, active, span.current, api.current, true);
      if (next) {
        event.preventDefault();
        event.stopPropagation();
        span.current = next;
        setSelected(next.target);
      } else if (active && event.key === "Escape" && (event.target === host || tableKeyCell(event))) {
        event.preventDefault();
        event.stopPropagation();
        focusGrid();
      }
    }, capture);
    host.addEventListener("copy", event => {
      if (!event.clipboardData || event.defaultPrevented ||
          (event.target instanceof Element && event.target.closest("input,textarea,[contenteditable=true]"))) return;
      const content = copy();
      if (!content) return;
      event.preventDefault();
      event.stopPropagation();
      writeTableClipboard(event.clipboardData, content.text, content.single);
    }, capture);
    return () => listeners.abort();
  }, [host, api, active, copy, focusGrid, select]);

  const controls = active?.kind === "column" && column ? {
    grid: host, numeric: isNumericColumn(column), options: column.options,
    set: (patch: Partial<TableColumnOptions>) => onChange({
      ...spec,
      columns: { ...spec.columns, [column.id]: { ...spec.columns?.[column.id], ...patch } },
    }),
  } : undefined;
  return (
    <TableFormatOverlay
      grid={host}
      gesture={gesture}
      headerRow
      target={target}
      wholeTableSelected={active?.kind === "table"}
      option={target?.kind === "table" && onToggleScroll
        ? { kind: "scrollable", active: !!scrollable, toggle: onToggleScroll } : undefined}
      columnType={controls && column && <TableValueFormatMenu {...controls} dateColumn={isDateColumn(column)} />}
      conditionalFormatting={controls && <TableConditionalMenu {...controls} />}
      canReset={!!target && hasTableFormatting(spec.formatting, target)}
      style={style}
      resolvedAlign={resolvedAlign}
      sorted={!!spec.sort}
      moveRows={false}
      onMove={(source, drop) => {
        if (source.kind !== "column") return;
        // Keep hidden fields and filtered-out pivot categories in their old slots.
        const order = new Set(spec.order);
        for (const column of columns) order.add(column.id);
        const fields = Array.from(order, id => ({ id }));
        const moved = moveColumn(fields, source.columnId, drop.id, drop.side);
        if (moved === fields) return;
        onChange({ ...spec, order: moved.map(({ id }) => id) });
        focusGrid(source);
      }}
      onSelect={focusGrid}
      onChange={patch => {
        if (!target) return;
        try {
          onChange(patchTableFormatting(spec, target, patch));
        } catch (error) {
          notify(visualTableErrorMessage(error), "error");
        }
      }}
    />
  );
}
