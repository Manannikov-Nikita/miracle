import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowCounterClockwise,
  CaretRight,
  Eye,
  EyeSlash,
  Function as FunctionIcon,
  Plus,
  SortAscending,
  SortDescending,
  X,
} from "@phosphor-icons/react";
import { columnTypes } from "./sql-column-types";
import { isVisualTableDecimalInput } from "./sql-table-model";
import {
  visualTableBoolean,
  type VisualTableSpec,
} from "../../shared/visual-table";
import type { Column, ResultSet } from "../../shared/types";
import type { BoardPadding } from "../../shared/board-padding";
import { packSort, sortKeys } from "../../shared/table-sort";
import type {
  TableColor,
  TableColumnOptions,
  TableFilter,
  TableFormat,
  TableSpec,
} from "../../shared/tableTypes";
import {
  defaultTableColorScale,
  tableColumnWidths,
} from "../../shared/tableTypes";
import { decimal, formatTableCell, pivotSortCaption, tableReshapeIds } from "./tableModel";
import ColorPicker from "../colors/ColorPicker";
import { Select } from "../components/Select";
import { isNumericColumn } from "./model";
import { TableMappingColor, TableMappingSource } from "./TableMappingControls";
import InspectorSection from "./InspectorSection";
import { SurfacePaddingField } from "./ShapeSettings";
import TableAppearanceSettings, {
  TableAlignment,
  TableSurfaceSettings,
  type SlideSurfaceControl,
} from "./TableAppearanceSettings";
import TableReshapeSettings from "./TableReshapeSettings";
import "./table-settings.css";

export type TableSettingsTarget = {
  section: "columns" | "data";
  columnId?: string;
  addFilter?: boolean;
};
type Option = { value: string; label: string; disabled?: boolean };
const formats: Option[] = [
  ["auto", "Авто"],
  ["number", "Число"],
  ["compact", "Компактно · 34.1k"],
  ["percent", "Процент · 0,12 → 12%"],
  ["percent100", "Процент · 12 → 12%"],
  ["currency", "Валюта"],
  ["date", "Дата"],
  ["datetime", "Дата и время · UTC"],
  ["duration", "Длительность · секунды"],
  ["text", "Текст"],
].map(([value, label]) => ({ value, label }));
const colors: Option[] = [
  ["green", "Зелёный"],
  ["yellow", "Жёлтый"],
  ["red", "Красный"],
  ["blue", "Синий"],
  ["purple", "Фиолетовый"],
].map(([value, label]) => ({ value, label }));
const aggregates: Option[] = [
  ["sum", "Сумма"],
  ["avg", "Среднее"],
  ["min", "Минимум"],
  ["max", "Максимум"],
  ["count", "Количество"],
].map(([value, label]) => ({ value, label }));
const operators: Option[] = [
  ["contains", "Содержит"],
  ["eq", "Равно"],
  ["neq", "Не равно"],
  ["gt", "Больше"],
  ["gte", "Больше или равно"],
  ["lt", "Меньше"],
  ["lte", "Меньше или равно"],
  ["isNull", "NULL"],
  ["notNull", "Не NULL"],
].map(([value, label]) => ({ value, label }));
const displays: Option[] = [
  { value: "auto", label: "Обычный текст" },
  { value: "color-text", label: "Цвет текста" },
  { value: "color-background", label: "Цвет фона" },
  { value: "color-scale", label: "Цветовая шкала" },
  { value: "bar", label: "Полоса значения" },
];
const plural = new Intl.PluralRules("ru");
function ruleCount(count: number) {
  const form = plural.select(count);
  return `${count} ${form === "one" ? "правило" : form === "few" ? "правила" : "правил"}`;
}
function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="table-setting-field" data-unlabeled={!label || undefined}>
      {label && <span>{label}</span>}
      {children}
    </label>
  );
}
function Choice({
  label,
  caption = label,
  value,
  options,
  disabled,
  change,
  placeholder,
}: {
  label: string;
  caption?: string;
  value: string;
  options: Option[];
  disabled: boolean;
  change: (value: string) => void;
  placeholder?: string;
}) {
  return (
    <Field label={caption}>
      <Select
        aria-label={label}
        value={value}
        placeholder={placeholder}
        options={options}
        disabled={disabled}
        onValueChange={change}
      />
    </Field>
  );
}
// Commit on blur/Enter so an empty or incomplete numerical draft never reaches persisted state.
function Draft({
  label,
  caption = label,
  unit,
  value,
  change,
  disabled,
  numeric,
  min,
  max,
  integer = false,
  allowEmpty = true,
  commitUnchanged = false,
  validate,
  placeholder,
  maxLength = 200,
}: {
  label: string;
  caption?: string;
  unit?: string;
  value: string;
  change: (value: string) => void;
  disabled: boolean;
  numeric?: boolean;
  min?: number;
  max?: number;
  integer?: boolean;
  allowEmpty?: boolean;
  commitUnchanged?: boolean;
  validate?: (value: string) => string | undefined;
  placeholder?: string;
  maxLength?: number;
}) {
  const [draft, setDraft] = useState(value);
  const [invalid, setInvalid] = useState(false);
  const validationError = validate?.(draft);
  useEffect(() => {
    setDraft(value);
    setInvalid(false);
  }, [value]);
  const commit = () => {
    if (disabled || (!commitUnchanged && draft === value) || validationError)
      return;
    const next = numeric ? draft.trim() : draft;
    const number = Number(next);
    if (
      numeric &&
      ((next === "" && !allowEmpty) ||
        (next !== "" &&
          (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(next) ||
            !Number.isFinite(number) ||
            (integer && !Number.isInteger(number)) ||
            (min !== undefined && number < min) ||
            (max !== undefined && number > max))))
    ) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    change(next);
  };
  const input = (
    <input
      aria-label={label}
      aria-invalid={invalid || !!validationError || undefined}
      disabled={disabled}
      value={draft}
      inputMode={integer ? "numeric" : numeric ? "decimal" : undefined}
      placeholder={placeholder}
      maxLength={numeric ? 100 : maxLength}
      onChange={(e) => {
        setDraft(e.target.value);
        setInvalid(false);
      }}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          e.currentTarget.blur();
        }
        if (e.key === "Escape") {
          setDraft(value);
          setInvalid(false);
        }
      }}
    />
  );
  return (
    <Field label={caption}>
      {unit ? (
        <span className="board-number-with-unit">
          {input}
          <span aria-hidden="true">{unit}</span>
        </span>
      ) : (
        input
      )}
      {validationError && (
        <span className="table-setting-error" role="alert">
          {validationError}
        </span>
      )}
      {invalid && (
        <span className="table-setting-error" role="alert">
          {integer ? "Целое число" : "Число"}
          {min !== undefined ? ` от ${min}` : ""}
          {max !== undefined ? ` до ${max}` : ""}
        </span>
      )}
    </Field>
  );
}
function columnOptions(columns: Column[]): Option[] {
  return columns.map((column, index) => ({
    value: column.id,
    label:
      columns.filter((c) => c.name === column.name).length > 1
        ? `${column.name} · ${index + 1} (${column.type})`
        : column.name,
  }));
}
function FormatSettings({
  column,
  options,
  disabled,
  change,
}: {
  column: Column;
  options: TableColumnOptions;
  disabled: boolean;
  change: (patch: Partial<TableColumnOptions>) => void;
}) {
  const format =
    options.format ?? (isNumericColumn(column) ? "compact" : "auto");
  const numeric = !["auto", "text", "date", "datetime"].includes(format);
  const sample =
    format === "percent"
      ? "0.1245"
      : format === "percent100"
        ? "12.45"
        : format === "duration"
          ? "3661"
          : "34123.45";
  const preview = numeric
    ? formatTableCell(sample, column, { ...options, mappings: undefined }).text
    : (formats.find((option) => option.value === format)?.label ?? "Авто");
  return (
    <InspectorSection
      name="Формат значения"
      value={preview}
      title={numeric ? `Пример для ${sample}` : preview}
    >
      <Choice
        label="Тип данных"
        value={options.dataType ?? "auto"}
        options={[
          { value: "auto", label: `Авто · ${column.type}` },
          { value: "date", label: "Дата" },
        ]}
        disabled={disabled}
        change={(dataType) =>
          change({ dataType: dataType as TableColumnOptions["dataType"] })
        }
      />
      <Choice
        label="Формат"
        value={format}
        options={formats}
        disabled={disabled}
        change={(format) => change({ format: format as TableFormat })}
      />
      {numeric && (
        <Draft
          label="Знаков после запятой"
          caption="Точность"
          value={options.decimals?.toString() ?? ""}
          placeholder="Авто"
          numeric
          integer
          min={0}
          max={12}
          disabled={disabled}
          change={(decimals) =>
            change({ decimals: decimals === "" ? undefined : Number(decimals) })
          }
        />
      )}
      {options.format === "currency" && (
        <Choice
          label="Валюта"
          value={options.currency ?? "RUB"}
          disabled={disabled}
          options={[
            { value: "RUB", label: "₽ · RUB" },
            { value: "USD", label: "$ · USD" },
            { value: "EUR", label: "€ · EUR" },
          ]}
          change={(currency) =>
            change({ currency: currency as TableColumnOptions["currency"] })
          }
        />
      )}
      <div className="table-settings-grid">
        <Draft
          label="Перед значением"
          maxLength={100}
          value={options.prefix ?? ""}
          disabled={disabled}
          change={(prefix) => change({ prefix })}
        />
        <Draft
          label="После значения"
          maxLength={100}
          value={options.suffix ?? ""}
          disabled={disabled}
          change={(suffix) => change({ suffix })}
        />
      </div>
    </InspectorSection>
  );
}

function ColorScaleSettings({
  scale,
  disabled,
  change,
}: {
  scale: NonNullable<TableColumnOptions["colorScale"]>;
  disabled: boolean;
  change: (scale: NonNullable<TableColumnOptions["colorScale"]>) => void;
}) {
  return (
    <>
      <div
        className="table-scale-preview"
        aria-hidden="true"
        style={{
          background: `linear-gradient(to right, ${scale.min}, transparent, ${scale.max})`,
        }}
      />
      {(["min", "max"] as const).map((end) => (
        <div className="table-appearance-color" key={end}>
          <span>{end === "min" ? "Минимум" : "Максимум"}</span>
          <span className="table-appearance-value">
            {scale[end].toUpperCase()}
          </span>
          <ColorPicker
            label={end === "min" ? "Цвет минимума" : "Цвет максимума"}
            value={scale[end]}
            disabled={disabled}
            onChange={(color) => change({ ...scale, [end]: color })}
          />
        </div>
      ))}
      <p className="table-setting-help">
        Чем ближе значение к минимуму или максимуму столбца после фильтрации,
        тем ярче фон. Середина диапазона остаётся без заливки.
      </p>
    </>
  );
}

function ConditionalSettings({
  options,
  set,
  disabled,
  numeric,
}: {
  options: TableColumnOptions;
  set: (patch: Partial<TableColumnOptions>) => void;
  disabled: boolean;
  numeric: boolean;
}) {
  const thresholds = options.thresholds ?? [];
  const display = displays.find(
    (item) => item.value === options.display && item.value !== "auto",
  );
  // Keep the legacy fallback last: explicit NULL mappings take precedence.
  const mappings: NonNullable<TableColumnOptions["mappings"]> = [
    ...(options.mappings ?? []),
    ...(options.nullText !== undefined
      ? [{ value: null, text: options.nullText }]
      : []),
  ];
  const setMappings = (next: NonNullable<TableColumnOptions["mappings"]>) => {
    if (next.length > 20) {
      // A legacy column may already have twenty rules plus its NULL fallback.
      // Keep that fallback editable without exceeding the persisted rule limit.
      set({ mappings: next.slice(0, -1), nullText: next.at(-1)!.text });
    } else {
      set({ mappings: next, nullText: undefined });
    }
  };
  return (
    <>
      <InspectorSection
        name="Условное оформление"
        value={
          thresholds.length && options.display !== "color-scale"
            ? ruleCount(thresholds.length)
            : (display?.label ?? "Нет")
        }
      >
        <Choice
          label="Оформление ячейки"
          caption="Оформление"
          disabled={disabled}
          value={options.display ?? "auto"}
          change={(display) =>
            set({ display: display as TableColumnOptions["display"] })
          }
          options={
            numeric
              ? displays
              : displays.filter((item) => item.value !== "color-scale")
          }
        />
        {options.display === "color-scale" ? (
          <ColorScaleSettings
            scale={options.colorScale ?? defaultTableColorScale}
            disabled={disabled}
            change={(colorScale) => set({ colorScale })}
          />
        ) : (
          <>
            <p className="table-setting-help">
              {!options.display || options.display === "auto"
                ? "Выберите цвет текста, фона или полосу, чтобы увидеть цвета порогов."
                : "Порог действует от указанного значения включительно."}
            </p>
            {thresholds.map((threshold, index) => (
              <div className="table-threshold" key={index}>
                <Draft
                  label={`Порог ${index + 1} · от`}
                  caption="От"
                  value={threshold.value}
                  allowEmpty={false}
                  numeric
                  disabled={disabled}
                  change={(value) =>
                    set({
                      thresholds: thresholds.map((t, i) =>
                        i === index ? { ...t, value } : t,
                      ),
                    })
                  }
                />
                <Choice
                  label={`Цвет порога ${index + 1}`}
                  caption=""
                  value={threshold.color}
                  options={colors}
                  disabled={disabled}
                  change={(color) =>
                    set({
                      thresholds: thresholds.map((t, i) =>
                        i === index ? { ...t, color: color as TableColor } : t,
                      ),
                    })
                  }
                />
                <button
                  type="button"
                  className="table-setting-remove"
                  disabled={disabled}
                  aria-label={`Удалить порог ${index + 1}`}
                  title={`Удалить порог ${index + 1}`}
                  onClick={() =>
                    set({
                      thresholds: thresholds.filter((_, i) => i !== index),
                    })
                  }
                >
                  <X size={16} aria-hidden="true" />
                </button>
              </div>
            ))}
            <button
              className="table-setting-add"
              type="button"
              disabled={disabled || thresholds.length >= 12}
              onClick={() =>
                set({
                  thresholds: [...thresholds, { value: "0", color: "green" }],
                })
              }
            >
              <Plus size={16} aria-hidden="true" /> Порог
            </button>
          </>
        )}
      </InspectorSection>
      <InspectorSection
        name="Подстановка значений"
        value={mappings.length ? ruleCount(mappings.length) : "Нет"}
      >
        {!mappings.length && (
          <p className="table-setting-help">
            Показывает другой текст для точного значения или NULL. Данные не
            меняются.
          </p>
        )}
        {mappings.map((mapping, index) => (
          <div
            className="table-setting-rule"
            key={index}
            role="group"
            aria-label={`Подстановка ${index + 1}`}
          >
            <div className="table-setting-rule-heading">
              <span>Подстановка {index + 1}</span>
              <TableMappingColor
                value={mapping.color}
                disabled={
                  disabled ||
                  (mappings.length > 20 && index === mappings.length - 1)
                }
                onChange={(color) =>
                  setMappings(
                    mappings.map((m, i) => (i === index ? { ...m, color } : m)),
                  )
                }
              />
              <button
                type="button"
                className="table-setting-remove"
                disabled={disabled}
                aria-label={`Удалить подстановку ${index + 1}`}
                title={`Удалить подстановку ${index + 1}`}
                onClick={() =>
                  setMappings(mappings.filter((_, i) => i !== index))
                }
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
            <TableMappingSource
              value={mapping.value}
              disabled={
                disabled ||
                (mappings.length > 20 && index === mappings.length - 1)
              }
              onChange={(value) =>
                setMappings(
                  mappings.map((m, i) => (i === index ? { ...m, value } : m)),
                )
              }
            />
            <Draft
              label="Отображать вместо значения"
              caption="Показывать"
              value={mapping.text}
              disabled={disabled}
              change={(text) =>
                setMappings(
                  mappings.map((m, i) => (i === index ? { ...m, text } : m)),
                )
              }
            />
            {mappings.length > 20 && index === mappings.length - 1 && (
              <p className="table-setting-help">
                Чтобы изменить исходное значение или цвет, удалите одну
                подстановку.
              </p>
            )}
          </div>
        ))}
        <button
          className="table-setting-add"
          type="button"
          disabled={disabled || mappings.length >= 20}
          onClick={() => setMappings([...mappings, { value: null, text: "" }])}
        >
          <Plus size={16} aria-hidden="true" /> Подстановка
        </button>
      </InspectorSection>
    </>
  );
}
function settingsColumns(input: Column[], spec: TableSpec) {
  const byId = new Map(input.map((column) => [column.id, column]));
  const order = [...new Set([...(spec.order ?? []), ...byId.keys()])];
  const columns = order.flatMap((id) => {
    const column = byId.get(id);
    return column
      ? [{ ...column, name: spec.columns?.[id]?.label || column.name }]
      : [];
  });
  return { byId, order, columns };
}
function ColumnSettings({
  result,
  spec,
  set,
  disabled,
  grid,
  selected,
  select,
  editExpression,
}: {
  selected?: string;
  select: (id: string) => void;
  editExpression?: (id: string) => void;
  result: Pick<ResultSet, "columns">;
  spec: TableSpec;
  set: (patch: Partial<TableSpec>) => void;
  disabled: boolean;
  grid?: VisualTableSpec;
}) {
  const { byId, order, columns } = settingsColumns(result.columns, spec);
  const column = (selected && byId.get(selected)) || byId.get(columns[0]?.id);
  if (!column)
    return <p className="table-setting-help">В таблице нет столбцов.</p>;
  const id = column.id;
  const options = spec.columns?.[id] ?? {};
  const change = (patch: Partial<TableColumnOptions>) =>
    set({ columns: { ...spec.columns, [id]: { ...options, ...patch } } });
  const position = columns.findIndex((item) => item.id === id);
  const visibility = options.hidden ? "Показать столбец" : "Скрыть столбец";
  const VisibilityIcon = options.hidden ? EyeSlash : Eye;
  const editableColumn = grid?.columns.find(
    (item) => item.id === id && !item.sourceColumnId,
  );
  const widths = grid ? tableColumnWidths.visual : tableColumnWidths.snapshot;
  const move = (delta: number) => {
    // Leave generated pivot/melt columns in their existing slots.
    const neighbor = columns[position + delta].id;
    select(id);
    set({
      order: order.map((key) =>
        key === id ? neighbor : key === neighbor ? id : key,
      ),
    });
  };
  return (
    <>
      <div className="table-setting-order">
        <Select
          aria-label="Столбец"
          value={id}
          options={columnOptions(columns).map((item) => ({
            ...item,
            icon: spec.columns?.[item.value]?.hidden ? (
              <EyeSlash size={14} aria-label="Скрыт" />
            ) : undefined,
            content: <span title={item.label}>{item.label}</span>,
          }))}
          onValueChange={select}
        />
        <button
          type="button"
          disabled={disabled}
          aria-label={visibility}
          title={visibility}
          data-hidden={options.hidden || undefined}
          onClick={() => change({ hidden: !options.hidden })}
        >
          <VisibilityIcon size={17} aria-hidden="true" />
        </button>
        <button
          type="button"
          disabled={disabled || position <= 0}
          aria-label="Переместить столбец влево"
          title="Переместить столбец влево"
          onClick={() => move(-1)}
        >
          <ArrowLeft size={16} aria-hidden="true" />
        </button>
        <button
          type="button"
          disabled={disabled || position >= columns.length - 1}
          aria-label="Переместить столбец вправо"
          title="Переместить столбец вправо"
          onClick={() => move(1)}
        >
          <ArrowRight size={16} aria-hidden="true" />
        </button>
      </div>
      <div key={id} className="table-settings-stack">
        <Draft
          label="Название столбца"
          caption="Название"
          value={options.label ?? (editableColumn ? column.name : "")}
          placeholder={column.name}
          disabled={disabled}
          validate={
            grid
              ? (value) => {
                  const name = (
                    value.trim() || column.name
                  ).toLocaleLowerCase();
                  return grid.columns.some(
                    (item) =>
                      item.id !== id && item.name.toLocaleLowerCase() === name,
                  )
                    ? "Столбец с таким названием уже есть."
                    : undefined;
                }
              : undefined
          }
          change={(label) => change({ label: label.trim() || undefined })}
        />
        {editExpression && editableColumn && (
          <button
            type="button"
            className="table-expression-trigger"
            aria-label="Тип и SQL-выражение"
            aria-description={columnTypes[editableColumn.type].label}
            disabled={disabled}
            onClick={() => editExpression(id)}
          >
            <FunctionIcon size={17} aria-hidden="true" />
            <span>Тип и SQL-выражение</span>
            <span>{columnTypes[editableColumn.type].label}</span>
            <CaretRight size={14} aria-hidden="true" />
            {editableColumn.formula?.trim() && (
              <code title={editableColumn.formula}>
                {editableColumn.formula}
              </code>
            )}
          </button>
        )}
        <div className="table-column-layout">
          <Draft
            label="Ширина · px"
            caption="Ширина"
            unit="px"
            value={options.width?.toString() ?? ""}
            placeholder="Авто"
            numeric
            integer
            min={widths.min}
            max={widths.max}
            disabled={disabled}
            change={(width) =>
              change({ width: width ? Number(width) : undefined })
            }
          />
          <TableAlignment
            label="Выравнивание столбца"
            value={options.align}
            disabled={disabled}
            onChange={(align) => change({ align })}
          />
        </div>
        <Choice
          label="Итог столбца"
          value={options.summary ?? "none"}
          options={[
            { value: "none", label: "Нет" },
            ...aggregates.map((a) => ({
              ...a,
              disabled:
                !isNumericColumn(column) &&
                a.value !== "count" &&
                !(grid && ["min", "max"].includes(a.value)),
            })),
          ]}
          disabled={disabled}
          change={(summary) =>
            change({ summary: summary as TableColumnOptions["summary"] })
          }
        />
        <div className="board-inspector-sections">
          <FormatSettings
            column={column}
            options={options}
            disabled={disabled}
            change={change}
          />
          <ConditionalSettings
            options={options}
            set={change}
            disabled={disabled}
            numeric={isNumericColumn(column)}
          />
        </div>
        <button
          type="button"
          className="table-setting-reset"
          disabled={disabled || !spec.columns?.[id]}
          onClick={() => {
            const columns = { ...spec.columns };
            delete columns[id];
            set({ columns });
          }}
        >
          <ArrowCounterClockwise size={15} aria-hidden="true" />
          Сбросить настройки столбца
        </button>
      </div>
    </>
  );
}
// The schema allows 2,000 grouping keys and one final detail dimension.
const maxNestingKeys = 2000;
function levelColumns(levels: string[]) {
  return { groupBy: levels.slice(0, -1), column: levels[levels.length - 1] };
}

function HierarchySettings({
  levels,
  defaults,
  options,
  available,
  disabled,
  change,
}: {
  levels: string[];
  defaults: string[];
  options: Option[];
  available: Option[];
  disabled: boolean;
  change: (levels: string[]) => void;
}) {
  const labels = new Map(options.map(({ value, label }) => [value, label]));
  const isDefault =
    levels.length === defaults.length &&
    levels.every((id, i) => id === defaults[i]);
  const move = (index: number, target: number) => {
    const next = [...levels];
    [next[index], next[target]] = [next[target], next[index]];
    change(next);
  };
  return (
    <div className="table-setting-rule">
      <div className="table-setting-rule-heading">
        <span>Уровни</span>
        <button
          type="button"
          className="table-setting-add"
          title="Вернуть видимые измерения в порядке столбцов"
          disabled={disabled || isDefault || !defaults.length}
          onClick={() => change(defaults)}
        >
          <ArrowCounterClockwise size={15} aria-hidden="true" />
          Слева направо
        </button>
      </div>
      <ol className="table-nesting-levels" aria-label="Уровни вложенности">
        {levels.map((id, index) => {
          const label = labels.get(id) ?? id;
          return (
            <li key={id}>
              <span title={label}>
                {index + 1}. {label}
              </span>
              <button
                type="button"
                title="Выше"
                aria-label={`Переместить ${label} выше`}
                disabled={disabled || index === 0}
                onClick={() => move(index, index - 1)}
              >
                <ArrowUp size={15} aria-hidden="true" />
              </button>
              <button
                type="button"
                title="Ниже"
                aria-label={`Переместить ${label} ниже`}
                disabled={disabled || index === levels.length - 1}
                onClick={() => move(index, index + 1)}
              >
                <ArrowDown size={15} aria-hidden="true" />
              </button>
              <button
                type="button"
                title="Убрать уровень"
                aria-label={`Убрать уровень ${label}`}
                disabled={disabled || levels.length === 1}
                onClick={() => change(levels.filter((level) => level !== id))}
              >
                <X size={15} aria-hidden="true" />
              </button>
            </li>
          );
        })}
      </ol>
      {!!available.length && levels.length <= maxNestingKeys && (
        <Select
          aria-label="Добавить уровень"
          placeholder="Добавить уровень"
          options={available}
          disabled={disabled}
          value=""
          onValueChange={(id) => change([...levels, id])}
        />
      )}
      <p className="table-setting-help">
        Расположите уровни от общего к частному. Значение корня отмечает итоги
        на всех уровнях. Кнопка × выбирает NULL.
      </p>
    </div>
  );
}

function NestingSettings({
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
  const { nesting } = spec;
  const transformed = !!(spec.pivot || spec.reshape);
  const ordered = settingsColumns(columns, spec).columns;
  const visible = ordered.filter((c) => !spec.columns?.[c.id]?.hidden);
  const dimensions = visible.filter(
    (c) => !isNumericColumn(c) || spec.columns?.[c.id]?.dataType === "date",
  );
  const defaults = (dimensions.length ? dimensions : visible.slice(0, 1))
    .slice(0, maxNestingKeys + 1)
    .map((c) => c.id);
  const options = columnOptions(ordered);
  const levels = nesting ? [...nesting.groupBy, nesting.column] : [];
  const selected = new Set(levels);
  const available = options.filter((c) => !selected.has(c.value));
  return (
    <div className="table-setting-section">
      <label className="table-setting-check">
        <input
          type="checkbox"
          checked={!!nesting}
          disabled={disabled || (!nesting && (!defaults.length || transformed))}
          onChange={(event) =>
            set({
              nesting: event.target.checked
                ? { ...levelColumns(defaults), root: "total", multilevel: true }
                : undefined,
            })
          }
        />
        Вложенные строки
      </label>
      {transformed ? (
        <p className="table-setting-help">
          Вложенность доступна в исходной форме таблицы.
        </p>
      ) : (
        nesting && (
          <>
            <div
              className="table-segments"
              role="group"
              aria-label="Тип вложенности"
            >
              {[false, true].map((multilevel) => (
                <button
                  type="button"
                  key={String(multilevel)}
                  aria-pressed={!!nesting.multilevel === multilevel}
                  disabled={disabled}
                  onClick={() => {
                    if (!!nesting.multilevel !== multilevel)
                      set({ nesting: { ...nesting, multilevel } });
                  }}
                >
                  {multilevel ? "Иерархия" : "Один уровень"}
                </button>
              ))}
            </div>
            <TableMappingSource
              label="Корень"
              inputLabel="Значение корневой строки"
              value={nesting.root}
              disabled={disabled}
              onChange={(root) => set({ nesting: { ...nesting, root } })}
            />
            {nesting.multilevel ? (
              <HierarchySettings
                levels={levels}
                defaults={defaults}
                options={options}
                available={available}
                disabled={disabled}
                change={(next) =>
                  set({ nesting: { ...nesting, ...levelColumns(next) } })
                }
              />
            ) : (
              <>
                <Choice
                  label="Столбец корневой строки"
                  caption="Искать корень в"
                  options={options}
                  disabled={disabled}
                  value={nesting.column}
                  change={(column) =>
                    set({
                      nesting: {
                        ...nesting,
                        column,
                        groupBy: nesting.groupBy.filter((id) => id !== column),
                      },
                    })
                  }
                />
                {nesting.groupBy.map((id, index) => (
                  <Choice
                    key={id}
                    label={`Ключ группы ${index + 1}`}
                    caption={index ? "И ещё по" : "Группировать по"}
                    options={[
                      { value: "", label: "Убрать ключ" },
                      ...options.filter(
                        (o) => o.value === id || !selected.has(o.value),
                      ),
                    ]}
                    disabled={disabled}
                    value={id}
                    change={(value) =>
                      set({
                        nesting: {
                          ...nesting,
                          groupBy: nesting.groupBy
                            .map((k) => (k === id ? value : k))
                            .filter(Boolean),
                        },
                      })
                    }
                  />
                ))}
                {!!available.length &&
                  nesting.groupBy.length < maxNestingKeys && (
                    <Choice
                      label="Добавить ключ группы"
                      caption={
                        nesting.groupBy.length ? "И ещё по" : "Группировать по"
                      }
                      options={[
                        {
                          value: "",
                          label: nesting.groupBy.length
                            ? "Добавить ключ"
                            : "Одна группа",
                        },
                        ...available,
                      ]}
                      disabled={disabled}
                      value=""
                      change={(id) => {
                        if (id)
                          set({
                            nesting: {
                              ...nesting,
                              groupBy: [...nesting.groupBy, id],
                            },
                          });
                      }}
                    />
                  )}
                <p className="table-setting-help">
                  В каждой группе нужна одна корневая строка. Остальные строки
                  можно свернуть под ней. Кнопка × выбирает NULL.
                </p>
              </>
            )}
          </>
        )
      )}
    </div>
  );
}
function SortSettings({
  sort,
  columns,
  transformed,
  disabled,
  change,
}: {
  sort: TableSpec["sort"];
  columns: Option[];
  transformed: boolean;
  disabled: boolean;
  change: (sort: TableSpec["sort"]) => void;
}) {
  const keys = sortKeys(sort);
  const multiple = keys.length > 1;
  const selected = new Set(keys.map((key) => key.column));
  function update(
    index: number,
    column: string,
    direction: "asc" | "desc" = "asc",
  ) {
    const next = [...keys];
    if (column) next[index] = { column, direction };
    else next.splice(index, 1);
    change(packSort(next));
  }
  return (
    <div className="table-settings-stack">
      {multiple && (
        <div className="table-setting-rule-heading">
          <span>Сортировка</span>
          <button
            type="button"
            className="table-setting-reset"
            aria-label="Сбросить сортировку"
            disabled={disabled}
            onClick={() => change(undefined)}
          >
            <ArrowCounterClockwise size={15} aria-hidden="true" />
            Сбросить
          </button>
        </div>
      )}
      {(keys.length ? keys : [undefined]).map((key, index) => {
        const priority = multiple ? ` · Приоритет ${index + 1}` : "";
        return (
          <div
            className="table-sort"
            key={index}
            data-priority={multiple || undefined}
          >
            <Choice
              label={`Сортировать по${priority}`}
              caption={multiple ? String(index + 1) : "Сортировка"}
              value={key?.column ?? ""}
              disabled={disabled}
              placeholder={transformed ? "По заголовку таблицы" : undefined}
              options={[
                {
                  value: "",
                  label: multiple ? "Снять сортировку" : transformed ? "Нет" : "Без сортировки",
                },
                ...columns.filter(
                  ({ value }) => value === key?.column || !selected.has(value),
                ),
              ]}
              change={(column) => {
                if (column !== (key?.column ?? ""))
                  update(index, column, key?.direction);
              }}
            />
            {key && (
              <div
                className="table-segments"
                role="group"
                aria-label={`Направление сортировки${priority}`}
              >
                {(["asc", "desc"] as const).map((direction) => {
                  const Icon = direction === "asc" ? SortAscending : SortDescending;
                  const label = direction === "asc" ? "По возрастанию" : "По убыванию";
                  return (
                    <button
                      type="button"
                      key={direction}
                      aria-label={label + priority}
                      title={label}
                      aria-pressed={key.direction === direction}
                      disabled={disabled}
                      onClick={() => {
                        if (key.direction !== direction)
                          update(index, key.column, direction);
                      }}
                    >
                      <Icon size={16} aria-hidden="true" />
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
function DataSettings({
  result,
  spec,
  set,
  disabled,
  grid,
  addFilter,
}: {
  addFilter?: boolean;
  grid?: VisualTableSpec;
  result: Pick<ResultSet, "columns">;
  spec: TableSpec;
  set: (patch: Partial<TableSpec>) => void;
  disabled: boolean;
}) {
  const namedColumns = result.columns.map((c) => ({
    ...c,
    name: spec.columns?.[c.id]?.label || c.name,
  }));
  const columns = columnOptions(namedColumns);
  const saved = spec.filters ?? [];
  const emptyFilter = (): TableFilter => ({
    column: columns[0].value,
    op: "contains",
    value: "",
  });
  const [pending, setPending] = useState<TableFilter | undefined>(() =>
    addFilter && columns.length && saved.length < 20
      ? emptyFilter()
      : undefined,
  );
  const [editing, setEditing] = useState<{
    index: number;
    filter: TableFilter;
  }>();
  const filters = pending ? [...saved, pending] : [...saved];
  if (editing && editing.index < saved.length)
    filters[editing.index] = editing.filter;
  const validNumber = grid
    ? isVisualTableDecimalInput
    : (value: string) => decimal(value) !== null;
  function operandType(filter: TableFilter) {
    if (["contains", "isNull", "notNull"].includes(filter.op)) return "text";
    const column = result.columns.find((c) => c.id === filter.column);
    if (column && isNumericColumn(column)) return "number";
    return grid?.columns.find((c) => c.id === filter.column)?.type ?? "text";
  }
  function changeFilter(index: number, patch: Partial<TableFilter>) {
    const filter = filters[index];
    const next = { ...filter, ...patch };
    const isNew = index === saved.length;
    const needsInput =
      !["isNull", "notNull"].includes(next.op) &&
      operandType(next) !== "boolean";
    if (needsInput && !("value" in patch)) {
      if (operandType(next) === "number" && !validNumber(next.value ?? ""))
        next.value = "";
      if (isNew) setPending(next);
      else setEditing({ index, filter: next });
      return;
    }
    if (editing?.index === index) setEditing(undefined);
    if (operandType(next) === "boolean")
      next.value = String(visualTableBoolean(next.value) ?? true);
    if (isNew) {
      setPending(undefined);
      set({ filters: [...saved, next] });
    } else if (
      saved[index].column !== next.column ||
      saved[index].op !== next.op ||
      saved[index].value !== next.value
    ) {
      set({ filters: saved.map((item, i) => (i === index ? next : item)) });
    }
  }
  const pivot = spec.pivot;
  const reshape = spec.reshape;
  const ids = tableReshapeIds(result.columns);
  const sortColumns: Option[] = pivot
    ? columns.filter((c) => c.value === pivot.row)
    : reshape?.kind === "pivot"
      ? columns.filter((c) => reshape.rows.includes(c.value))
      : reshape?.kind === "melt"
        ? [
            ...columns.filter((c) => !reshape.columns.includes(c.value)),
            { value: ids.key, label: reshape.keyName ?? "Ключ" },
            { value: ids.value, label: reshape.valueName ?? "Значение" },
          ]
        : columns;
  if (pivot || reshape?.kind === "pivot") {
    const measure = reshape?.kind === "pivot" && reshape.includeValueName
      ? namedColumns.find(c => c.id === reshape.value)?.name
      : undefined;
    for (const { column } of sortKeys(spec.sort)) {
      if (sortColumns.some(option => option.value === column)) continue;
      const caption = pivotSortCaption(column, pivot ? "pivot:" : ids.pivotPrefix);
      const label = spec.columns?.[column]?.label || (caption && measure ? `${measure} ${caption}` : caption);
      if (label) sortColumns.push({ value: column, label });
    }
  }
  return (
    <>
      <SortSettings
        sort={spec.sort}
        columns={sortColumns}
        transformed={!!(pivot || reshape)}
        disabled={disabled}
        change={(sort) => set({ sort })}
      />
      <div className="table-setting-section">
        <div className="table-setting-rule-heading">
          <span>Фильтры</span>
          <button
            className="table-setting-add"
            aria-label="Добавить фильтр"
            type="button"
            disabled={
              disabled || !!pending || filters.length >= 20 || !columns.length
            }
            onClick={() => setPending(emptyFilter())}
          >
            <Plus size={16} aria-hidden="true" /> Добавить
          </button>
        </div>
        {filters.length > 1 && (
          <p className="table-setting-help">
            Строка должна соответствовать всем фильтрам.
          </p>
        )}
        {filters.map((filter, index) => (
          <div className="table-setting-rule" key={index}>
            <div className="table-setting-rule-heading">
              <Choice
                label={`Фильтр ${index + 1} · столбец`}
                caption=""
                value={filter.column}
                options={columns}
                disabled={disabled}
                change={(column) => changeFilter(index, { column })}
              />
              <button
                type="button"
                className="table-setting-remove"
                disabled={disabled}
                aria-label={`Удалить фильтр ${index + 1}`}
                title={`Удалить фильтр ${index + 1}`}
                onClick={() => {
                  if (index === saved.length) setPending(undefined);
                  else {
                    setEditing(undefined);
                    set({ filters: saved.filter((_, i) => i !== index) });
                  }
                }}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
            <div className="table-filter-condition">
              <Choice
                label={`Условие фильтра ${index + 1}`}
                caption=""
                value={filter.op}
                options={operators}
                disabled={disabled}
                change={(op) =>
                  changeFilter(index, { op: op as TableFilter["op"] })
                }
              />
              {operandType(filter) === "boolean" ? (
                <Choice
                  label={`Значение фильтра ${index + 1}`}
                  caption=""
                  value={filter.value ?? "true"}
                  options={[
                    { value: "true", label: "Да" },
                    { value: "false", label: "Нет" },
                  ]}
                  disabled={disabled}
                  change={(value) => changeFilter(index, { value })}
                />
              ) : (
                !["isNull", "notNull"].includes(filter.op) && (
                  <Draft
                    label={`Значение фильтра ${index + 1}`}
                    caption=""
                    placeholder="Значение"
                    maxLength={2000}
                    value={filter.value ?? ""}
                    commitUnchanged={
                      editing?.index === index ||
                      (index === saved.length && filter.op !== "contains")
                    }
                    disabled={disabled}
                    validate={
                      operandType(filter) === "number"
                        ? (value) =>
                            validNumber(value.trim().replace(",", "."))
                              ? undefined
                              : "Введите число."
                        : undefined
                    }
                    change={(value) =>
                      changeFilter(index, {
                        value:
                          operandType(filter) === "number"
                            ? value.trim().replace(",", ".")
                            : value,
                      })
                    }
                  />
                )
              )}
            </div>
            {editing?.index === index && (
              <p className="table-setting-help">
                Подтвердите значение клавишей Enter или выйдите из поля.
              </p>
            )}
          </div>
        ))}
      </div>
      <TableReshapeSettings
        columns={namedColumns}
        spec={spec}
        set={set}
        disabled={disabled}
      />
    </>
  );
}
export default function TableSettings({
  result,
  spec,
  onChange,
  boardPadding,
  slide,
  disabled = false,
  grid,
  target,
  editExpression,
}: {
  boardPadding?: { value: BoardPadding; change: (value: BoardPadding) => void };
  slide?: SlideSurfaceControl;
  target?: TableSettingsTarget;
  editExpression?: (id: string) => void;
  grid?: VisualTableSpec;
  result: Pick<ResultSet, "columns">;
  spec: TableSpec;
  onChange: (spec: TableSpec) => void;
  disabled?: boolean;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const [tab, setTab] = useState<string>(target?.section ?? "columns");
  const [startFilter, setStartFilter] = useState(target?.addFilter);
  const [selected, select] = useState(target?.columnId);
  useEffect(() => {
    if (target) setTab(target.section);
    if (target?.columnId) select(target.columnId);
  }, [target]);
  useEffect(() => {
    if (!target || tab !== target.section) return;
    panel.current
      ?.querySelector<HTMLElement>(
        target.section === "columns"
          ? '[aria-label="Столбец"]'
          : '.table-sort [aria-label^="Сортировать по"]',
      )
      ?.focus();
  }, [target, tab]);
  const set = (patch: Partial<TableSpec>) => {
    if (!disabled) onChange({ ...spec, ...patch });
  };
  return (
    <div className="table-settings" ref={panel}>
      <div
        className="table-settings-tabs"
        role="group"
        aria-label="Раздел настроек таблицы"
      >
        {[
          ["columns", "Столбцы"],
          ["data", "Данные"],
          ["view", "Вид"],
        ].map(([value, label]) => (
          <button
            type="button"
            key={value}
            aria-pressed={tab === value}
            onClick={() => {
              setStartFilter(false);
              setTab(value);
            }}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === "columns" && (
        <ColumnSettings
          grid={grid}
          selected={selected}
          select={select}
          editExpression={editExpression}
          result={result}
          spec={spec}
          set={set}
          disabled={disabled}
        />
      )}
      {tab === "data" && (
        <DataSettings
          addFilter={startFilter}
          grid={grid}
          result={result}
          spec={spec}
          set={set}
          disabled={disabled}
        />
      )}
      {tab === "view" && (
        <>
          {boardPadding && (
            <div className="text-block-padding">
              <span>Отступ таблицы</span>
              <SurfacePaddingField
                label="Отступ таблицы"
                value={boardPadding.value}
                disabled={disabled}
                onChange={boardPadding.change}
              />
            </div>
          )}
          {slide && (
            <TableSurfaceSettings
              slide={slide}
              appearance={spec.appearance}
              disabled={disabled}
            />
          )}
          <Choice
            label="Плотность строк"
            value={spec.density ?? "compact"}
            options={[
              { value: "compact", label: "Компактная" },
              { value: "comfortable", label: "Свободная" },
            ]}
            disabled={disabled}
            change={(density) =>
              set({ density: density as TableSpec["density"] })
            }
          />
          <div className="table-frozen">
            <span>Закрепить слева</span>
            <div
              className="table-segments"
              role="group"
              aria-label="Закрепить столбцы слева"
            >
              {[0, 1, 2, 3].map((count) => (
                <button
                  key={count}
                  type="button"
                  aria-pressed={(spec.frozenColumns ?? 0) === count}
                  disabled={disabled}
                  onClick={() => set({ frozenColumns: count })}
                >
                  {count || "Нет"}
                </button>
              ))}
            </div>
          </div>
          <label className="table-setting-check">
            <input
              type="checkbox"
              checked={spec.wrap ?? false}
              disabled={disabled}
              onChange={(e) => set({ wrap: e.target.checked })}
            />
            Переносить текст
          </label>
          <NestingSettings
            columns={result.columns}
            spec={spec}
            set={set}
            disabled={disabled}
          />
          <TableAppearanceSettings
            appearance={spec.appearance}
            slide={slide}
            disabled={disabled}
            onChange={(appearance) => set({ appearance })}
          />
        </>
      )}
    </div>
  );
}
