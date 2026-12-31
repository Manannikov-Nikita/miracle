import { Decimal } from "decimal.js";
import type { Cell, Column } from "./types.js";
import type {
  TableAggregate,
  TableColumnOptions,
  TableComparison,
  TableFilter,
  TableReshape,
  TableSpec,
  TableThreshold,
  TableViewColumn,
  TableViewData,
} from "./tableTypes.js";
import { resolveTableColor, tableComparisonOps, tableHexColorPattern, tablePalette } from "./tableTypes.js";
import { isDateColumn, isNumericColumn } from "./column-types.js";
import { compareDateValues } from "./date-values.js";
import { packSort, sortKeys } from "./table-sort.js";

// SQL values can exceed IEEE-754 precision. Only display percentages become Number.
const D = Decimal.clone({
  precision: 1000,
  minE: -1000,
  maxE: 1000,
  rounding: Decimal.ROUND_HALF_UP,
  toExpNeg: -1001,
  toExpPos: 1001,
});
// Subtracting opposite extremes can require one more digit of exponent.
const RangeDecimal = D.clone({ minE: -2000, maxE: 1001 });
// Avoid expanding 1e1000 into a string longer than decimal() accepts.
const rangeBound = (value: Decimal) =>
  value.e === 1000 ? value.toExponential() : value.toString();
const decimalPattern = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const aggregates = ["sum", "avg", "min", "max", "count"];
const colors = Object.keys(tablePalette);
const formats = [
  "auto",
  "number",
  "compact",
  "percent",
  "percent100",
  "currency",
  "date",
  "datetime",
  "duration",
  "text",
];
const fail = (message: string): never => {
  throw new Error(`Таблица: ${message}`);
};

export function decimal(value: Cell | undefined): Decimal | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const raw = String(value).trim();
  if (!decimalPattern.test(raw) || raw.length > 10000) return null;
  const [mantissa, exponent] = raw.split(/[eE]/);
  if (
    mantissa.replace(/^[+-]/, "").replace(".", "").replace(/^0+/, "").length >
    1000
  )
    return null;
  if (
    exponent &&
    (exponent.replace(/^[+-]?0*/, "").length > 4 ||
      new D(exponent).abs().gt(1000))
  )
    return null;
  const result = new D(raw);
  if (
    !result.isFinite() ||
    (!result.isZero() && (result.e < -1000 || result.e > 1000))
  )
    return null;
  if (result.isZero() && /[1-9]/.test(mantissa)) return null;
  return result;
}
export function rawText(value: Cell): string {
  return value === null
    ? ""
    : typeof value === "object"
      ? JSON.stringify(value)
      : String(value);
}
export function tableSourceSchema(columns: Column[]): string {
  return JSON.stringify(columns.map(({ id, name, type }) => [id, name, type]));
}
/** Rendering these layouts reads the full snapshot instead of just one page. */
export function needsFullTableSnapshot(spec: TableSpec) {
  return Boolean(
    spec.pivot || spec.reshape || spec.nesting || spec.sort || spec.filters?.length ||
    Object.values(spec.columns ?? {}).some(
      (c) => (c.summary && c.summary !== "none") || c.display === "bar" || c.display === "color-scale",
    ),
  );
}
export function createTableSpec(
  columns: Column[],
  visibleColumns?: string[],
): TableSpec {
  return {
    version: 1,
    sourceSchema: tableSourceSchema(columns),
    ...(visibleColumns === undefined
      ? {}
      : {
          columns: Object.fromEntries(
            columns.map((c) => [
              c.id,
              { hidden: !visibleColumns.includes(c.id) },
            ]),
          ),
        }),
  };
}

/** Read layouts saved by versions that could replace the SQL result behind a card. */
export function snapshotTableSpec(
  columns: Column[],
  saved: TableSpec,
): TableSpec {
  const sourceSchema = tableSourceSchema(columns);
  if (saved.sourceSchema === sourceSchema) return saved;

  // Connectors reuse positional IDs. Apply field-specific settings only to the
  // same ID, name and SQL type; a different column may now occupy the old slot.
  let previous: unknown;
  try {
    previous = JSON.parse(saved.sourceSchema);
  } catch {
    previous = [];
  }
  const fields = new Set(
    Array.isArray(previous)
      ? previous.map((field) => JSON.stringify(field))
      : [],
  );
  const retained = new Set(
    columns
      .filter((c) => fields.has(JSON.stringify([c.id, c.name, c.type])))
      .map((c) => c.id),
  );
  const present = (id: string) => retained.has(id);
  const { pivot, reshape, sort } = saved;
  const pivotFields = pivot && [pivot.row, pivot.column, pivot.value];
  const reshapeFields =
    reshape?.kind === "melt"
      ? reshape.columns
      : reshape && [...reshape.rows, reshape.column, reshape.value];
  return {
    ...saved,
    sourceSchema,
    formatting: saved.formatting?.filter(({ target }) =>
      !("columnId" in target) || present(target.columnId)),
    columns:
      saved.columns &&
      Object.fromEntries(
        Object.entries(saved.columns).filter(([id]) => present(id)),
      ),
    order: saved.order?.filter(present),
    nesting: saved.nesting && present(saved.nesting.column) &&
      saved.nesting.groupBy.every(present) ? saved.nesting : undefined,
    filters: saved.filters?.filter((filter) => present(filter.column)),
    sort: packSort(sortKeys(sort).filter((key) => present(key.column))),
    pivot: pivotFields?.every(present) ? pivot : undefined,
    reshape: reshapeFields?.every(present) ? reshape : undefined,
  };
}

/** A source-schema-derived namespace keeps generated ids stable and collision-free. */
export function tableReshapeIds(columns: Column[]): {
  key: string;
  value: string;
  pivotPrefix: string;
} {
  let prefix = "reshape:",
    suffix = 0;
  while (columns.some((column) => column.id.startsWith(prefix)))
    prefix = `reshape:${++suffix}:`;
  return {
    key: `${prefix}melt:key`,
    value: `${prefix}melt:value`,
    pivotPrefix: `${prefix}pivot:`,
  };
}

function validOptions(options: TableColumnOptions): void {
  if (!options || typeof options !== "object" || Array.isArray(options))
    fail("недопустимые настройки столбца.");
  const allowed = [
    "label",
    "hidden",
    "width",
    "align",
    "dataType",
    "format",
    "decimals",
    "currency",
    "prefix",
    "suffix",
    "nullText",
    "display",
    "colorScale",
    "thresholds",
    "mappings",
    "summary",
  ];
  if (Object.keys(options).some((k) => !allowed.includes(k)))
    fail("неизвестная настройка столбца.");
  for (const key of ["label", "prefix", "suffix", "nullText"] as const)
    if (options[key] !== undefined && typeof options[key] !== "string")
      fail(`недопустимое значение ${key}.`);
  if (options.hidden !== undefined && typeof options.hidden !== "boolean")
    fail("недопустимая видимость столбца.");
  if (
    options.width !== undefined &&
    (!Number.isFinite(options.width) ||
      options.width < 40 ||
      options.width > 2000)
  )
    fail("ширина столбца должна быть от 40 до 2000.");
  if (
    options.align !== undefined &&
    !["left", "center", "right"].includes(options.align)
  )
    fail("недопустимое выравнивание.");
  if (options.format !== undefined && !formats.includes(options.format))
    fail("неизвестный формат.");
  if (
    options.dataType !== undefined &&
    !["auto", "date"].includes(options.dataType)
  )
    fail("неизвестный тип данных.");
  if (
    options.decimals !== undefined &&
    (!Number.isInteger(options.decimals) ||
      options.decimals < 0 ||
      options.decimals > 12)
  )
    fail("точность должна быть от 0 до 12.");
  if (
    options.currency !== undefined &&
    !["RUB", "USD", "EUR"].includes(options.currency)
  )
    fail("неизвестная валюта.");
  if (
    options.display !== undefined &&
    !["auto", "color-text", "color-background", "color-scale", "bar"].includes(
      options.display,
    )
  )
    fail("неизвестный вид ячейки.");
  if (
    options.colorScale !== undefined &&
    (!options.colorScale ||
      ![options.colorScale.min, options.colorScale.max].every(
        (color) => typeof color === "string" && tableHexColorPattern.test(color),
      ))
  )
    fail("укажите два цвета шкалы в формате #RRGGBB.");
  if (
    options.summary !== undefined &&
    options.summary !== "none" &&
    !aggregates.includes(options.summary)
  )
    fail("неизвестный итог.");
  if (
    options.thresholds !== undefined &&
    (!Array.isArray(options.thresholds) ||
      options.thresholds.some(
        (t) => !t || !decimal(t.value) || !resolveTableColor(t.color) ||
          (t.op !== undefined && !tableComparisonOps.includes(t.op)),
      ))
  )
    fail("проверьте условие, число и цвет порога.");
  if (
    options.mappings !== undefined &&
    (!Array.isArray(options.mappings) ||
      options.mappings.some(
        (m) =>
          !m ||
          (m.value !== null && typeof m.value !== "string") ||
          typeof m.text !== "string" ||
          (m.color !== undefined && !colors.includes(m.color)),
      ))
  )
    fail("недопустимая замена значения.");
}
function sourceColumn(columns: Column[], id: string): Column {
  return (
    columns.find((c) => c.id === id) ??
    fail(`столбец «${id}» отсутствует в источнике.`)
  );
}
function validateSpec(columns: Column[], spec: TableSpec): void {
  if (!spec || spec.version !== 1) fail("неподдерживаемая версия настроек.");
  if (spec.sourceSchema !== tableSourceSchema(columns))
    fail("схема результата изменилась. Сбросьте настройки таблицы.");
  if (new Set(columns.map((c) => c.id)).size !== columns.length)
    fail("идентификаторы столбцов должны быть уникальными.");
  if (
    spec.columns !== undefined &&
    (!spec.columns ||
      typeof spec.columns !== "object" ||
      Array.isArray(spec.columns))
  )
    fail("недопустимые настройки столбцов.");
  for (const [id, options] of Object.entries(spec.columns ?? {})) {
    validOptions(options);
    const source = columns.find((c) => c.id === id);
    if (
      source &&
      options.summary &&
      !["none", "count"].includes(options.summary) &&
      !isNumericColumn(source)
    )
      fail(`«${source.name}»: для итога выберите числовой столбец.`);
  }
  if (
    spec.order !== undefined &&
    (!Array.isArray(spec.order) ||
      spec.order.some((id) => typeof id !== "string") ||
      new Set(spec.order).size !== spec.order.length)
  )
    fail("недопустимый порядок столбцов.");
  if (
    spec.density !== undefined &&
    !["compact", "comfortable"].includes(spec.density)
  )
    fail("неизвестная плотность строк.");
  if (
    spec.frozenColumns !== undefined &&
    (!Number.isInteger(spec.frozenColumns) ||
      spec.frozenColumns < 0 ||
      spec.frozenColumns > 200)
  )
    fail("недопустимое число закреплённых столбцов.");
  if (spec.wrap !== undefined && typeof spec.wrap !== "boolean")
    fail("недопустимый перенос строк.");
  if (spec.filters !== undefined && !Array.isArray(spec.filters))
    fail("недопустимые фильтры.");
  for (const filter of spec.filters ?? []) {
    if (
      !filter ||
      !["contains", ...tableComparisonOps, "isNull", "notNull"].includes(filter.op)
    )
      fail("неизвестный фильтр.");
    const column = sourceColumn(columns, filter.column);
    if (
      !["isNull", "notNull"].includes(filter.op) &&
      typeof filter.value !== "string"
    )
      fail("задайте значение фильтра.");
    if (
      isNumericColumn(column) &&
      !["isNull", "notNull", "contains"].includes(filter.op) &&
      !decimal(filter.value)
    )
      fail("значение числового фильтра должно быть числом.");
  }
  if (spec.pivot) {
    const p = spec.pivot;
    sourceColumn(columns, p.row);
    sourceColumn(columns, p.column);
    const value = sourceColumn(columns, p.value);
    if (p.row === p.column)
      fail("строка и столбец сводной таблицы должны различаться.");
    if (!aggregates.includes(p.aggregate))
      fail("неизвестная агрегация сводной таблицы.");
    if (p.aggregate !== "count" && !isNumericColumn(value))
      fail("для агрегации выберите числовой столбец.");
  }
  if (spec.reshape !== undefined) {
    if (spec.pivot)
      fail(
        "нельзя одновременно использовать сводную таблицу и изменение формы.",
      );
    validateReshape(columns, spec.reshape);
  }
  if (spec.sort) {
    if (spec.sort.thenBy !== undefined && !Array.isArray(spec.sort.thenBy))
      fail("недопустимая сортировка.");
    const seen = new Set<string>();
    for (const key of sortKeys(spec.sort)) {
      if (!key || !["asc", "desc"].includes(key.direction) ||
          typeof key.column !== "string" || seen.has(key.column))
        fail("недопустимая сортировка.");
      seen.add(key.column);
    }
  }
}
function validateReshape(columns: Column[], reshape: TableReshape): void {
  if (
    !reshape ||
    typeof reshape !== "object" ||
    !["melt", "pivot"].includes(reshape.kind)
  )
    fail("неизвестное изменение формы таблицы.");
  const selected = reshape.kind === "melt" ? reshape.columns : reshape.rows;
  if (
    !Array.isArray(selected) ||
    selected.length > 2000 ||
    selected.some((id) => typeof id !== "string") ||
    new Set(selected).size !== selected.length
  )
    fail("выберите неповторяющиеся столбцы для изменения формы.");
  for (const id of selected) sourceColumn(columns, id);
  if (reshape.kind === "melt") {
    if (!selected.length)
      fail("выберите столбцы значений для длинной таблицы.");
    if (
      Object.keys(reshape).some(
        (key) => !["kind", "columns", "keyName", "valueName"].includes(key),
      )
    )
      fail("неизвестная настройка длинной таблицы.");
    for (const name of [reshape.keyName, reshape.valueName])
      if (
        name !== undefined &&
        (typeof name !== "string" || !name.trim() || name.trim().length > 200)
      )
        fail("имена столбцов должны содержать от 1 до 200 символов.");
    const valueNames = selected.map((id) => sourceColumn(columns, id).name);
    if (new Set(valueNames).size !== valueNames.length)
      fail(
        "имена столбцов значений повторяются. Задайте уникальные имена в запросе.",
      );
    const keyName = reshape.keyName?.trim() ?? "Ключ",
      valueName = reshape.valueName?.trim() ?? "Значение";
    const retainedNames = columns
      .filter((column) => !selected.includes(column.id))
      .map((column) => column.name);
    if (
      keyName === valueName ||
      retainedNames.includes(keyName) ||
      retainedNames.includes(valueName)
    )
      fail(
        "имена ключа и значения должны различаться и не повторять имена остальных столбцов.",
      );
  } else {
    if (
      Object.keys(reshape).some(
        (key) =>
          !["kind", "rows", "column", "value", "includeValueName"].includes(key),
      ) ||
      (reshape.includeValueName !== undefined &&
        typeof reshape.includeValueName !== "boolean")
    )
      fail("неизвестная настройка широкой таблицы.");
    sourceColumn(columns, reshape.column);
    sourceColumn(columns, reshape.value);
    if (
      new Set([...selected, reshape.column, reshape.value]).size !==
      selected.length + 2
    )
      fail(
        "ключи строк, столбец и значение широкой таблицы должны различаться.",
      );
  }
}
function matches(value: Cell, column: Column, filter: TableFilter): boolean {
  if (filter.op === "isNull") return value === null;
  if (filter.op === "notNull") return value !== null;
  if (filter.op === "contains")
    return (
      value !== null &&
      rawText(value)
        .toLocaleLowerCase()
        .includes(filter.value!.toLocaleLowerCase())
    );
  if (value === null) return filter.op === "neq";
  let comparison: number;
  if (isNumericColumn(column))
    comparison = (
      decimal(value) ?? fail(`«${column.name}»: недопустимое число.`)
    ).cmp(decimal(filter.value)!);
  else {
    const left = rawText(value),
      right = filter.value!;
    comparison = left === right ? 0 : left < right ? -1 : 1;
  }
  return matchesComparison(comparison, filter.op);
}

function matchesComparison(comparison: number, op: TableComparison): boolean {
  switch (op) {
    case "eq":
      return comparison === 0;
    case "neq":
      return comparison !== 0;
    case "gt":
      return comparison > 0;
    case "gte":
      return comparison >= 0;
    case "lt":
      return comparison < 0;
    case "lte":
      return comparison <= 0;
  }
}
interface Accumulator {
  count: number;
  numericCount: number;
  sum: Decimal;
  min: Decimal | null;
  max: Decimal | null;
}
const accumulator = (): Accumulator => ({
  count: 0,
  numericCount: 0,
  sum: new D(0),
  min: null,
  max: null,
});
function accumulate(
  state: Accumulator,
  value: Cell,
  aggregate: TableAggregate,
): void {
  state.count++;
  if (aggregate === "count" || value === null) return;
  const number =
    decimal(value) ??
    fail("значение для числового итога не является допустимым числом.");
  state.numericCount++;
  if (aggregate === "sum" || aggregate === "avg") {
    const sum = state.sum.plus(number);
    if (!sum.isFinite()) fail("числовой итог выходит за допустимый диапазон.");
    // Reversibility detects loss of low-order digits at the precision boundary.
    if (!sum.minus(state.sum).eq(number) || !sum.minus(number).eq(state.sum))
      fail("числовой итог превышает точность в 1000 значащих цифр.");
    state.sum = sum;
  }
  if (state.min === null || number.lt(state.min)) state.min = number;
  if (state.max === null || number.gt(state.max)) state.max = number;
}
function finish(state: Accumulator, aggregate: TableAggregate): Cell {
  if (aggregate === "count") return state.count;
  if (!state.numericCount) return null;
  switch (aggregate) {
    case "sum":
      return state.sum.toString();
    // Repeating averages have an explicit twelve-decimal rounding boundary.
    case "avg": {
      const average = state.sum.div(state.numericCount);
      // A huge integer part can exhaust significant precision before the
      // promised twelve fractional places. Exact integer division remains safe.
      if (average.e + 13 > 1000 && !state.sum.mod(state.numericCount).isZero())
        fail("среднее превышает точность для округления до 12 знаков.");
      return average.toDecimalPlaces(12).toString();
    }
    case "min":
      return state.min!.toString();
    case "max":
      return state.max!.toString();
  }
}
/** Use table totals' precision and null rules for grouped charts. */
export function chartAggregate(
  rows: Cell[][],
  index: number,
  method: TableAggregate | "median",
): Cell {
  const state = accumulator();
  if (method === "median") {
    const values: Decimal[] = [];
    for (const row of rows)
      if (row[index] !== null)
        values.push(
          decimal(row[index]) ?? fail("недопустимое число для медианы."),
        );
    if (!values.length) return null;
    values.sort((a, b) => a.cmp(b));
    const middle = Math.floor(values.length / 2);
    if (values.length % 2) return values[middle].toString();
    accumulate(state, values[middle - 1].toString(), "avg");
    accumulate(state, values[middle].toString(), "avg");
    return finish(state, "avg");
  }
  for (const row of rows) accumulate(state, row[index], method);
  return finish(state, method);
}
function typedKey(value: Cell): string {
  if (value === null) return '["null"]';
  if (Array.isArray(value))
    return JSON.stringify(["array", value.map(typedKey)]);
  if (typeof value === "object")
    return JSON.stringify([
      "object",
      Object.keys(value)
        .sort()
        .map((key) => [key, typedKey(value[key])]),
    ]);
  return JSON.stringify([typeof value, value]);
}

/** The inspector only has source metadata. Read scalar pivot captions from
 * their generated IDs without loading all the rows again. */
export function pivotSortCaption(id: string, prefix: string): string | undefined {
  if (!id.startsWith(prefix)) return;
  try {
    const key: unknown = JSON.parse(id.slice(prefix.length));
    if (!Array.isArray(key)) return;
    const [type, value] = key;
    if (type === "null") return "NULL";
    if (typeof value === type && (type === "string" || type === "number" || type === "boolean"))
      return String(value);
  } catch {
    // Older and user-supplied IDs can lack a serialized key.
  }
}

type ProjectedTable = Pick<TableViewData, "columns" | "rows" | "rowIds">;

function pivotTable(
  columns: Column[],
  rows: Cell[][],
  spec: TableSpec,
  includeRowIds: boolean,
): ProjectedTable {
  const p = spec.pivot!;
  const rowIndex = columns.findIndex((c) => c.id === p.row),
    keyIndex = columns.findIndex((c) => c.id === p.column),
    valueIndex = columns.findIndex((c) => c.id === p.value);
  const pivotKeys = new Map<string, Cell>(),
    groups = new Map<
      string,
      { label: Cell; values: Map<string, Accumulator> }
    >();
  for (const row of rows) {
    const rowValue = row[rowIndex] ?? null,
      keyValue = row[keyIndex] ?? null,
      rowKey = typedKey(rowValue),
      key = typedKey(keyValue);
    if (key.length + 6 > 10000 || rowKey.length > 10000)
      fail("ключ сводной таблицы слишком длинный (максимум 10000 символов).");
    if (!pivotKeys.has(key)) {
      pivotKeys.set(key, keyValue);
      if (pivotKeys.size > 200)
        fail("сводная таблица поддерживает максимум 200 столбцов значений.");
    }
    let group = groups.get(rowKey);
    if (!group) {
      group = { label: rowValue, values: new Map() };
      groups.set(rowKey, group);
    }
    if (groups.size * (pivotKeys.size + 1) > 1_000_000)
      fail("сводная таблица превышает 1 000 000 ячеек.");
    let state = group.values.get(key);
    if (!state) {
      state = accumulator();
      group.values.set(key, state);
    }
    accumulate(state, row[valueIndex] ?? null, p.aggregate);
  }
  const rowColumn = columns[rowIndex],
    valueColumn = columns[valueIndex];
  const { label: _label, ...inherited } = spec.columns?.[p.value] ?? {};
  const outputColumns: TableViewColumn[] = [
    {
      ...rowColumn,
      sourceId: rowColumn.id,
      options: spec.columns?.[rowColumn.id] ?? {},
    },
  ];
  for (const [key, caption] of pivotKeys) {
    const id = `pivot:${key}`;
    outputColumns.push({
      id,
      name: caption === null ? "NULL" : rawText(caption),
      type: p.aggregate === "count" ? "UInt64" : "Decimal",
      sourceId: valueColumn.id,
      options: { ...inherited, ...spec.columns?.[id] },
    });
  }
  return {
    columns: outputColumns,
    ...(includeRowIds && { rowIds: Array.from(groups.keys()) }),
    rows: Array.from(groups.values(), (group) => [
      group.label,
      ...Array.from(pivotKeys.keys(), (key) => {
        const state = group.values.get(key);
        return state ? finish(state, p.aggregate) : null;
      }),
    ]),
  };
}
function reshapeTable(
  columns: Column[],
  rows: Cell[][],
  spec: TableSpec,
  sourceRowId?: (index: number) => string,
): ProjectedTable {
  const reshape = spec.reshape!;
  const ids = tableReshapeIds(columns);
  const sourceView = (column: Column): TableViewColumn => ({
    ...column,
    sourceId: column.id,
    options: spec.columns?.[column.id] ?? {},
  });
  if (reshape.kind === "melt") {
    const selection = new Set(reshape.columns);
    const indexed = columns.map((column, index) => ({ column, index }));
    const values = indexed.filter(({ column }) => selection.has(column.id));
    const identifiers = indexed.filter(
      ({ column }) => !selection.has(column.id),
    );
    if (rows.length * values.length * (identifiers.length + 2) > 1_000_000)
      fail(
        "длинная таблица превышает 1 000 000 ячеек. Выберите меньше столбцов или добавьте фильтр.",
      );
    const type = values.every(
      ({ column }) => column.type === values[0].column.type,
    )
      ? values[0].column.type
      : values.every(({ column }) => isNumericColumn(column))
        ? values.some(({ column }) => /Nullable\s*\(/i.test(column.type))
          ? "Nullable(Decimal)"
          : "Decimal"
        : "Mixed";
    const rowIds: string[] | undefined = sourceRowId ? [] : undefined;
    return {
      ...(rowIds && { rowIds }),
      columns: [
        ...identifiers.map(({ column }) => sourceView(column)),
        {
          id: ids.key,
          name: reshape.keyName?.trim() ?? "Ключ",
          type: "String",
          sourceId: ids.key,
          options: spec.columns?.[ids.key] ?? {},
        },
        {
          id: ids.value,
          name: reshape.valueName?.trim() ?? "Значение",
          type,
          sourceId: ids.value,
          options: spec.columns?.[ids.value] ?? {},
        },
      ],
      rows: rows.flatMap((row, rowIndex) => {
        const keys = identifiers.map(({ index }) => row[index] ?? null);
        const id = sourceRowId?.(rowIndex);
        return values.map(({ column, index }) => {
          // A single input row can produce several independently formatted cells.
          rowIds?.push(JSON.stringify(["melt", id, column.id]));
          return [...keys, column.name, row[index] ?? null];
        });
      }),
    };
  }
  const rowColumns = reshape.rows.map((id) => sourceColumn(columns, id));
  const rowIndexes = rowColumns.map((column) => columns.indexOf(column));
  const keyIndex = columns.findIndex((column) => column.id === reshape.column);
  const valueIndex = columns.findIndex((column) => column.id === reshape.value);
  const pivotKeys = new Map<string, Cell>();
  const groups = new Map<
    string,
    { labels: Cell[]; values: Map<string, Cell> }
  >();
  for (const row of rows) {
    const labels = rowIndexes.map((index) => row[index] ?? null);
    const rowKey = typedKey(labels),
      caption = row[keyIndex] ?? null,
      key = typedKey(caption);
    if (rowKey.length > 10000 || ids.pivotPrefix.length + key.length > 10000)
      fail("ключ широкой таблицы слишком длинный (максимум 10000 символов).");
    if (!pivotKeys.has(key)) {
      if (pivotKeys.size === 200)
        fail("широкая таблица поддерживает максимум 200 столбцов значений.");
      pivotKeys.set(key, caption);
    }
    let group = groups.get(rowKey);
    if (!group) {
      group = { labels, values: new Map() };
      groups.set(rowKey, group);
    }
    if (groups.size * (rowColumns.length + pivotKeys.size) > 1_000_000)
      fail("широкая таблица превышает 1 000 000 ячеек. Добавьте фильтр.");
    if (group.values.has(key))
      fail(
        "конфликт широкой таблицы: несколько значений для одной пары ключей строки и столбца. Добавьте ещё один ключ строки или уточните фильтр.",
      );
    group.values.set(key, row[valueIndex] ?? null);
  }
  const valueColumn = columns[valueIndex];
  const { label, ...inherited } = spec.columns?.[valueColumn.id] ?? {};
  const prefix = reshape.includeValueName ? `${label || valueColumn.name} ` : "";
  return {
    columns: [
      ...rowColumns.map(sourceView),
      ...Array.from(pivotKeys, ([key, caption]): TableViewColumn => {
        const id = `${ids.pivotPrefix}${key}`;
        return {
          id,
          name: prefix + (caption === null ? "NULL" : rawText(caption)),
          type: valueColumn.type,
          sourceId: valueColumn.id,
          options: { ...inherited, ...spec.columns?.[id] },
        };
      }),
    ],
    ...(sourceRowId && { rowIds: Array.from(groups.keys()) }),
    rows: Array.from(groups.values(), (group) => [
      ...group.labels,
      ...Array.from(pivotKeys.keys(), (key) => group.values.get(key) ?? null),
    ]),
  };
}
type RowGroup = NonNullable<TableViewData["rowGroups"]>[number];

/** A subtotal covers the prefix before its trailing markers. Only actual
 * subtotals are indexed, so neither SQL ordering nor a complete cube is required. */
function hierarchicalGroups(rows: Cell[][], levels: number[], marker: string | null) {
  type Prefix = { root?: number; next?: Map<string, Prefix> };
  const tree: Prefix = {};
  const depths = rows.map((row, index) => {
    let depth = levels.length;
    while (depth) {
      const value = row[levels[depth - 1]];
      if ((value === null ? null : rawText(value)) !== marker) break;
      depth--;
    }
    if (depth < levels.length) {
      let node = tree;
      for (let i = 0; i < depth; i++) {
        const key = JSON.stringify(row[levels[i]]);
        const next: Map<string, Prefix> = node.next ??= new Map();
        if (!next.has(key)) next.set(key, {});
        node = next.get(key)!;
      }
      // Repeated totals for an identical prefix cannot own details unambiguously.
      node.root = node.root === undefined ? index : -1;
    }
    return depth;
  });

  const groups = new Map<number, RowGroup>();
  rows.forEach((row, index) => {
    let node: Prefix | undefined = tree;
    let root: number | undefined;
    // Strict prefixes only. Skipping a missing or duplicate subtotal keeps
    // its rows under the nearest unambiguous ancestor without duplicating them.
    for (let i = 0; node && i < depths[index]; i++) {
      if (node.root !== undefined && node.root >= 0) root = node.root;
      node = node.next?.get(JSON.stringify(row[levels[i]]));
    }
    if (root === undefined) return;
    let group = groups.get(root);
    if (!group) {
      const key = JSON.stringify(levels.slice(0, depths[root]).map(i => row[i]));
      group = { key, root, children: [] };
      groups.set(root, group);
    }
    group.children.push(index);
  });
  return [...groups.values()];
}

// Keep row identities and source order intact for charts, exports and totals.
// Hidden grouping columns are still available before projecting the display.
function rowGroups(columns: Column[], rows: Cell[][], nesting: NonNullable<TableSpec["nesting"]>) {
  const field = (id: string) => columns.findIndex(c => c.id === id);
  const by = nesting.groupBy.map(field);
  const marker = field(nesting.column);
  if (marker < 0 || by.includes(-1) || by.includes(marker)) return [];
  if (nesting.multilevel)
    return hierarchicalGroups(rows, [...by, marker], nesting.root);
  const groups = new Map<string, RowGroup>();
  rows.forEach((row, index) => {
    const key = JSON.stringify(by.map(i => row[i]));
    let group = groups.get(key);
    if (!group) {
      group = { key, root: -1, children: [] };
      groups.set(key, group);
    }
    const value = row[marker];
    if ((value === null ? null : rawText(value)) === nesting.root) {
      // Multiple matching parents are ambiguous. Leave that group flat.
      group.root = group.root === -1 ? index : -2;
    } else group.children.push(index);
  });
  return [...groups.values()].filter(group => group.root >= 0 && group.children.length);
}

/** Opt in to stable output IDs. Input IDs refer to the supplied rows before
 * filtering. For pages without IDs, offset is the original first row index. */
type OutputRows = { rowIds?: readonly string[]; offset?: number };

export function buildTable(
  columns: Column[],
  rows: Cell[][],
  spec: TableSpec,
  statistics = true,
  trackSourceRows = false,
  outputRows?: OutputRows,
): TableViewData {
  validateSpec(columns, spec);
  if (rows.length * columns.length > 1_000_000)
    fail("источник превышает 1 000 000 ячеек.");
  const filterIndexes = (spec.filters ?? []).map((filter) => ({
    filter,
    index: columns.findIndex((c) => c.id === filter.column),
  }));
  const returnIndexes = trackSourceRows && !spec.pivot && !spec.reshape;
  const needFilteredIndexes = outputRows && filterIndexes.length && !spec.pivot && spec.reshape?.kind !== "pivot";
  let sourceRowIndexes: number[] | undefined = returnIndexes || needFilteredIndexes ? [] : undefined;
  const filtered = !filterIndexes.length && !sourceRowIndexes
    ? rows
    : rows.filter((row, rowIndex) => {
        const keep = filterIndexes.every(({ filter, index }) =>
          matches(row[index] ?? null, columns[index], filter),
        );
        if (keep) sourceRowIndexes?.push(rowIndex);
        return keep;
      });
  const sourceRowId = outputRows && ((i: number) => {
    const index = sourceRowIndexes?.[i] ?? i;
    return outputRows.rowIds?.[index] ?? String((outputRows.offset ?? 0) + index);
  });
  const transformed: ProjectedTable = spec.pivot
    ? pivotTable(columns, filtered, spec, !!outputRows)
    : spec.reshape
      ? reshapeTable(columns, filtered, spec, sourceRowId)
      : {
          ...(sourceRowId && { rowIds: filtered.map((_, i) => sourceRowId(i)) }),
          columns: columns.map((c) => ({
            ...c,
            sourceId: c.id,
            options: spec.columns?.[c.id] ?? {},
          })),
          rows: filtered.every(
            (row) =>
              row.length === columns.length &&
              !(row as unknown[]).includes(undefined),
          )
            ? filtered
            : filtered.map((row) => columns.map((_, i) => row[i] ?? null)),
        };
  const reshapePivotPrefix =
    spec.reshape?.kind === "pivot"
      ? tableReshapeIds(columns).pivotPrefix
      : undefined;
  const dynamicPivotReference = (id: string) =>
    id.length <= 10000 &&
    ((!!spec.pivot && id.startsWith("pivot:")) ||
      (reshapePivotPrefix !== undefined && id.startsWith(reshapePivotPrefix)));
  const validReference = (id: string) =>
    columns.some((c) => c.id === id) ||
    transformed.columns.some((c) => c.id === id) ||
    dynamicPivotReference(id);
  for (const id of [...Object.keys(spec.columns ?? {}), ...(spec.order ?? [])])
    if (!validReference(id)) fail(`неизвестный столбец «${id}» в настройках.`);
  if (spec.sort) {
    const keys = sortKeys(spec.sort).flatMap(({ column: id, direction }) => {
      const index = transformed.columns.findIndex((c) => c.id === id);
      if (index < 0) {
        if (dynamicPivotReference(id)) return [];
        fail(`столбец сортировки «${id}» отсутствует после преобразования.`);
      }
      const column = transformed.columns[index];
      const byDate = isDateColumn(column, column.options.dataType);
      // Parse exact numbers only for rows that tie on all previous keys.
      const numbers: Decimal[] | undefined = !byDate && isNumericColumn(column) ? [] : undefined;
      return [{ index, column, direction, byDate, numbers }];
    });
    if (keys.length) {
      const sorted = transformed.rows.map((_, index) => index).sort((a, b) => {
        for (const { index, column, direction, byDate, numbers } of keys) {
          const left = transformed.rows[a][index], right = transformed.rows[b][index];
          if (left === right) continue;
          if (left === null || right === null) return left === null ? 1 : -1;
          let comparison: number;
          if (byDate) {
            comparison = compareDateValues(left, right, direction);
            if (comparison) return comparison;
            continue;
          } else if (numbers) {
            const l = numbers[a] ??= decimal(left) ?? fail(`«${column.name}»: недопустимое число.`);
            const r = numbers[b] ??= decimal(right) ?? fail(`«${column.name}»: недопустимое число.`);
            comparison = l.cmp(r);
          } else {
            const l = rawText(left),
              r = rawText(right);
            comparison = l === r ? 0 : l < r ? -1 : 1;
          }
          if (comparison) return direction === "asc" ? comparison : -comparison;
        }
        return a - b;
      });
      if (returnIndexes && sourceRowIndexes) {
        const originalIndexes = sourceRowIndexes;
        sourceRowIndexes = sorted.map((original) => originalIndexes[original]);
      }
      const ids = transformed.rowIds;
      if (ids) transformed.rowIds = sorted.map((original) => ids[original]);
      transformed.rows = sorted.map((original) => transformed.rows[original]);
    }
  }
  const ranked = new Map((spec.order ?? []).map((id, i) => [id, i]));
  const selected = transformed.columns
    .map((column, index) => ({ column, index }))
    .filter(({ column }) => !column.options.hidden)
    .sort(
      (a, b) =>
        (ranked.get(a.column.id) ?? Number.MAX_SAFE_INTEGER) -
          (ranked.get(b.column.id) ?? Number.MAX_SAFE_INTEGER) ||
        a.index - b.index,
    );
  const summaries: Record<string, Cell> = Object.create(null),
    ranges: Record<string, { min: string; max: string }> = Object.create(null);
  if (statistics)
    for (const { column, index } of selected) {
      const summary = column.options.summary;
      if (summary && summary !== "none") {
        if (summary !== "count" && !isNumericColumn(column))
          fail(`«${column.name}»: для итога выберите числовой столбец.`);
        const state = accumulator();
        for (const row of transformed.rows)
          accumulate(state, row[index], summary);
        summaries[column.id] = finish(state, summary);
      }
      if (isNumericColumn(column)) {
        let min: Decimal | null = null,
          max: Decimal | null = null;
        for (const row of transformed.rows) {
          const number = decimal(row[index]);
          if (!number) continue;
          if (!min || number.lt(min)) min = number;
          if (!max || number.gt(max)) max = number;
        }
        if (min && max)
          ranges[column.id] = { min: rangeBound(min), max: rangeBound(max) };
      }
    }
  return {
    columns: selected.map(({ column }) => column),
    ...(returnIndexes && { sourceRowIndexes }),
    ...(transformed.rowIds && { rowIds: transformed.rowIds }),
    ...(spec.nesting && !spec.pivot && !spec.reshape && {
      rowGroups: rowGroups(transformed.columns, transformed.rows, spec.nesting),
    }),
    rows:
      selected.length === transformed.columns.length &&
      selected.every(({ index }, i) => index === i)
        ? transformed.rows
        : transformed.rows.map((row) =>
            selected.map(({ index }) => row[index]),
          ),
    sourceRowCount: rows.length,
    filteredRowCount: filtered.length,
    summaries,
    ranges,
  };
}
function grouped(number: Decimal, decimals?: number): string {
  if (!number.isFinite()) throw new Error("Число вне диапазона формата");
  const [integer, fraction] = (
    decimals === undefined ? number.toFixed() : number.toFixed(decimals)
  ).split(".");
  return (
    integer.replace(/\B(?=(\d{3})+(?!\d))/g, ",") +
    (fraction === undefined ? "" : `.${fraction}`)
  );
}
function numericFormat(number: Decimal, options: TableColumnOptions): string {
  const precision = options.decimals;
  switch (options.format) {
    case "number":
      return grouped(number, precision);
    case "percent":
      return `${grouped(number.times(100), precision)}%`;
    case "percent100":
      return `${grouped(number, precision)}%`;
    case "currency":
      return `${{ RUB: "₽", USD: "$", EUR: "€" }[options.currency ?? "RUB"]}${grouped(number, precision ?? 2)}`;
    case "compact": {
      const scales = [
        ["1000000000000", "T"],
        ["1000000000", "B"],
        ["1000000", "M"],
        ["1000", "k"],
      ] as const;
      const scale = scales.find(([base]) => number.abs().gte(base));
      if (!scale) return grouped(number, precision);
      const scaled = number.div(scale[0]);
      return `${precision === undefined ? scaled.toDecimalPlaces(1).toString() : scaled.toFixed(precision)}${scale[1]}`;
    }
    case "duration": {
      const rounded = number.abs().toDecimalPlaces(precision ?? 0),
        hours = rounded.div(3600).floor().toFixed(0),
        minutes = rounded.div(60).floor().mod(60).toFixed(0).padStart(2, "0"),
        seconds = rounded
          .mod(60)
          .toFixed(precision ?? 0)
          .padStart(precision ? precision + 3 : 2, "0");
      return `${number.isNegative() ? "-" : ""}${hours}:${minutes}:${seconds}`;
    }
    default:
      return number.toString();
  }
}
function thresholdColor(value: Decimal, thresholds: TableThreshold[]) {
  let lower: Decimal | undefined;
  let upper: Decimal | undefined;
  let exact: string | undefined;
  let bounded: string | undefined;
  let fallback: string | undefined;
  for (const { value: raw, op = "gte", color } of thresholds) {
    const bound = decimal(raw);
    if (!bound || !matchesComparison(value.cmp(bound), op)) continue;
    // Keep the tightest bound in each direction. The later rule wins
    // between those two bounds or when two rules have the same limit.
    if (op === "eq") exact = color;
    else if (op === "neq") fallback = color;
    else if (op === "gt" || op === "gte") {
      if (lower && bound.lt(lower)) continue;
      lower = bound;
      bounded = color;
    } else {
      if (upper && bound.gt(upper)) continue;
      upper = bound;
      bounded = color;
    }
  }
  return exact ?? bounded ?? fallback;
}

export function formatTableCell(
  value: Cell,
  column: Column,
  options: TableColumnOptions,
): { text: string; color?: string } {
  const raw = rawText(value),
    mapping = options.mappings?.find((m) =>
      value === null ? m.value === null : m.value !== null && m.value === raw,
    );
  if (mapping)
    return {
      text: mapping.text,
      ...(mapping.color ? { color: mapping.color } : {}),
    };
  if (value === null) return { text: options.nullText ?? "—" };
  let text = raw;
  let color: string | undefined;
  try {
    const number = decimal(value);
    const format =
      options.format ?? (isNumericColumn(column) ? "compact" : "auto");
    if (number) {
      if (options.thresholds?.length) color = thresholdColor(number, options.thresholds);
      if (!["auto", "text", "date", "datetime"].includes(format))
        text = numericFormat(number, { ...options, format });
    }
    if (
      (options.format === "date" || options.format === "datetime") &&
      typeof value === "string" &&
      /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})?)?$/.test(
        value,
      )
    ) {
      const calendar = new Date(`${value.slice(0, 10)}T00:00:00Z`);
      // Date.parse rolls February 30 into March; reject that normalization.
      if (
        !Number.isNaN(calendar.getTime()) &&
        calendar.toISOString().slice(0, 10) === value.slice(0, 10)
      ) {
        // SQL timestamps have no offset: the table's explicit presentation policy is UTC.
        const input = value.includes(" ") ? value.replace(" ", "T") : value;
        const utc =
          input.length > 10 && !/(?:Z|[+-]\d{2}:\d{2})$/.test(input)
            ? `${input}Z`
            : input;
        const date = new Date(utc);
        if (!Number.isNaN(date.getTime())) {
          const iso = date.toISOString();
          text =
            options.format === "date"
              ? iso.slice(0, 10)
              : `${iso.slice(0, 19).replace("T", " ")} UTC`;
        }
      }
    }
  } catch {
    text = raw;
  }
  return {
    text: `${options.prefix ?? ""}${text}${options.suffix ?? ""}`,
    ...(color ? { color } : {}),
  };
}
/** A constant range has no low/high extremes, but bars still fill the cell. */
export function tableRangePercent(
  value: Cell,
  range: { min: string; max: string },
  constantAsBar = false,
): number | undefined {
  const number = decimal(value),
    min = decimal(range.min),
    max = decimal(range.max);
  if (!number || !min || !max || max.lt(min)) return undefined;
  if (max.eq(min))
    return constantAsBar ? (number.gte(max) ? 100 : 0) : undefined;
  if (number.lte(min)) return 0;
  if (number.gte(max)) return 100;
  const span = new RangeDecimal(max).minus(min);
  return new RangeDecimal(number).minus(min).div(span).times(100).toNumber();
}
export function tableBarPercent(
  value: Cell,
  range: { min: string; max: string },
) {
  return tableRangePercent(value, range, true) ?? 0;
}

/** Shared chart input: table transforms and displayed headings, with raw cell values. */
export function prepareTableData(
  columns: Column[],
  rows: Cell[][],
  spec?: TableSpec,
  visibleColumns?: string[],
  statistics = true,
  trackSourceRows = false,
  outputRows?: OutputRows,
): TableViewData {
  const data = buildTable(
    columns,
    rows,
    spec
      ? snapshotTableSpec(columns, spec)
      : createTableSpec(columns, visibleColumns),
    statistics,
    trackSourceRows,
    outputRows,
  );
  return {
    ...data,
    columns: data.columns.map((column) => ({
      ...column,
      name: column.options.label || column.name,
    })),
  };
}
