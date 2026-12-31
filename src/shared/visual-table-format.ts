import { z } from "zod";
import { textStyleSchema } from "./text-style.js";
import type { VisualTableSpec } from "./visual-table.js";

function formatTarget(limit: number) {
  const id = z.string().min(1).max(limit);
  return z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("table") }),
    z.strictObject({ kind: z.literal("row"), rowId: id }),
    z.strictObject({ kind: z.literal("column"), columnId: id }),
    z.strictObject({ kind: z.literal("cell"), rowId: id, columnId: id }),
    z.strictObject({ kind: z.literal("header") }),
    z.strictObject({ kind: z.literal("headerCell"), columnId: id }),
  ]);
}
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const style = z.strictObject({
  textColor: color.optional(),
  background: color.optional(),
  fontSize: textStyleSchema.shape.fontSize,
  fontFamily: textStyleSchema.shape.fontFamily,
  lineHeight: textStyleSchema.shape.lineHeight,
  bold: textStyleSchema.shape.bold,
  italic: textStyleSchema.shape.italic,
  underline: textStyleSchema.shape.underline,
  textAlign: textStyleSchema.shape.textAlign,
  verticalAlign: textStyleSchema.shape.verticalAlign,
});
const properties = style.keyof().options;
export const tableFormatLimit = 10000;
const limitMessage = "Слишком много правил оформления. Выберите меньший диапазон или оформите целые строки и столбцы за ручки.";
export const tableFormatRuleSchema = z.strictObject({
  target: formatTarget(200),
  style: style.refine((value) => properties.some((key) => value[key] !== undefined)),
});
// A pivot uses the typed group key for rows and generated column IDs.
export const outputFormatRuleSchema = tableFormatRuleSchema.extend({ target: formatTarget(10000) });

export type TableFormatTarget = z.infer<typeof tableFormatRuleSchema>["target"];
export type TableFormatStyle = z.infer<typeof style>;
export type TableFormatRule = z.infer<typeof tableFormatRuleSchema>;
/** Ranges are transient. Persist only the individual targets by stable ID. */
export type TableCellRange = { kind: "range"; rowIds: string[]; columnIds: string[]; includeHeader?: boolean };
export type TableAxisRange =
  | { kind: "rows"; rowIds: string[]; includeHeader?: boolean }
  | { kind: "columns"; columnIds: string[] };
export type TableFormatSelection = TableFormatTarget | TableCellRange | TableAxisRange;
type Cell = Extract<TableFormatTarget, { kind: "cell" | "headerCell" }>;
type Axis = Exclude<TableFormatTarget, Cell>;

// Column names have no row ID, matching createTableFormatLookup.
function rangeRows(range: TableCellRange | Extract<TableAxisRange, { kind: "rows" }>) {
  return range.includeHeader ? [undefined, ...range.rowIds] : range.rowIds;
}

function cellAt(rowId: string | undefined, columnId: string): Cell {
  return rowId === undefined ? { kind: "headerCell", columnId } : { kind: "cell", rowId, columnId };
}

const cellRow = (cell: Cell) => cell.kind === "cell" ? cell.rowId : undefined;

function selectedCells(target: TableCellRange | Cell) {
  const rows = new Set(target.kind === "range" ? rangeRows(target) : [cellRow(target)]);
  const columns = new Set(target.kind === "range" ? target.columnIds : [target.columnId]);
  const includes = (cell: TableFormatTarget): cell is Cell =>
    (cell.kind === "cell" || cell.kind === "headerCell") && rows.has(cellRow(cell)) && columns.has(cell.columnId);
  return { rows, columns, includes };
}

function sameTarget(a: TableFormatTarget, b: TableFormatTarget) {
  return (
    a.kind === b.kind &&
    (!("rowId" in a) || ("rowId" in b && a.rowId === b.rowId)) &&
    (!("columnId" in a) || ("columnId" in b && a.columnId === b.columnId))
  );
}

function selectedAxes(selection: TableAxisRange | Axis) {
  if (selection.kind === "rows") {
    const ids = new Set(rangeRows(selection));
    return {
      size: ids.size,
      includes: (target: TableFormatTarget) => target.kind === "row"
        ? ids.has(target.rowId) : target.kind === "header" && ids.has(undefined),
      *targets(): Iterable<Axis> {
        for (const rowId of ids) yield rowId === undefined ? { kind: "header" } : { kind: "row", rowId };
      },
    };
  }
  if (selection.kind === "columns") {
    const ids = new Set(selection.columnIds);
    return {
      size: ids.size,
      includes: (target: TableFormatTarget) => target.kind === "column" && ids.has(target.columnId),
      *targets(): Iterable<Axis> {
        for (const columnId of ids) yield { kind: "column", columnId };
      },
    };
  }
  return {
    size: 1,
    includes: (target: TableFormatTarget) => sameTarget(target, selection),
    targets: () => [selection],
  };
}

export function hasTableFormatting(
  formatting: VisualTableSpec["formatting"],
  target: TableFormatSelection,
) {
  if (!formatting?.length) return false;
  const { includes } = target.kind === "range" || target.kind === "cell" || target.kind === "headerCell"
    ? selectedCells(target) : selectedAxes(target);
  return formatting.some((rule) => includes(rule.target));
}

/** Cell overrides always take precedence over the axes. Accumulate only
 * explicit properties, so changing one field never freezes inherited styles. */
function patchCells(
  rules: TableFormatRule[],
  selection: TableCellRange | Cell,
  patch: TableFormatStyle | null,
) {
  const { rows, columns, includes } = selectedCells(selection);
  const previous = new Map<string | undefined, Map<string, TableFormatStyle>>();
  const result = rules.filter(({ target, style }) => {
    if (!includes(target)) return true;
    if (patch) {
      const rowId = cellRow(target);
      const row = previous.get(rowId) ?? new Map<string, TableFormatStyle>();
      row.set(target.columnId, { ...row.get(target.columnId), ...style });
      previous.set(rowId, row);
    }
    return false;
  });
  if (!patch) return result;
  const writes = properties.some(key => patch[key] !== undefined);
  // Every selected cell would need its own rule. Reject before allocating
  // the entire rectangle. Resetting properties only visits existing rules.
  if (writes && result.length + rows.size * columns.size > tableFormatLimit)
    throw new Error(limitMessage);
  for (const rowId of rows) {
    const row = previous.get(rowId);
    const changedColumns = writes ? columns : row?.keys();
    if (!changedColumns) continue;
    for (const columnId of changedColumns) {
      const style = { ...row?.get(columnId), ...patch };
      for (const key of properties) if (style[key] === undefined) delete style[key];
      if (Object.keys(style).length)
        result.push({ target: cellAt(rowId, columnId), style });
    }
  }
  return result;
}

/** Keep only the last write to each property of a target. The order of the
 * remaining writes matters where a row crosses a column. */
export function patchTableFormatting<T extends { formatting?: TableFormatRule[] }>(
  spec: T,
  target: TableFormatSelection,
  patch: TableFormatStyle | null,
): T {
  const formatting = target.kind === "range" || target.kind === "cell" || target.kind === "headerCell"
    ? patchCells(spec.formatting ?? [], target, patch)
    : patchAxes(spec.formatting ?? [], target, patch);
  if (formatting.length > tableFormatLimit) throw new Error(limitMessage);
  const next = { ...spec };
  if (formatting.length) next.formatting = formatting;
  else delete next.formatting;
  return next;
}

function patchAxes(
  rules: TableFormatRule[],
  selection: TableAxisRange | Axis,
  patch: TableFormatStyle | null,
) {
  const { includes, targets, size } = selectedAxes(selection);
  const formatting: TableFormatRule[] = [];
  for (const rule of rules) {
    if (!includes(rule.target)) {
      formatting.push(rule);
    } else if (patch) {
      const style = { ...rule.style };
      for (const key of properties) if (Object.hasOwn(patch, key)) delete style[key];
      if (Object.keys(style).length) formatting.push({ target: rule.target, style });
    }
  }
  if (patch) {
    const style = Object.fromEntries(
      Object.entries(patch).filter(([, value]) => value !== undefined),
    );
    if (Object.keys(style).length) {
      if (formatting.length + size > tableFormatLimit) throw new Error(limitMessage);
      for (const target of targets()) formatting.push({ target, style });
    }
  }
  return formatting;
}

interface AxisStyle {
  style: TableFormatStyle;
  order: Partial<Record<keyof TableFormatStyle, number>>;
}

/** Compile once per grid. The table supplies defaults for both axes.
 * A header acts like the row with no ID. Explicit cell properties win. */
export function createTableFormatLookup(formatting: VisualTableSpec["formatting"]) {
  const rows = new Map<string | undefined, AxisStyle>();
  const columns = new Map<string | undefined, AxisStyle>();
  const cells = new Map<string | undefined, Map<string, TableFormatStyle>>();
  const table: TableFormatStyle = {};
  formatting?.forEach(({ target, style }, index) => {
    if (target.kind === "table") {
      Object.assign(table, style);
      return;
    }
    const rowId = "rowId" in target ? target.rowId : undefined;
    if (target.kind === "cell" || target.kind === "headerCell") {
      const row = cells.get(rowId) ?? new Map<string, TableFormatStyle>();
      row.set(target.columnId, { ...row.get(target.columnId), ...style });
      cells.set(rowId, row);
      return;
    }
    const axis = target.kind === "column" ? columns : rows;
    const id = target.kind === "column" ? target.columnId : rowId;
    const entry: AxisStyle = axis.get(id) ?? { style: {}, order: {} };
    Object.assign(entry.style, style);
    for (const key of properties) if (style[key] !== undefined) entry.order[key] = index;
    axis.set(id, entry);
  });
  const hasDefaults = Object.keys(table).length > 0;
  const inherit = (local?: TableFormatStyle) => !local ? table : hasDefaults ? { ...table, ...local } : local;
  return (target: TableFormatTarget): TableFormatStyle => {
    if (target.kind === "table") return table;
    if (target.kind === "column") return inherit(columns.get(target.columnId)?.style);
    const rowId = "rowId" in target ? target.rowId : undefined;
    const row = rows.get(rowId);
    if (target.kind === "header" || target.kind === "row") return inherit(row?.style);
    const column = columns.get(target.columnId);
    const cell = cells.get(rowId)?.get(target.columnId);
    if (!row || !column) {
      const axis = row ?? column;
      if (!axis) return inherit(cell);
      return cell ? { ...table, ...axis.style, ...cell } : inherit(axis.style);
    }
    const result = { ...table, ...column.style };
    for (const key of properties) {
      if ((row.order[key] ?? -1) > (column.order[key] ?? -1))
        Object.assign(result, { [key]: row.style[key] });
    }
    return Object.assign(result, cell);
  };
}

function* rangeTargets(range: TableCellRange | TableAxisRange): Iterable<TableFormatTarget> {
  if (range.kind !== "range") {
    yield* selectedAxes(range).targets();
    return;
  }
  for (const rowId of rangeRows(range)) {
    for (const columnId of range.columnIds) yield cellAt(rowId, columnId);
  }
}

/** Mixed properties are unset in the toolbar. Toggling a mixed mark enables it. */
export function commonRangeStyle(
  range: TableCellRange | TableAxisRange,
  lookup: ReturnType<typeof createTableFormatLookup>,
  defaults: TableFormatStyle = {},
): TableFormatStyle {
  let common: TableFormatStyle | undefined;
  let keys: (keyof TableFormatStyle)[] = [];
  for (const target of rangeTargets(range)) {
    const local = lookup(target);
    if (!common) {
      common = { ...defaults, ...local };
      keys = Object.keys(common) as (keyof TableFormatStyle)[];
    } else {
      for (let i = keys.length - 1; i >= 0; i--) {
        const key = keys[i];
        if ((local[key] ?? defaults[key]) === common[key]) continue;
        delete common[key];
        keys.splice(i, 1);
      }
    }
    if (!keys.length) return {};
  }
  return common ?? {};
}
