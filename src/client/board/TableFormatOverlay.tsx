import { useEffectEvent, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from "react";
import { createPortal, flushSync } from "react-dom";
import type { TableFormatSelection, TableFormatStyle, TableFormatTarget } from "../../shared/visual-table-format";
import {
  formatCellAt, tableKeyCell, tableRowTarget, useTableCellRange,
  type TableCellGesture, type Cell,
} from "./table-cell-selection";
import { columnShortcuts, rowShortcuts } from "./table-selection-shortcuts";
import { selectionBounds } from "./table-range-bounds";
import TableFormatControls, { tableFormatShortcut, toggleTableMark, type TableFormatOption } from "./TableFormatControls";
import type { InsertPosition } from "./SqlTableGridFrame";
import { startTableGripDrag, type MovableTarget } from "./table-grip-drag";
import { placeFormatBar } from "./format-bar-position";
import "./format-bar.css";
import "./table-format-overlay.css";

const labels = {
  table: "Форматирование таблицы",
  range: "Форматирование диапазона",
  column: "Форматирование столбца",
  columns: "Форматирование столбцов",
  row: "Форматирование строки",
  rows: "Форматирование строк",
  cell: "Форматирование ячейки",
  header: "Форматирование строки заголовков",
  headerCell: "Форматирование заголовка столбца",
};

type Props = {
  grid: HTMLElement;
  gesture: RefObject<TableCellGesture>;
  headerRow: boolean;
  target?: TableFormatSelection;
  wholeTableSelected?: boolean;
  columnType?: ReactNode;
  conditionalFormatting?: ReactNode;
  option?: TableFormatOption;
  style: TableFormatStyle;
  resolvedAlign: TableFormatStyle["textAlign"];
  canReset: boolean;
  sorted: boolean;
  moveRows?: boolean;
  onMove?: (source: MovableTarget, drop: InsertPosition) => void;
  onSelect: (target: TableFormatTarget | undefined) => void;
  onChange: (patch: TableFormatStyle | null) => void;
};

export default function TableFormatOverlay({ grid, gesture, headerRow, target: selected, wholeTableSelected, columnType, conditionalFormatting, option, style, resolvedAlign, canReset, sorted, moveRows = true, onMove, onSelect, onChange }: Props) {
  const preview = useTableCellRange(grid, gesture);
  const target = preview ?? selected;
  const host = grid.closest<HTMLElement>(".board-table-surface-expanded, .board-canvas");
  const layer = useRef<HTMLDivElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const outline = useRef<HTMLDivElement>(null);
  const columnGrip = useRef<HTMLButtonElement>(null);
  const rowGrip = useRef<HTMLButtonElement>(null);
  const [hover, setHover] = useState<Cell>();
  const drag = useRef<(() => void) | undefined>(undefined);
  const moved = useRef(false);
  const moveTarget = useRef(onMove);
  moveTarget.current = onMove;

  const formatByKey = useEffectEvent((event: KeyboardEvent) => {
    const command = tableFormatShortcut(event);
    if (!command || !target || preview || gesture.current.dragging || drag.current) return;
    const source = event.target;
    if (!(source instanceof Element)) return;
    // Selecting a card can leave focus on the canvas. Within the grid, let
    // editors keep their own shortcuts even while a selection is visible.
    const onCard = source === event.currentTarget || source === host ||
      source === grid.closest(".react-flow__node") || source === grid.closest(".board-artifact");
    const onGrid = source === grid || (grid.contains(source) && tableKeyCell(event));
    const onControls = layer.current?.contains(source) && source.matches("button");
    if (!onCard && !onGrid && !onControls) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;
    if (command !== "reset") onChange(toggleTableMark(style, command));
    else if (canReset) onChange(null);
  });

  useLayoutEffect(() => {
    if (!host) return;
    const scope = host.classList.contains("board-table-surface-expanded")
      ? host : host.closest<HTMLElement>(".board-workspace") ?? host;
    scope.addEventListener("keydown", formatByKey, true);
    return () => scope.removeEventListener("keydown", formatByKey, true);
  }, [host]);

  const begin = (event: ReactPointerEvent<HTMLButtonElement>, source: MovableTarget) => {
    if (!onMove || event.button !== 0 || drag.current || !layer.current) return;
    moved.current = false;
    if (source.kind === "row" && (sorted || !moveRows)) return;
    const box = selectionBounds(grid, source);
    if (!box) return;
    drag.current = startTableGripDrag(event.nativeEvent, {
      grid,
      layer: layer.current,
      grip: event.currentTarget,
      source,
      size: source.kind === "column" ? box.width : box.height,
      onEnd(dragged, drop) {
        drag.current = undefined;
        moved.current = dragged;
        if (dragged) setHover(undefined);
        if (drop) moveTarget.current?.(source, drop);
      },
    });
  };

  useLayoutEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const hold = () => clearTimeout(timer);
    const clear = () => {
      if (drag.current) return;
      hold();
      setHover(undefined);
    };
    // The node's resize and connection targets can occupy the last few pixels
    // between a cell and its grip. Keep the grip reachable across that gap.
    const leave = () => {
      hold();
      timer = setTimeout(clear, 160);
    };
    const show = (element: Element) => {
      if (drag.current) return;
      const next = formatCellAt(element);
      if (!next) return leave();
      hold();
      setHover(previous => previous?.kind === next.kind && previous.columnId === next.columnId &&
        (previous.kind === "headerCell" || (next.kind === "cell" && previous.rowId === next.rowId))
        ? previous : next);
    };
    const move = (event: PointerEvent) => {
      if (event.buttons || event.pointerType === "touch") return clear();
      if (event.target instanceof Element) show(event.target);
    };
    const initial = grid.querySelector(".ag-cell:hover, .ag-header-cell:hover");
    if (initial) show(initial);
    const root = layer.current;
    root?.addEventListener("pointerenter", hold);
    root?.addEventListener("pointerleave", leave);
    grid.addEventListener("pointermove", move, true);
    grid.addEventListener("pointerleave", leave);
    grid.addEventListener("scroll", clear, true);
    return () => {
      drag.current?.();
      drag.current = undefined;
      hold();
      root?.removeEventListener("pointerenter", hold);
      root?.removeEventListener("pointerleave", leave);
      grid.removeEventListener("pointermove", move, true);
      grid.removeEventListener("pointerleave", leave);
      grid.removeEventListener("scroll", clear, true);
    };
  }, [grid]);

  useLayoutEffect(() => {
    const root = layer.current;
    const view = grid.ownerDocument.defaultView;
    if (!root || !view || (!target && !hover)) return;
    const card = grid.closest(".board-artifact") ?? grid;
    const node = grid.closest(".react-flow__node");
    const expandedHeading = host?.querySelector(".board-table-surface-heading");
    const place = () => {
      const bounds = root.getBoundingClientRect();
      const table = card.getBoundingClientRect();
      const area = grid.getBoundingClientRect();
      const visible = table.right > bounds.left && table.left < bounds.right &&
        table.bottom > bounds.top && table.top < bounds.bottom && area.width > 0;
      root.style.visibility = visible ? "" : "hidden";
      if (!visible) return;

      // The toolbar follows the full table, even when the edited cell scrolls
      // away. Pin each axis independently to the visible canvas.
      const bar = toolbar.current;
      if (bar) {
        const badge = node?.querySelector(".slide-table-trigger:not([data-below])")?.getBoundingClientRect();
        const back = expandedHeading?.querySelector("button")?.getBoundingClientRect();
        placeFormatBar(bar, bounds, table, { badge, back });
      }

      const mark = outline.current;
      if (mark && target) {
        const box = selectionBounds(grid, target);
        mark.hidden = !box;
        if (box) {
          mark.style.left = `${box.left - bounds.left}px`;
          mark.style.top = `${box.top - bounds.top}px`;
          mark.style.width = `${box.width}px`;
          mark.style.height = `${box.height}px`;
        }
      }

      if (hover && !drag.current && columnGrip.current && rowGrip.current) {
        const cell = selectionBounds(grid, hover);
        if (!cell) return setHover(undefined);
        const x = cell.left + cell.width / 2;
        const y = cell.top + cell.height / 2;
        columnGrip.current.style.left = `${x - bounds.left}px`;
        columnGrip.current.style.top = `${area.top - bounds.top}px`;
        rowGrip.current.style.left = `${Math.max(7, area.left - bounds.left)}px`;
        rowGrip.current.style.top = `${y - bounds.top}px`;
      }
    };
    place();
    let frame = 0;
    const schedule = () => {
      if (!frame) frame = view.requestAnimationFrame(() => { frame = 0; place(); });
    };
    const resize = new ResizeObserver(schedule);
    for (const element of [root, card, grid, toolbar.current]) {
      if (element) resize.observe(element);
    }
    const movement = new MutationObserver(schedule);
    const viewport = grid.closest(".react-flow__viewport");
    if (viewport) movement.observe(viewport, { attributeFilter: ["style"] });
    if (node) movement.observe(node, { childList: true, attributeFilter: ["style"] });
    movement.observe(grid, { childList: true, subtree: true, attributeFilter: ["style"] });
    grid.addEventListener("scroll", schedule, true);
    return () => {
      view.cancelAnimationFrame(frame);
      resize.disconnect();
      movement.disconnect();
      grid.removeEventListener("scroll", schedule, true);
    };
  }, [grid, host, target, hover]);

  if (!host) return null;
  const row = hover && tableRowTarget(hover);
  const rowLabel = row?.kind === "header"
    ? headerRow ? "Форматировать строку заголовков" : "Форматировать строку"
    : undefined;
  const toolbarLabel = target && (!headerRow && target.kind === "headerCell" ? labels.cell
    : !headerRow && target.kind === "header" ? labels.row : labels[target.kind]);
  const columnSelected = !!hover && (target?.kind === "columns" ? target.columnIds.includes(hover.columnId)
    : target?.kind === "column" && target.columnId === hover.columnId);
  const rowSelected = !!row && (target?.kind === "rows"
    ? (row.kind === "header" ? !!target.includeHeader : target.rowIds.includes(row.rowId))
    : target?.kind === "row" && row.kind === "row"
      ? target.rowId === row.rowId : target?.kind === "header" && row.kind === "header");
  // Grips live outside the card. Keep an existing group when the grip
  // belongs to it, otherwise select the new axis before opening the menu.
  const gripMenu = (event: ReactMouseEvent, axis: TableFormatTarget) => {
    if (!grid.closest("[data-board-card-menu]")) return;
    event.preventDefault();
    event.stopPropagation();
    if (!(axis.kind === "column" ? columnSelected : rowSelected)) flushSync(() => onSelect(axis));
    grid.dispatchEvent(new MouseEvent("contextmenu", {
      bubbles: true, cancelable: true, button: 2, clientX: event.clientX, clientY: event.clientY,
    }));
  };
  return createPortal(
    <div
      className="table-format-layer canvas-format-layer nodrag nopan nowheel nokey"
      ref={layer}
      onPointerDown={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onWheel={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented && event.currentTarget.contains(event.target as Node)) {
          event.preventDefault();
          onSelect(undefined);
        } else if (event.metaKey || event.ctrlKey) return;
        event.stopPropagation();
      }}
    >
      {target && (target.kind !== "table" || wholeTableSelected) && (
        <div ref={outline} className="table-format-outline" data-selection={target.kind} aria-hidden="true" />
      )}
      {hover && row && (
        <>
          <button
            ref={columnGrip}
            type="button"
            className="table-format-grip is-column"
            title={onMove ? "Нажмите для форматирования. Потяните, чтобы переместить столбец." : "Форматировать столбец"}
            aria-label="Форматировать столбец"
            data-shortcut="Mod+Shift+↑ / ↓"
            aria-keyshortcuts={columnShortcuts}
            data-movable={onMove ? "" : undefined}
            aria-pressed={columnSelected}
            onContextMenu={(event) => gripMenu(event, { kind: "column", columnId: hover.columnId })}
            onPointerDown={(event) => begin(event, { kind: "column", columnId: hover.columnId })}
            onClick={(event) => {
              if (!moved.current || !event.detail) onSelect({ kind: "column", columnId: hover.columnId });
            }}
          />
          <button
            ref={rowGrip}
            type="button"
            className="table-format-grip is-row"
            title={rowLabel ?? (!onMove || !moveRows ? "Форматировать строку" : sorted
              ? "Нажмите для форматирования. Чтобы переместить строку, снимите сортировку."
              : "Нажмите для форматирования. Потяните, чтобы переместить строку.")}
            data-movable={onMove && moveRows && row.kind === "row" && !sorted ? "" : undefined}
            aria-label={rowLabel ?? "Форматировать строку"}
            data-shortcut="Mod+Shift+← / →"
            aria-keyshortcuts={rowShortcuts}
            onContextMenu={(event) => gripMenu(event, row)}
            aria-pressed={rowSelected}
            onPointerDown={(event) => {
              if (row.kind === "row") begin(event, row);
            }}
            onClick={(event) => {
              if (!moved.current || !event.detail || row.kind === "header") onSelect(row);
            }}
          />
        </>
      )}
      {target && !preview && (
        <div className="table-format-bar canvas-format-bar" ref={toolbar} role="toolbar" aria-label={toolbarLabel}>
          {columnType}
          <TableFormatControls key={JSON.stringify(target)} option={option} style={style} resolvedAlign={resolvedAlign}
            conditionalFormatting={conditionalFormatting} canReset={canReset} onChange={onChange} />
        </div>
      )}
    </div>,
    host,
  );
}
