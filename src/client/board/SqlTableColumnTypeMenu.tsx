import { CaretDown, Check, Function as FunctionIcon } from "@phosphor-icons/react";
import { useLayoutEffect, useRef } from "react";
import type { VisualTableColumn } from "../../shared/visual-table";
import { columnTypes } from "./sql-column-types";

type Props = {
  column?: VisualTableColumn;
  needsNumber: boolean;
  onType: (type: VisualTableColumn["type"]) => void;
  onFormula: () => void;
  onClose: () => void;
};

export function ColumnTypeButton({
  column,
  open,
  onOpen,
}: {
  column: VisualTableColumn;
  open: boolean;
  onOpen: (anchor: HTMLButtonElement) => void;
}) {
  const { icon: Icon, label } = columnTypes[column.type];
  return (
    <button
      type="button"
      className="table-format-type"
      aria-label={`Тип столбца ${column.name}`}
      aria-description={label}
      title={`Тип столбца «${column.name}» · ${label}`}
      aria-haspopup="menu"
      aria-expanded={open}
      onClick={(event) => onOpen(event.currentTarget)}
      onKeyDown={(event) => {
        if (event.key !== "ArrowDown" || open) return;
        event.preventDefault();
        onOpen(event.currentTarget);
      }}
    >
      <Icon size={16} aria-hidden="true" />
      <CaretDown size={10} aria-hidden="true" />
    </button>
  );
}

/** Shared by the formatting toolbar and the new-column buttons. */
export default function SqlTableColumnTypeMenu({
  column,
  needsNumber,
  onType,
  onFormula,
  onClose,
}: Props) {
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    menu.current
      ?.querySelector<HTMLButtonElement>(
        column ? '[aria-checked="true"]' : "button",
      )
      ?.focus({ preventScroll: true });
  }, [column?.id]);
  return (
    <div
      role="menu"
      aria-label={column ? `Тип столбца ${column.name}` : "Тип нового столбца"}
      ref={menu}
      className="dropdown-menu sql-table-type-menu nodrag nopan nowheel nokey"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape" || event.key === "Tab") {
          if (event.key === "Escape") event.preventDefault();
          onClose();
          return;
        }
        const items = Array.from(
          event.currentTarget.querySelectorAll<HTMLButtonElement>(
            "button:enabled",
          ),
        );
        const index = items.indexOf(event.target as HTMLButtonElement);
        const next = {
          ArrowDown: (index + 1) % items.length,
          ArrowUp: (index + items.length - 1) % items.length,
          Home: 0,
          End: items.length - 1,
        }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        items[next].focus();
      }}
    >
      {(["text", "number", "boolean"] as const).map((type) => {
        const { icon: Icon, label } = columnTypes[type];
        const locked = needsNumber && type !== "number";
        return (
          <button
            type="button"
            key={type}
            role={column ? "menuitemradio" : "menuitem"}
            tabIndex={-1}
            aria-checked={column && column.type === type}
            disabled={locked}
            title={
              locked ? "Для сводной таблицы нужен числовой столбец" : undefined
            }
            onClick={() => onType(type)}
          >
            <Icon size={16} aria-hidden="true" />
            {label}
            {column?.type === type && <Check size={14} aria-hidden="true" />}
          </button>
        );
      })}
      <div role="separator" />
      <button type="button" role="menuitem" tabIndex={-1} onClick={onFormula}>
        <FunctionIcon size={16} aria-hidden="true" />
        Формула
      </button>
    </div>
  );
}
