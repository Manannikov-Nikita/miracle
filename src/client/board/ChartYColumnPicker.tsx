import { useId, useLayoutEffect, useRef, useState } from "react";
import { Minus, Plus } from "@phosphor-icons/react";
import { CHART_METRIC_LIMIT } from "../../shared/chart-appearance";
import "./chart-y-column-picker.css";

type Props = {
  columns: readonly { id: string; name: string; aggregateLabel?: string; repeatable?: boolean }[];
  value: readonly string[];
  onAdd: (column: string) => void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  disabled?: boolean;
};

// Keep keyboard focus in the axis when an add or remove button disappears.
export function focusMetricAxis(button: HTMLButtonElement | null) {
  button
    ?.closest("details")
    ?.querySelector("summary")
    ?.focus({ preventScroll: true });
}

export function ChartYColumnPicker({
  columns,
  value,
  onAdd,
  open: controlledOpen,
  onOpenChange,
  disabled = false,
}: Props) {
  const panelId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const options = useRef<HTMLDivElement>(null);
  const [localOpen, setLocalOpen] = useState(false);
  const open = controlledOpen ?? localOpen;
  const setOpen = onOpenChange ?? setLocalOpen;
  const [query, setQuery] = useState("");
  const selected = new Set(value);
  const fresh = columns.filter(({ id }) => !selected.has(id));
  const available = [...fresh, ...columns.filter(c => c.repeatable && selected.has(c.id))];
  const canAdd = available.length > 0 && value.length < CHART_METRIC_LIMIT;
  const searchable = columns.length > 6;
  const term = searchable ? query.trim().toLocaleLowerCase() : "";
  const visible = term
    ? available.filter(({ name }) => name.toLocaleLowerCase().includes(term))
    : available;

  function close() {
    setOpen(false);
    setQuery("");
  }
  useLayoutEffect(() => {
    if (!open) return;
    if (!canAdd || disabled) {
      close();
      return;
    }
    (search.current ?? options.current?.querySelector("button"))?.focus();
  }, [open, value.length, canAdd, disabled]);

  function add(id: string) {
    if (disabled || !canAdd || !available.some(column => column.id === id)) return;
    setQuery("");
    if ((available.length === 1 && !available[0].repeatable) || value.length + 1 === CHART_METRIC_LIMIT) {
      focusMetricAxis(trigger.current);
      close();
    } else if (selected.has(id) || fresh.length === 1) {
      close();
      trigger.current?.focus({ preventScroll: true });
    }
    onAdd(id);
  }

  if (!columns.length) return <span>Нет числовых столбцов</span>;
  if (!canAdd) return null;
  const Icon = open ? Minus : Plus;
  return (
    <div
      className="chart-metric-picker"
      data-escape-scope={open || undefined}
      onMouseDown={(event) => {
        // WebKit can blur the search/first option before click, without
        // transferring focus to the pressed button. Keep it inside the list.
        if (
          open &&
          event.button === 0 &&
          (event.target as Element).closest("button")
        )
          event.preventDefault();
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) close();
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        const target = event.target as HTMLElement;
        if (open && event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          close();
          trigger.current?.focus();
        } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          event.stopPropagation();
          if (!open) setOpen(true);
          else if (event.key === "ArrowDown") {
            if (target === trigger.current && search.current)
              search.current.focus();
            else if (target === trigger.current || target === search.current)
              options.current?.querySelector("button")?.focus();
            else (target.nextElementSibling as HTMLElement | null)?.focus();
          } else if (target === search.current) trigger.current?.focus();
          else if (target !== trigger.current) {
            (
              (target.previousElementSibling as HTMLElement | null) ??
              search.current ??
              trigger.current
            )?.focus();
          }
        }
      }}
    >
      <button
        type="button"
        ref={trigger}
        className="chart-metric-add"
        aria-label="Добавить метрику"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        disabled={disabled}
        onClick={() => {
          if (!open) return setOpen(true);
          close();
          trigger.current?.focus({ preventScroll: true });
        }}
      >
        <Icon size={15} aria-hidden="true" />
        Добавить метрику
      </button>
      {open && (
        <div className="chart-metric-choices" id={panelId}>
          {searchable && (
            <input
              ref={search}
              type="search"
              aria-label="Найти метрику"
              placeholder="Найти метрику…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  if (visible.length) add(visible[0].id);
                }
              }}
            />
          )}
          <div className="chart-metric-options" ref={options}>
            {visible.map(({ id, name, aggregateLabel }) => (
              <button
                type="button"
                key={id}
                title={selected.has(id) ? "Добавить повторно · " + name : name}
                data-repeated={selected.has(id) || undefined}
                aria-label={`${selected.has(id) ? "Добавить повторно" : "Добавить"} · ${name}`}
                onClick={() => add(id)}
              >
                <span>{name}</span>
                {aggregateLabel && <small>{aggregateLabel}</small>}
                <Plus size={14} aria-hidden="true" />
              </button>
            ))}
            {!visible.length && <p role="status">Метрики не найдены</p>}
          </div>
        </div>
      )}
    </div>
  );
}
