import {
  useLayoutEffect,
  useState,
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
} from "react";
import { Plus } from "@phosphor-icons/react";
import { readGridId } from "./table-grid-id";

export type InsertPosition = { id: string; side: "before" | "after" };
type Divider = InsertPosition & {
  axis: "row" | "column";
  percent: number;
  unit: number;
};
type Props = {
  children: ReactNode;
  onInsertRow?: (position: InsertPosition) => void;
  onInsertColumn?: (position: InsertPosition, button: HTMLButtonElement) => void;
  columnMenuOpen: boolean;
};

// One button for the whole grid. Measure in screen pixels so the hot area
// stays close to the left edge or header at every canvas zoom.
export default function SqlTableGridFrame({
  children,
  onInsertRow,
  onInsertColumn,
  columnMenuOpen,
}: Props) {
  const [divider, setDivider] = useState<Divider>();
  useLayoutEffect(() => {
    // Keep the popover's anchor mounted until it closes, even outside the grid.
    if (!columnMenuOpen) setDivider(undefined);
  }, [columnMenuOpen]);
  const clear = () => {
    if (!columnMenuOpen && divider) setDivider(undefined);
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    if (columnMenuOpen || (!onInsertRow && !onInsertColumn)) return;
    const target = event.target;
    if (!(target instanceof Element) || target.closest(".sql-table-insert")) return;
    if (event.buttons || event.pointerType === "touch") return clear();
    const header = onInsertColumn && target.closest(".ag-header-cell[col-id]");
    const frame = event.currentTarget.getBoundingClientRect();
    if (!header && (!onInsertRow || event.clientX - frame.left > 32))
      return clear();
    const item = header ?? target.closest(".ag-row[row-id]:not(.ag-row-pinned)");
    if (!item || target.closest(".ag-cell-inline-editing, input, textarea"))
      return clear();
    const box = item.getBoundingClientRect();
    const [cursor, start, end] = header
      ? [event.clientX, box.left, box.right]
      : [event.clientY, box.top, box.bottom];
    const before = cursor < (start + end) / 2;
    const edge = before ? start : end;
    if (Math.abs(cursor - edge) > Math.min(6, (end - start) / 4))
      return clear();
    const percent = 100 * (header
      ? (edge - frame.left) / frame.width
      : (edge - frame.top) / frame.height);
    if (percent < 0 || percent > 100) return clear();
    const axis = header ? "column" : "row";
    if (divider?.axis === axis && Math.abs(divider.percent - percent) < 0.01)
      return;
    const id = readGridId(item, header ? "col-id" : "row-id");
    if (!id) return clear();
    setDivider({
      axis,
      id,
      side: before ? "before" : "after",
      percent,
      unit: event.currentTarget.offsetWidth / frame.width,
    });
  };
  const horizontal = divider?.axis === "row";
  return (
    <div
      className="sql-table-grid-frame"
      onPointerMoveCapture={move}
      onPointerLeave={clear}
      onPointerCancel={clear}
      onScrollCapture={clear}
      onKeyDownCapture={(event) => {
        if (event.key === "Escape") clear();
      }}
      onPointerDownCapture={(event) => {
        if (!(event.target as Element).closest(".sql-table-insert")) clear();
      }}
    >
      {children}
      {divider && (horizontal ? onInsertRow : onInsertColumn) && (
        <div
          className={`sql-table-insert sql-table-insert-${divider.axis}`}
          style={{
            "--insert-position": `${divider.percent}%`,
            "--insert-unit": `${divider.unit}px`,
          } as CSSProperties}
        >
          <button
            type="button"
            className="nodrag nopan"
            aria-label={horizontal ? "Вставить строку" : "Вставить столбец"}
            aria-haspopup={horizontal ? undefined : "menu"}
            aria-expanded={horizontal ? undefined : columnMenuOpen}
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              event.stopPropagation();
              if (horizontal) {
                clear();
                onInsertRow?.(divider);
              } else onInsertColumn?.(divider, event.currentTarget);
            }}
          >
            <Plus weight="bold" aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}
