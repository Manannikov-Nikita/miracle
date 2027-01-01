import { CaretDown } from "@phosphor-icons/react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { useId, useMemo, useRef, useState } from "react";
import {
  CHART_EXPRESSION_LIMIT,
  chartExpressionColumn,
  compileChartExpression,
} from "../../shared/chart-expression";
import { isNumericColumn } from "../../shared/column-types";
import type { ChartFormula, Column } from "../../shared/types";
import { Select } from "../components/Select";
import "./chart-formula-editor.css";

type Props = {
  columns: Column[];
  initial?: ChartFormula;
  expressionOnly?: boolean;
  onSave: (value: ChartFormula) => void;
  onCancel: () => void;
  disabled?: boolean;
};

const aggregates = ["sum", "avg", "min", "max", "count", "median"].map(value => ({ value, label: value }));

// A selected argument or an unfinished call such as "count(" already has
// an aggregate. Insert just the column and close the call if necessary.
function surroundingCall(area: HTMLTextAreaElement | null) {
  if (!area || !/^\s*(?:\)|$)/.test(area.value.slice(area.selectionEnd))) return;
  const before = area.value.slice(0, area.selectionStart);
  const method = /\b([a-z]+)\s*\(\s*$/i.exec(before)?.[1].toLowerCase();
  return aggregates.find(item => item.value === method)?.value;
}

// Build the potentially long list only when Radix mounts the menu.
function ColumnItems({ columns, aggregate, insert }: {
  columns: Column[];
  aggregate: string;
  insert: (column: Column) => void;
}) {
  const counts = new Map<string, number>();
  for (const column of columns) {
    const key = column.name.toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return columns.map(column => {
    const unavailable = aggregate !== "count" && !isNumericColumn(column);
    const label = !column.name ? column.id : counts.get(column.name.toLowerCase()) === 1
      ? column.name : `${column.name} · ${column.id}`;
    return (
      <Menu.Item key={column.id} className="menu-item" textValue={label}
        disabled={unavailable} title={unavailable ? "Для этого столбца выберите count" : label}
        onSelect={() => insert(column)}>
        <span>{label}</span>
      </Menu.Item>
    );
  });
}

export default function ChartFormulaEditor({ columns, initial, onSave, onCancel, disabled = false, expressionOnly = false }: Props) {
  const [name, setName] = useState(initial?.name ?? "");
  const [expression, setExpression] = useState(initial?.expression ?? "");
  const [aggregate, setAggregate] = useState("sum");
  const [call, setCall] = useState<string>();
  const [tooLong, setTooLong] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const cursor = useRef<number | null>(null);
  const errorId = useId();
  const validation = useMemo(() => {
    if (!expression.trim()) return;
    try {
      compileChartExpression(expression, columns);
    } catch (e) {
      return e instanceof Error ? e.message : "Проверьте формулу.";
    }
  }, [columns, expression]);
  const error = tooLong ? `В формуле допускается до ${CHART_EXPRESSION_LIMIT} символов.` : validation;
  const canSave = !disabled && !error && !!name.trim() && name.length <= 200 && !!expression.trim();
  function save() {
    if (canSave) onSave({ name: name.trim(), expression: expression.trim() });
  }

  function insert(column?: Column) {
    const area = input.current;
    if (!area || disabled) return;
    const before = expression.slice(0, area.selectionStart);
    const after = expression.slice(area.selectionEnd);
    const reference = column ? chartExpressionColumn(column, columns) : "*";
    const text = call ? reference + (after.trim() ? "" : ")")
      : `${column ? aggregate : "count"}(${reference})`;
    const next = before + text + after;
    setTooLong(next.length > CHART_EXPRESSION_LIMIT);
    if (next.length > CHART_EXPRESSION_LIMIT) return;
    cursor.current = before.length + text.length;
    setExpression(next);
  }

  return (
    <div className="chart-formula-editor" role="group" aria-label="Редактор формулы" data-escape-scope
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || !event.currentTarget.contains(event.target as Node)) return;
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onCancel();
        } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) save();
        } else if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
          event.preventDefault();
          input.current?.focus();
        }
      }}>
      {!expressionOnly && <input type="text" aria-label="Название метрики" placeholder="Название метрики" maxLength={200}
        autoFocus={!initial} autoComplete="off" disabled={disabled}
        value={name} onChange={event => setName(event.target.value)} />}
      <div className="chart-formula-insert">
        <Select aria-label="Агрегатная функция" options={aggregates}
          value={aggregate} onValueChange={setAggregate} disabled={disabled} />
        <Menu.Root modal={false} onOpenChange={open => { if (open) setCall(surroundingCall(input.current)); }}>
          <Menu.Trigger className="select-trigger" aria-label="Вставить столбец" disabled={disabled}>
            <span>Вставить столбец</span><CaretDown className="select-chevron" size={13} aria-hidden="true" />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Content className="menu-surface chart-formula-columns nodrag nopan nowheel nokey"
              align="end" sideOffset={5} collisionPadding={8} hideWhenDetached
              onKeyDown={event => event.stopPropagation()}
              onKeyUp={event => event.stopPropagation()}
              onCloseAutoFocus={event => {
                if (cursor.current === null) return;
                event.preventDefault();
                input.current?.focus();
                input.current?.setSelectionRange(cursor.current, cursor.current);
                cursor.current = null;
              }}>
              <ColumnItems columns={columns} aggregate={call ?? aggregate} insert={insert} />
              {(!call || call === "count") && (
                <Menu.Item className="menu-item" onSelect={() => insert()}>
                  <span>Все строки</span> <code>count(*)</code>
                </Menu.Item>
              )}
            </Menu.Content>
          </Menu.Portal>
        </Menu.Root>
      </div>
      <textarea ref={input} aria-label="Формула метрики" placeholder="sum(выручка) / sum(заказы)"
        disabled={disabled} rows={2} maxLength={CHART_EXPRESSION_LIMIT} spellCheck={false}
        autoFocus={!!initial} autoComplete="off" autoCapitalize="off"
        aria-invalid={!!error} aria-describedby={error ? errorId : undefined}
        value={expression} onChange={event => {
          setTooLong(false);
          setExpression(event.target.value);
        }} />
      {error && <span id={errorId} role="status">{error}</span>}
      <div className="chart-formula-actions">
        <button type="button" aria-label="Отменить ввод формулы" onClick={onCancel}>Отмена</button>
        <button type="button" aria-label="Применить формулу" onClick={save} disabled={!canSave}>Применить</button>
      </div>
    </div>
  );
}
