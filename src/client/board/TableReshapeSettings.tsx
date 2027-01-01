import { useEffect, useState, type ReactNode } from "react";
import {
  ArrowDown,
  Columns,
  Hash,
  Rows,
  Sigma,
  Table,
} from "@phosphor-icons/react";
import { isDateColumn } from "../../shared/column-types";
import type { Column } from "../../shared/types";
import type {
  TableAggregate,
  TableReshape,
  TableSpec,
} from "../../shared/tableTypes";
import { Select } from "../components/Select";
import { isNumericColumn } from "./model";
import "./table-reshape.css";

type Option = { value: string; label: string; disabled?: boolean };
const aggregates: Option[] = [
  { value: "sum", label: "Сумма" },
  { value: "avg", label: "Среднее" },
  { value: "min", label: "Минимум" },
  { value: "max", label: "Максимум" },
  { value: "count", label: "Количество" },
];

function Field({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <label className="table-setting-field">
      <span>{label}</span>
      {children}
    </label>
  );
}

// Show the chosen fields without fetching another snapshot or implying the
// illustrative values are observations from this table.
function ReshapeExample({
  columns,
  reshape,
}: {
  columns: Column[];
  reshape: TableReshape;
}) {
  const names = new Map(columns.map((c) => [c.id, c.name]));
  const name = (id: string) => names.get(id) ?? id;
  const pivot = reshape.kind === "pivot";
  const selected = new Set(pivot ? [] : reshape.columns);
  const keys = pivot
    ? reshape.rows.map(name)
    : columns.filter((c) => !selected.has(c.id)).map((c) => c.name);
  const key = keys.length ? [keys.join(" · ")] : [];
  const row = keys.length ? ["X"] : [];
  const category = pivot ? name(reshape.column) : (reshape.keyName ?? "Ключ");
  const value = pivot ? name(reshape.value) : (reshape.valueName ?? "Значение");
  const fields = pivot
    ? ["A", "B"]
    : columns
        .filter((c) => selected.has(c.id))
        .slice(0, 2)
        .map((c) => c.name);
  const prefix = pivot && reshape.includeValueName ? value + " " : "";
  const numbers = fields.map((_, i) => String(10 * (i + 1)));
  const grid = (headings: string[], rows: string[][], wide = false) => (
    <div
      className="reshape-grid"
      style={{
        gridTemplateColumns: `repeat(${headings.length}, minmax(0,1fr))`,
      }}
    >
      {[headings, ...rows].flatMap((cells, i) =>
        cells.map((text, j) => (
          <span
            key={i + "-" + j}
            title={text}
            data-header={i === 0 || undefined}
            data-role={
              j < key.length
                ? "key"
                : (i > 0 && wide) || (!wide && j === cells.length - 1)
                  ? "value"
                  : "category"
            }
          >
            {text}
          </span>
        )),
      )}
    </div>
  );
  const wide = grid(
    [...key, ...fields.map((field) => prefix + field)],
    [[...row, ...numbers]],
    true,
  );
  const long = grid(
    [...key, category, value],
    fields.map((field, i) => [...row, field, numbers[i]]),
  );
  return (
    <div className="reshape-example">
      <span>Пример · {pivot ? "Строки в столбцы" : "Столбцы в строки"}</span>
      {pivot ? long : wide}
      <ArrowDown size={14} weight="bold" aria-hidden="true" />
      {pivot ? wide : long}
    </div>
  );
}

function assignPivot(
  reshape: Extract<TableReshape, { kind: "pivot" }>,
  role: "column" | "value",
  id: string,
) {
  const other = role === "column" ? "value" : "column";
  // Swap occupied roles in one update. No lost row keys or invalid intermediate state.
  return {
    ...reshape,
    [role]: id,
    [other]: reshape[other] === id ? reshape[role] : reshape[other],
    rows: reshape.rows.map((row) => (row === id ? reshape[role] : row)),
  };
}

function NameField({
  label,
  value,
  placeholder,
  disabled,
  change,
}: {
  label: string;
  value?: string;
  placeholder: string;
  disabled: boolean;
  change: (value: string | undefined) => void;
}) {
  const [draft, setDraft] = useState(value ?? "");
  useEffect(() => setDraft(value ?? ""), [value]);
  const commit = () => {
    const next = draft.trim() || undefined;
    if (!disabled && next !== value) change(next);
  };
  return (
    <Field label={label}>
      <input
        aria-label={label}
        value={draft}
        placeholder={placeholder}
        disabled={disabled}
        maxLength={200}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit();
          }
          if (event.key === "Escape") setDraft(value ?? "");
        }}
      />
    </Field>
  );
}

export default function TableReshapeSettings({
  columns,
  spec,
  set,
  disabled,
}: {
  columns: Column[];
  spec: TableSpec;
  set: (patch: Partial<TableSpec>) => void;
  disabled: boolean;
}) {
  const mode = spec.reshape?.kind ?? (spec.pivot ? "aggregate" : "none");
  const occurrences = new Map<string, number>();
  for (const { name } of columns)
    occurrences.set(name, (occurrences.get(name) ?? 0) + 1);
  const options = columns.map((column, index) => ({
    value: column.id,
    label:
      occurrences.get(column.name)! > 1
        ? `${column.name} · ${index + 1} (${column.type})`
        : column.name,
  }));
  const sourceIds = new Set(columns.map((column) => column.id));
  const change = (patch: Partial<TableSpec>) =>
    set({ ...patch, sort: undefined });
  const changeMode = (patch: Partial<TableSpec>) =>
    set({
      ...patch,
      sort: undefined,
      columns: spec.columns
        ? Object.fromEntries(
            Object.entries(spec.columns).filter(([id]) => sourceIds.has(id)),
          )
        : undefined,
      order: spec.order?.filter((id) => sourceIds.has(id)),
      formatting: spec.formatting?.filter(({ target }) =>
        !("rowId" in target) && (!("columnId" in target) || sourceIds.has(target.columnId))),
    });
  const chooseMode = (next: string) => {
    if (next === mode) return;
    if (next === "none")
      return changeMode({ pivot: undefined, reshape: undefined });
    const date = (c: Column) => isDateColumn(c, spec.columns?.[c.id]?.dataType);
    const measure = (c: Column) => isNumericColumn(c) && !date(c);
    if (next === "melt") {
      const numeric = columns.filter(measure);
      const values = numeric.length ? numeric : columns.slice(-1);
      if (!values.length) return;
      return changeMode({
        pivot: undefined,
        reshape: { kind: "melt", columns: values.map((c) => c.id) },
      });
    }
    const row =
      columns.length >= 3
        ? (columns.find(date) ?? columns.find((c) => !measure(c)) ?? columns[0])
        : undefined;
    const remaining = columns.filter((c) => c.id !== row?.id);
    const category = remaining.find((c) => !measure(c)) ?? remaining[0];
    const values = remaining.filter((c) => c.id !== category?.id);
    const value = values.find(measure) ?? values.at(-1);
    if (!category || !value) return;
    if (next === "aggregate" && row) {
      return changeMode({
        reshape: undefined,
        pivot: {
          row: row.id,
          column: category.id,
          value: value.id,
          aggregate: isNumericColumn(value) ? "sum" : "count",
        },
      });
    }
    if (next === "pivot")
      changeMode({
        pivot: undefined,
        reshape: {
          kind: "pivot",
          rows: columns
            .filter(
              (c) =>
                c === row || (c !== category && c !== value && !measure(c)),
            )
            .map((c) => c.id),
          column: category.id,
          value: value.id,
          includeValueName: true,
        },
      });
  };
  const pivot = spec.pivot;
  const reshape = spec.reshape;
  return (
    <div className="table-setting-section table-reshape">
      <Field label="Форма таблицы">
        <Select
          aria-label="Форма таблицы"
          value={mode}
          disabled={disabled}
          onValueChange={chooseMode}
          options={[
            { value: "none", label: "Обычная таблица", Icon: Table },
            {
              value: "pivot",
              label: "В широкую · pivot",
              Icon: Columns,
              disabled: columns.length < 2,
            },
            {
              value: "melt",
              label: "В длинную · melt",
              Icon: Rows,
              disabled: !columns.length,
            },
            {
              value: "aggregate",
              label: "Сводная с расчётом",
              Icon: Sigma,
              disabled: columns.length < 3,
            },
          ].map(({ Icon, ...option }) => ({
            ...option,
            content: (
              <span className="reshape-option">
                <Icon size={16} aria-hidden="true" />
                {option.label}
              </span>
            ),
          }))}
        />
      </Field>
      {reshape?.kind === "melt" && (
        <>
          <div
            className="table-reshape-columns"
            role="group"
            aria-label="Столбцы в строки"
          >
            <span>
              <Rows size={15} aria-hidden="true" /> В строки ·{" "}
              {reshape.columns.length}
            </span>
            {options.map((column) => (
              <label
                className="table-setting-check"
                key={column.value}
                title={column.label}
              >
                <input
                  type="checkbox"
                  aria-label={`В строки: ${column.label}`}
                  checked={reshape.columns.includes(column.value)}
                  disabled={
                    disabled ||
                    (reshape.columns.length === 1 &&
                      reshape.columns.includes(column.value))
                  }
                  onChange={(event) =>
                    change({
                      reshape: {
                        ...reshape,
                        columns: event.target.checked
                          ? [...reshape.columns, column.value]
                          : reshape.columns.filter((id) => id !== column.value),
                      },
                    })
                  }
                />
                <span>{column.label}</span>
              </label>
            ))}
          </div>
          <p className="table-setting-help">
            Каждая отметка добавляет строку с именем столбца и значением.
            Остальные поля повторяются в каждой строке.
          </p>
          <NameField
            label="Название столбца ключей"
            value={reshape.keyName}
            placeholder="Ключ"
            disabled={disabled}
            change={(keyName) => set({ reshape: { ...reshape, keyName } })}
          />
          <NameField
            label="Название столбца значений"
            value={reshape.valueName}
            placeholder="Значение"
            disabled={disabled}
            change={(valueName) => set({ reshape: { ...reshape, valueName } })}
          />
        </>
      )}
      {reshape?.kind === "pivot" && (
        <>
          <Field
            label={
              <>
                <Columns size={15} aria-hidden="true" /> Заголовки
              </>
            }
          >
            <Select
              aria-label="Заголовки столбцов"
              value={reshape.column}
              disabled={disabled}
              options={options}
              onValueChange={(id) =>
                change({ reshape: assignPivot(reshape, "column", id) })
              }
            />
          </Field>
          <Field
            label={
              <>
                <Hash size={15} aria-hidden="true" /> Значения
              </>
            }
          >
            <Select
              aria-label="Значения"
              value={reshape.value}
              disabled={disabled}
              options={options}
              onValueChange={(id) =>
                change({ reshape: assignPivot(reshape, "value", id) })
              }
            />
          </Field>
          <div
            className="table-reshape-columns"
            role="group"
            aria-label="Ключи строк"
          >
            <span>
              <Rows size={15} aria-hidden="true" /> Ключи строк ·{" "}
              {reshape.rows.length}
            </span>
            {options
              .filter(
                (column) =>
                  column.value !== reshape.column &&
                  column.value !== reshape.value,
              )
              .map((column) => (
                <label
                  className="table-setting-check"
                  key={column.value}
                  title={column.label}
                >
                  <input
                    type="checkbox"
                    aria-label={`Ключ строки: ${column.label}`}
                    checked={reshape.rows.includes(column.value)}
                    disabled={disabled}
                    onChange={(event) =>
                      change({
                        reshape: {
                          ...reshape,
                          rows: event.target.checked
                            ? [...reshape.rows, column.value]
                            : reshape.rows.filter((id) => id !== column.value),
                        },
                      })
                    }
                  />
                  <span>{column.label}</span>
                </label>
              ))}
          </div>
          <p className="table-setting-help">
            {reshape.rows.length
              ? "Одна строка на каждое сочетание ключей."
              : "Без ключей получится одна строка."}{" "}
            Если в ячейке несколько значений, добавьте ключ или выберите
            «Сводная с расчётом».
          </p>
          <label className="table-setting-check">
            <input
              type="checkbox"
              checked={!!reshape.includeValueName}
              disabled={disabled}
              onChange={(event) =>
                set({
                  reshape: {
                    ...reshape,
                    includeValueName: event.target.checked,
                  },
                })
              }
            />
            Имя показателя в заголовках
          </label>
        </>
      )}
      {reshape && <ReshapeExample columns={columns} reshape={reshape} />}
      {pivot && (
        <>
          <Field label="Строки сводной">
            <Select
              aria-label="Строки сводной"
              value={pivot.row}
              options={options}
              disabled={disabled}
              onValueChange={(row) => change({ pivot: { ...pivot, row } })}
            />
          </Field>
          <Field label="Столбцы сводной">
            <Select
              aria-label="Столбцы сводной"
              value={pivot.column}
              options={options}
              disabled={disabled}
              onValueChange={(column) =>
                change({ pivot: { ...pivot, column } })
              }
            />
          </Field>
          <Field label="Значение сводной">
            <Select
              aria-label="Значение сводной"
              value={pivot.value}
              options={options}
              disabled={disabled}
              onValueChange={(value) =>
                change({
                  pivot: {
                    ...pivot,
                    value,
                    aggregate: isNumericColumn(
                      columns.find((c) => c.id === value)!,
                    )
                      ? pivot.aggregate
                      : "count",
                  },
                })
              }
            />
          </Field>
          <Field label="Расчёт сводной">
            <Select
              aria-label="Расчёт сводной"
              value={pivot.aggregate}
              disabled={disabled}
              options={aggregates.map((a) => ({
                ...a,
                disabled:
                  a.value !== "count" &&
                  !columns.some(
                    (c) => c.id === pivot.value && isNumericColumn(c),
                  ),
              }))}
              onValueChange={(aggregate) =>
                set({
                  pivot: { ...pivot, aggregate: aggregate as TableAggregate },
                })
              }
            />
          </Field>
          {new Set([pivot.row, pivot.column, pivot.value]).size !== 3 && (
            <p className="table-setting-warning" role="status">
              Выберите три разных столбца: строки, столбцы и значение.
            </p>
          )}
          <p className="table-setting-help">
            Повторы объединяются выбранным расчётом. Пустые пересечения — NULL.
            Среднее: до 12 знаков после запятой.
          </p>
        </>
      )}
    </div>
  );
}
