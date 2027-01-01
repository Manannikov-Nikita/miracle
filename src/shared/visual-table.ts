import { Decimal } from "decimal.js";
import { z } from "zod";
import type { Column, ResultSet } from "./types.js";
import { tableColumnWidths } from "./tableTypes.js";
import { isNumericColumn } from "./column-types.js";
import { sortKeys, uniqueSortColumns, type GridSortKey, type SortOrder } from "./table-sort.js";
import { tableFormatLimit, tableFormatRuleSchema, type TableFormatRule } from "./visual-table-format.js";
import {
  rebindVisualFormulaReferences,
  visualFormulaLengthLimit,
} from "./visual-table-formula.js";

export type VisualTableScalar = string | number | boolean | null;
export interface VisualTableColumn {
  id: string;
  name: string;
  /** An internal formula reference until the author supplies a caption. */
  autoName?: boolean;
  type: "text" | "number" | "boolean";
  sourceColumnId?: string;
  formula?: string;
  summary?: "none" | "sum" | "avg" | "min" | "max" | "count";
  width?: number;
}
export interface VisualTableRow {
  id: string;
  values: Record<string, VisualTableScalar>;
  /** Place a saved manual row before this zero-based SQL row. Omit to append. */
  beforeSourceIndex?: number;
  /** Preview only. The saved row schema intentionally excludes this value. */
  formulaValue?: VisualTableScalar;
}
export interface VisualTableEdit {
  rowId: string;
  columnId: string;
  value: VisualTableScalar;
}
export interface VisualTableSpec {
  version: 1;
  sourceResultSetId?: string;
  sourceSchema?: string;
  columns: VisualTableColumn[];
  rows?: VisualTableRow[];
  /** Full drag order across pages. SQL rows use their snapshot index, manual rows their ID. */
  rowOrder?: Array<number | string>;
  edits: VisualTableEdit[];
  formatting?: TableFormatRule[];
  /** SQL results and older tables default to headings. New manual tables opt out. */
  headerRow?: boolean;
  /** A missing preference follows the size of the SQL result. */
  scrollable?: boolean;
  filters?: Array<{
    columnId: string;
    includeNull?: true;
    op:
      | "contains"
      | "eq"
      | "neq"
      | "gt"
      | "gte"
      | "lt"
      | "lte"
      | "isNull"
      | "notNull";
    value?: string;
  }>;
  sort?: SortOrder<GridSortKey>;
}
/** Skip layout-only fields while preserving row values with the same names. */
export function visualTableCalculationKey(table: VisualTableSpec) {
  const { formatting, headerRow, scrollable, ...data } = table;
  return JSON.stringify({
    ...data,
    columns: table.columns.map(({ width, autoName, ...column }) => column),
  });
}
export interface VisualTableResult {
  columns: VisualTableColumn[];
  rows: VisualTableRow[];
  summaries: Record<string, VisualTableScalar>;
  ranges?: Record<string, { min: string; max: string }>;
  sourceRowCount: number;
  totalRowCount: number;
  offset: number;
  limit: number;
  sql: string;
  parameters: VisualTableScalar[];
  elapsedMs: number;
}
export const VISUAL_TABLE_VALUE_UNSUPPORTED = "VISUAL_TABLE_VALUE_UNSUPPORTED";
export const VISUAL_TABLE_LIMITS = {
  columns: 100,
  manualRows: 1000,
  edits: 10000,
  filters: 20,
  formulaLength: visualFormulaLengthLimit,
  cellLength: 10000,
  specBytes: 1024 * 1024,
  sourceRows: 50000,
  sourceBytes: 20 * 1024 * 1024,
  sourceCells: 1000000,
  pageSize: 500,
  maxPageSize: 2000,
} as const;
const id = z.string().min(1).max(200);
const scalar = z.union([
  z.string().max(VISUAL_TABLE_LIMITS.cellLength),
  z.number().finite(),
  z.boolean(),
  z.null(),
]);
export function isVisualTableNumeric(value: VisualTableScalar): boolean {
  if (value === null) return true;
  if (typeof value === "number")
    return (
      Number.isFinite(value) &&
      (!Number.isInteger(value) || Number.isSafeInteger(value))
    );
  return (
    typeof value === "string" &&
    /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value.trim())
  );
}

/** Undefined means an incompatible cell, distinct from a blank or false. */
export function visualTableBoolean(value: unknown): boolean | null | undefined {
  if (value === null || typeof value === "boolean") return value;
  if (value === 0 || value === 1) return value === 1;
  if (typeof value !== "string") return;
  const text = value.trim().toLowerCase().replace(",", ".");
  if (!text) return null;
  if (["true", "да", "1"].includes(text)) return true;
  if (["false", "нет", "0"].includes(text)) return false;
  // Numeric cells can store exact decimal strings. Don't round near-one
  // values to one or underflow a tiny nonzero exponent to zero.
  if (!isVisualTableNumeric(text)) return;
  if (!/[1-9]/.test(text.split("e", 1)[0])) return false;
  if (new Decimal(text).eq(1)) return true;
}

// Normalize the parsed copy before checking the entire candidate. Reject
// incompatible values in accepts() without changing the original table.
function normalizeBooleanCells(table: VisualTableSpec) {
  const flags = new Set(
    table.columns
      .filter((column) => column.type === "boolean")
      .map((column) => column.id),
  );
  if (!flags.size) return table;
  for (const row of table.rows ?? []) {
    for (const [id, value] of Object.entries(row.values)) {
      if (!flags.has(id)) continue;
      const parsed = visualTableBoolean(value);
      if (parsed !== undefined) row.values[id] = parsed;
    }
  }
  for (const edit of table.edits) {
    if (!flags.has(edit.columnId)) continue;
    const parsed = visualTableBoolean(edit.value);
    if (parsed !== undefined) edit.value = parsed;
  }
  for (const filter of table.filters ?? []) {
    if (!flags.has(filter.columnId) || filter.value === undefined) continue;
    const parsed = visualTableBoolean(filter.value);
    if (typeof parsed === "boolean") filter.value = String(parsed);
  }
  return table;
}

function accepts(column: VisualTableColumn, value: VisualTableScalar) {
  return (
    value === null ||
    (column.type === "number"
      ? isVisualTableNumeric(value)
      : column.type === "boolean"
        ? typeof value === "boolean"
        : typeof value === "string")
  );
}
function isSnapshotRow(table: VisualTableSpec, rowId: string): boolean {
  if (!table.sourceResultSetId) return false;
  const prefix = table.sourceResultSetId + ":";
  return rowId.startsWith(prefix) && /^(?:0|[1-9]\d*)$/.test(rowId.slice(prefix.length));
}
/** Removed fields and rows may leave local styles behind. A new SQL result
 * has its own row IDs, even if some row positions happen to match. */
function normalizeTableReferences(table: VisualTableSpec) {
  // Sorting also restores the original tie-breaker, even after clearing sort.
  if (table.sort) delete table.rowOrder;
  if (!table.rowOrder && !table.formatting) return table;
  const rows = new Set(table.rows?.map((row) => row.id));
  if (table.rowOrder)
    table.rowOrder = table.rowOrder.filter(key => typeof key === "number" || rows.has(key));
  if (!table.formatting) return table;
  const columns = new Set(table.columns.map((column) => column.id));
  table.formatting = table.formatting.filter(({ target }) =>
    (!("columnId" in target) || columns.has(target.columnId)) &&
    (!("rowId" in target) || rows.has(target.rowId) || isSnapshotRow(table, target.rowId)),
  );
  if (!table.formatting.length) delete table.formatting;
  return table;
}
export function isVisualTableSourceCell(
  table: VisualTableSpec,
  rowId: string,
  columnId: string,
): boolean {
  return (
    isSnapshotRow(table, rowId) &&
    Boolean(
      table.columns.find((column) => column.id === columnId)?.sourceColumnId,
    )
  );
}
export function canEditVisualTableCell(
  table: VisualTableSpec,
  rowId: string,
  columnId: string,
): boolean {
  return (
    table.columns.some((column) => column.id === columnId) &&
    (isSnapshotRow(table, rowId) ||
      Boolean(table.rows?.some((row) => row.id === rowId)))
  );
}
const gridSortKey = z.strictObject({
  columnId: id,
  direction: z.enum(["asc", "desc"]),
  semanticType: z.literal("date").optional(),
});
const visualTableFields = z
  .object({
    version: z.literal(1),
    sourceResultSetId: z.uuid().optional(),
    sourceSchema: z.string().min(1).max(100000).optional(),
    columns: z
      .array(
        z
          .object({
            id,
            name: z.string().trim().min(1).max(200),
            autoName: z.boolean().optional(),
            type: z.enum(["text", "number", "boolean"]),
            sourceColumnId: id.optional(),
            formula: z
              .string()
              .max(VISUAL_TABLE_LIMITS.formulaLength)
              .optional(),
            summary: z
              .enum(["none", "sum", "avg", "min", "max", "count"])
              .optional(),
            width: z
              .number()
              .int()
              .min(tableColumnWidths.visual.min)
              .max(tableColumnWidths.visual.max)
              .optional(),
          })
          .strict(),
      )
      .min(1)
      .max(VISUAL_TABLE_LIMITS.columns),
    rows: z
      .array(
        z.strictObject({
          id,
          values: z.record(id, scalar),
          beforeSourceIndex: z
            .number()
            .int()
            .nonnegative()
            .lt(VISUAL_TABLE_LIMITS.sourceRows)
            .optional(),
        }),
      )
      .max(VISUAL_TABLE_LIMITS.manualRows)
      .optional(),
    rowOrder: z.array(z.union([
      z.number().int().nonnegative().lt(VISUAL_TABLE_LIMITS.sourceRows),
      id,
    ])).max(VISUAL_TABLE_LIMITS.sourceRows + VISUAL_TABLE_LIMITS.manualRows).optional(),
    edits: z
      .array(z.object({ rowId: id, columnId: id, value: scalar }).strict())
      .max(VISUAL_TABLE_LIMITS.edits),
    formatting: z.array(tableFormatRuleSchema).max(tableFormatLimit).optional(),
    headerRow: z.boolean().optional(),
    scrollable: z.boolean().optional(),
    filters: z
      .array(
        z
          .object({
            columnId: id,
            includeNull: z.literal(true).optional(),
            op: z.enum([
              "contains",
              "eq",
              "neq",
              "gt",
              "gte",
              "lt",
              "lte",
              "isNull",
              "notNull",
            ]),
            value: z.string().max(VISUAL_TABLE_LIMITS.cellLength).optional(),
          })
          .strict(),
      )
      .max(VISUAL_TABLE_LIMITS.filters)
      .optional(),
    sort: gridSortKey
      .extend({ thenBy: z.array(gridSortKey).min(1).max(VISUAL_TABLE_LIMITS.columns - 1).optional() })
      .refine(uniqueSortColumns, "Столбцы сортировки не должны повторяться.")
      .optional(),
  })
  .strict();

// Linked views own presentation and query settings only. Rows, formulas and
// cell overrides always come from the single source sheet.
export const linkedGridLayoutSchema = visualTableFields
  .pick({ sort: true, filters: true })
  .extend({
    columns: z.array(visualTableFields.shape.columns.element.pick({
      id: true, name: true, width: true, summary: true,
    })).max(VISUAL_TABLE_LIMITS.columns).optional(),
  });
export type LinkedGridLayout = z.infer<typeof linkedGridLayoutSchema>;

export const visualTableSpecSchema: z.ZodType<VisualTableSpec> = visualTableFields
  .overwrite(normalizeBooleanCells)
  .overwrite(normalizeTableReferences)
  .superRefine((table, context) => {
    const fail = (message: string) =>
      context.addIssue({ code: "custom", message });
    const columns = new Map(table.columns.map((c) => [c.id, c]));
    if (
      columns.size !== table.columns.length ||
      new Set(table.columns.map((c) => c.name.toLocaleLowerCase())).size !==
        table.columns.length
    )
      fail("Идентификаторы и названия столбцов должны быть уникальными.");
    const sourceIds = table.columns.flatMap((c) =>
      c.sourceColumnId ? [c.sourceColumnId] : [],
    );
    if (new Set(sourceIds).size !== sourceIds.length)
      fail("Исходный столбец указан несколько раз.");
    if (
      table.sourceResultSetId
        ? !table.sourceSchema
        : table.sourceSchema !== undefined ||
          sourceIds.length > 0 ||
          table.rows === undefined
    )
      fail("Укажите снимок SQL или собственные строки таблицы.");
    const rows = new Set(table.rows?.map((r) => r.id));
    if (rows.size !== (table.rows?.length ?? 0))
      fail("Идентификаторы строк должны быть уникальными.");
    if (table.rowOrder) {
      // The evaluator also checks against the actual snapshot size.
      const keys = new Set(table.rowOrder);
      const snapshotCount = table.rowOrder.length - rows.size;
      if (
        keys.size !== table.rowOrder.length ||
        (!table.sourceResultSetId && snapshotCount !== 0) ||
        table.rows?.some(({ id }) => !keys.has(id)) ||
        table.rowOrder.some(key => typeof key === "number" && key >= snapshotCount)
      )
        fail("В порядке строк каждая строка таблицы должна встречаться ровно один раз.");
    }
    if (
      table.sourceResultSetId &&
      table.rows?.some((row) =>
        row.id.startsWith(`${table.sourceResultSetId}:`),
      )
    )
      fail(
        "Идентификатор добавленной строки не должен совпадать с пространством строк снимка SQL.",
      );
    for (const row of table.rows ?? []) {
      if (row.beforeSourceIndex !== undefined && !table.sourceResultSetId)
        fail("Позицию относительно снимка можно указать только в таблице SQL.");
      for (const [columnId, value] of Object.entries(row.values)) {
        const column = columns.get(columnId);
        if (!column || !accepts(column, value))
          fail("Неверный столбец или тип значения в строке.");
      }
    }
    const edits = new Set<string>();
    for (const edit of table.edits) {
      const column = columns.get(edit.columnId),
        key = JSON.stringify([edit.rowId, edit.columnId]);
      if (!column || !accepts(column, edit.value))
        fail("Неверный столбец или тип локальной правки.");
      if (!rows.has(edit.rowId) && !isSnapshotRow(table, edit.rowId))
        fail("Правка не принадлежит исходной строке таблицы.");
      if (edits.has(key)) fail("Ячейка изменена несколько раз.");
      edits.add(key);
    }
    for (const filter of table.filters ?? [])
      if (
        !columns.has(filter.columnId) ||
        (!["isNull", "notNull"].includes(filter.op) &&
          filter.value === undefined)
      )
        fail("Неверный фильтр таблицы.");
    if (sortKeys(table.sort).some(key => !columns.has(key.columnId)))
      fail("Столбец сортировки не найден.");
    for (const column of table.columns)
      if (
        column.type !== "number" &&
        ["sum", "avg"].includes(column.summary ?? "")
      )
        fail("Сумма и среднее доступны числовым столбцам.");
    if (
      new TextEncoder().encode(JSON.stringify(table)).byteLength >
      VISUAL_TABLE_LIMITS.specBytes
    )
      fail("Настройки и локальные правки таблицы превышают 1 MiB.");
  });
// Earlier servers sometimes returned ZodError.message as a string over HTTP.
// Restrict conversion to the issue format so database and network diagnostics survive.
const serializedIssues = z
  .array(
    z.object({
      code: z.enum([
        "invalid_type",
        "too_big",
        "too_small",
        "invalid_format",
        "not_multiple_of",
        "unrecognized_keys",
        "invalid_union",
        "invalid_key",
        "invalid_element",
        "invalid_value",
        "custom",
      ]),
      path: z.array(z.union([z.string(), z.number().int()])),
      message: z.string(),
    }),
  )
  .nonempty();

export function visualTableErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  let issue: { code: string; path: PropertyKey[]; message: string } | undefined;
  if (error instanceof z.ZodError) issue = error.issues[0];
  else {
    if (!message.trimStart().startsWith("[")) return message;
    try {
      const parsed = serializedIssues.safeParse(JSON.parse(message));
      if (!parsed.success) return message;
      issue = parsed.data[0];
    } catch {
      return message;
    }
  }
  if (issue?.code === "custom") return issue.message;
  switch (issue?.path.at(-1)) {
    case "width":
      return `Ширина столбца должна быть целым числом от ${tableColumnWidths.visual.min} до ${tableColumnWidths.visual.max} пикселей.`;
    case "formula":
      return "Сократите формулу до 2 000 символов.";
    case "name":
      return "Введите название столбца длиной от 1 до 200 символов.";
    case "value":
      return "Проверьте тип и длину введённого значения.";
    default:
      return "Проверьте параметры таблицы.";
  }
}

export function visualTableSourceSchema(columns: Column[]): string {
  return JSON.stringify(columns.map((c) => [c.id, c.name, c.type]));
}
export function visualTableCaption(table: VisualTableSpec, column: VisualTableColumn) {
  return table.headerRow === false && !table.sourceResultSetId && column.autoName
    ? ""
    : column.name;
}

function availableColumnName(names: Set<string>, position: number, previous?: string) {
  // Reuse a cleared positional name in its own slot. When that slot is
  // occupied, don't silently turn the old explicit title into a fallback.
  let index = position;
  while (names.has(`столбец ${index}`) || (index !== position && previous === `столбец ${index}`)) index++;
  return `Столбец ${index}`;
}

export function nextColumnName(table: VisualTableSpec, index = table.columns.length + 1) {
  return availableColumnName(new Set(table.columns.map(column => column.name.toLocaleLowerCase())), index);
}

export function visualTableColumnPlaceholder(table: VisualTableSpec, column: VisualTableColumn) {
  if (column.sourceColumnId) return;
  if (column.autoName) return column.name;
  const index = table.columns.findIndex(item => item.id === column.id);
  const others = table.columns.filter(item => item.id !== column.id);
  return availableColumnName(new Set(others.map(c => c.name.toLocaleLowerCase())), index + 1, column.name.toLocaleLowerCase());
}

/** Free all cleared names before allocating replacements, including when
 * someone explicitly named a column after its own placeholder. */
export function resetVisualTableColumnNames(table: VisualTableSpec, ids: ReadonlySet<string>) {
  const columns = table.columns.map(column =>
    ids.has(column.id) && !column.autoName && !column.sourceColumnId
      ? { ...column, name: "", autoName: true }
      : column,
  );
  if (columns.every((column, i) => column === table.columns[i])) return table.columns;
  const used = new Set(columns.map(column => column.name.toLocaleLowerCase()));
  for (const [index, column] of columns.entries()) {
    const previous = table.columns[index];
    if (column === previous) continue;
    column.name = availableColumnName(used, index + 1, previous.name.toLocaleLowerCase());
    used.add(column.name.toLocaleLowerCase());
  }
  return rebindVisualTableColumns(table.columns, columns);
}

export function createEmptyVisualTable(): VisualTableSpec {
  const columns: VisualTableColumn[] = Array.from({ length: 3 }, (_, i) => ({
    id: crypto.randomUUID(),
    name: `Столбец ${i + 1}`,
    autoName: true,
    type: "text",
  }));
  return {
    version: 1,
    headerRow: false,
    columns,
    // The editable caption row and two data rows form a blank 3 × 3 grid.
    rows: Array.from({ length: 2 }, () => ({
      id: crypto.randomUUID(),
      values: {},
    })),
    edits: [],
  };
}
export function createResultVisualTable(result: Pick<ResultSet, "id" | "columns">): VisualTableSpec {
  const names = new Set<string>();
  const columns = result.columns.map((column): VisualTableColumn => {
    let name = column.name.trim() || "Столбец",
      suffix = 2;
    while (names.has(name.toLocaleLowerCase()))
      name = `${column.name} (${suffix++})`;
    names.add(name.toLocaleLowerCase());
    return {
      id: column.id,
      sourceColumnId: column.id,
      name,
      type: isNumericColumn(column)
        ? "number"
        : /^(?:(?:Nullable|LowCardinality)\(\s*)*(?:Bool|Boolean)(?:\)|$)/i.test(
              column.type,
            )
          ? "boolean"
          : "text",
    };
  });
  return visualTableSpecSchema.parse({
    version: 1,
    sourceResultSetId: result.id,
    sourceSchema: visualTableSourceSchema(result.columns),
    columns,
    edits: [],
  });
}

/** Stable sort preserves the authored order of rows sharing a gap. */
export function orderedManualRows(table: VisualTableSpec) {
  const rows = [...(table.rows ?? [])];
  if (table.sourceResultSetId)
    rows.sort(
      (a, b) =>
        (a.beforeSourceIndex ?? VISUAL_TABLE_LIMITS.sourceRows) -
        (b.beforeSourceIndex ?? VISUAL_TABLE_LIMITS.sourceRows),
    );
  return rows;
}

/** Merge orderedManualRows with the original snapshot, without copying its cells. */
export function* originalVisualTableRowOrder(
  rows: readonly VisualTableRow[],
  snapshotCount: number,
) {
  let source = 0;
  for (const row of rows) {
    while (source < (row.beforeSourceIndex ?? snapshotCount)) yield source++;
    yield row.id;
  }
  while (source < snapshotCount) yield source++;
}

function rowKey(table: VisualTableSpec, id: string) {
  return isSnapshotRow(table, id)
    ? Number(id.slice(table.sourceResultSetId!.length + 1))
    : id;
}

function checkedSnapshotCount(
  table: VisualTableSpec,
  sourceRowCount: number,
) {
  const snapshotCount = sourceRowCount - (table.rows?.length ?? 0);
  if (
    !Number.isSafeInteger(snapshotCount) ||
    snapshotCount < 0 ||
    snapshotCount > VISUAL_TABLE_LIMITS.sourceRows ||
    (!table.sourceResultSetId && snapshotCount !== 0) ||
    (table.rowOrder && table.rowOrder.length !== sourceRowCount) ||
    table.rows?.some(
      ({ beforeSourceIndex }) =>
        beforeSourceIndex !== undefined && beforeSourceIndex >= snapshotCount,
    )
  )
    throw new Error("Обновите таблицу перед изменением строк.");
  return snapshotCount;
}

/** Reorder by stable IDs against the complete data, even when some rows are filtered out. */
export function moveVisualTableRow(
  table: VisualTableSpec,
  sourceRowCount: number,
  fromId: string,
  toId: string,
  side: "before" | "after",
): VisualTableSpec {
  if (table.sort || fromId === toId) return table;
  const snapshotCount = checkedSnapshotCount(table, sourceRowCount);
  const original = [...originalVisualTableRowOrder(orderedManualRows(table), snapshotCount)];
  const order = table.rowOrder ?? original;
  const from = order.indexOf(rowKey(table, fromId));
  const to = order.indexOf(rowKey(table, toId));
  if (from < 0 || to < 0) throw new Error("Строка не найдена.");
  const destination = to + Number(side === "after") - Number(from < to);
  if (from === destination) return table;
  const rowOrder = order.slice();
  const [moved] = rowOrder.splice(from, 1);
  rowOrder.splice(destination, 0, moved);
  const next: VisualTableSpec = { ...table, rowOrder };
  if (rowOrder.every((key, index) => key === original[index])) delete next.rowOrder;
  return next;
}

/** Both the input count and the returned index refer to the unfiltered,
 * unsorted table, including manual rows. Snapshot rows keep their original IDs. */
export function insertVisualTableRow(
  table: VisualTableSpec,
  id: string,
  sourceRowCount: number,
  anchor?: { rowId: string; side: "before" | "after" },
): { table: VisualTableSpec; index: number } {
  const rows = orderedManualRows(table);
  const snapshotCount = checkedSnapshotCount(table, sourceRowCount);

  let gap = snapshotCount;
  let position = rows.length;
  if (anchor) {
    const after = anchor.side === "after";
    const key = rowKey(table, anchor.rowId);
    if (typeof key === "number") {
      const sourceIndex = key;
      if (sourceIndex >= snapshotCount) throw new Error("Строка не найдена.");
      gap = sourceIndex + Number(after);
      // Insert against the chosen SQL neighbour, even if its gap is occupied.
      position = 0;
      while ((rows[position]?.beforeSourceIndex ?? snapshotCount) <= sourceIndex)
        position++;
    } else {
      const index = rows.findIndex((row) => row.id === anchor.rowId);
      if (index < 0) throw new Error("Строка не найдена.");
      gap = rows[index].beforeSourceIndex ?? snapshotCount;
      position = index + Number(after);
    }
  }
  rows.splice(position, 0, {
    id,
    values: {},
    ...(gap < snapshotCount && { beforeSourceIndex: gap }),
  });
  const next = { ...table, rows };
  let index = gap + position;
  if (table.rowOrder) {
    // Keep both the original insertion point (after sorting) and the displayed one.
    if (anchor) {
      const at = table.rowOrder.indexOf(rowKey(table, anchor.rowId));
      if (at < 0) throw new Error("Строка не найдена.");
      index = at + Number(anchor.side === "after");
    }
    next.rowOrder = table.rowOrder.slice();
    next.rowOrder.splice(index, 0, id);
  }
  return { table: visualTableSpecSchema.parse(next), index };
}

/** Rebind saved expressions together, so even a swap of two names is atomic.
 * The interactive editor offers the original names while editing a draft.
 * Expressions added programmatically are written for the resulting schema. */
export function rebindVisualTableColumns(
  before: VisualTableColumn[],
  after: VisualTableColumn[],
  draftId?: string,
): VisualTableColumn[] {
  const previous = new Map(before.map((column) => [column.id, column]));
  if (
    before.length === after.length &&
    after.every((column) => previous.get(column.id)?.name === column.name)
  )
    return after;
  return after.map((column) => {
    const original = previous.get(column.id);
    if (original?.autoName && column.autoName && original.name !== column.name) {
      column = { ...column };
      delete column.autoName;
    }
    if (
      !column.formula ||
      (column.id !== draftId &&
        original?.formula !== column.formula)
    )
      return column;
    const formula = rebindVisualFormulaReferences(
      column.formula,
      before,
      after,
    );
    return formula === column.formula ? column : { ...column, formula };
  });
}
export function renameVisualTableColumn(
  table: VisualTableSpec,
  id: string,
  name: string,
): VisualTableSpec {
  const index = table.columns.findIndex(c => c.id === id);
  if (index < 0) throw new Error("Столбец не найден.");
  if (!name.trim()) {
    const columns = resetVisualTableColumnNames(table, new Set([id]));
    return columns === table.columns ? table : visualTableSpecSchema.parse({ ...table, columns });
  }
  const columns = [...table.columns];
  const column = { ...columns[index], name: name.trim() };
  delete column.autoName;
  columns[index] = column;
  return visualTableSpecSchema.parse({
    ...table,
    columns: rebindVisualTableColumns(table.columns, columns),
  });
}
export function setVisualTableCell(
  table: VisualTableSpec,
  rowId: string,
  columnId: string,
  value: VisualTableScalar,
): VisualTableSpec {
  if (!canEditVisualTableCell(table, rowId, columnId))
    throw new Error("Строка или столбец таблицы не найдены.");
  return visualTableSpecSchema.parse({
    ...table,
    edits: [
      ...table.edits.filter(
        (e) => e.rowId !== rowId || e.columnId !== columnId,
      ),
      { rowId, columnId, value },
    ],
  });
}
