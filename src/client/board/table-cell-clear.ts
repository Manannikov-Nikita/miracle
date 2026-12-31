import {
  resetVisualTableColumnNames,
  VISUAL_TABLE_LIMITS,
  visualTableSpecSchema,
  type VisualTableRow,
  type VisualTableSpec,
} from "../../shared/visual-table";
import type { TableCellRange } from "../../shared/visual-table-format";
import type { TableSpec } from "../../shared/tableTypes";
import type { TableMenuAxes } from "./table-cell-selection";
import { tableCellValues } from "./table-cell-values";

const empty = (value: unknown) => value == null || value === "";

/** A drag or Shift+Alt selection stays a rectangle for formatting and copy.
 * For deletion, a rectangle spanning a complete axis acts like its grip. */
export function completeRangeAxes(
  spec: VisualTableSpec,
  range: TableCellRange,
  layout?: TableSpec,
  sourceRowCount?: number,
): TableMenuAxes | undefined {
  const { rowIds, columnIds, includeHeader } = range;
  if (includeHeader && spec.headerRow !== false) return;
  // The caller has already checked that both ID lists are contiguous and visible.
  const visibleWidth = spec.columns.filter(c => !layout?.columns?.[c.id]?.hidden).length;
  if (columnIds.length === visibleWidth) {
    if (spec.sourceResultSetId) {
      const manual = new Set(spec.rows?.map(row => row.id));
      if (includeHeader || rowIds.some(id => !manual.has(id))) return;
    }
    return { rowIds, firstRow: includeHeader };
  }
  // A page, filtered subset or slide alone cannot imply a whole column.
  const total = spec.sourceResultSetId ? sourceRowCount : spec.rows?.length;
  if (rowIds.length !== total || (spec.headerRow === false && !includeHeader)) return;
  if (spec.columns.some(c => c.sourceColumnId && columnIds.includes(c.id))) return;
  return { columnIds };
}

/** Clear the displayed rectangle as one edit, including offscreen cells. */
export function clearTableCells(
  spec: VisualTableSpec,
  range: TableCellRange,
  displayedRows: readonly VisualTableRow[],
  cells = tableCellValues(spec),
): VisualTableSpec {
  const rowIds = new Set(range.rowIds);
  const columnIds = new Set(range.columnIds);
  const columns = range.includeHeader && (spec.headerRow !== false || !spec.sourceResultSetId)
    ? resetVisualTableColumnNames(spec, columnIds)
    : spec.columns;
  let changed = columns !== spec.columns;

  const edits = spec.edits.slice();
  for (const row of displayedRows) {
    if (!rowIds.has(row.id)) continue;
    for (const columnId of columnIds) {
      if (empty(cells.value(row, columnId))) continue;
      const index = cells.editIndex(row.id, columnId) ?? edits.length;
      if (index >= VISUAL_TABLE_LIMITS.edits)
        throw new Error("Слишком много локальных правок. Выберите меньший диапазон.");
      edits[index] = { rowId: row.id, columnId, value: null };
      changed = true;
    }
  }
  return changed ? visualTableSpecSchema.parse({ ...spec, columns, edits }) : spec;
}

/** Returning the original spec permits structural deletion on this keypress.
 * A changed spec clears the whole selection, keeping even its empty axes. */
export function clearTableAxes(
  spec: VisualTableSpec,
  axes: TableMenuAxes,
  page: readonly VisualTableRow[],
  layout?: TableSpec,
  sourceRowCount?: number,
): VisualTableSpec {
  const columns = axes.columnIds;
  const rowIds = columns ? page.map(row => row.id) : axes.rowIds ?? [];
  const columnIds = columns ?? spec.columns.filter(c => !layout?.columns?.[c.id]?.hidden).map(c => c.id);
  const includeHeader = columns ? spec.headerRow === false : axes.firstRow;
  const rows = new Set(rowIds);
  const fields = new Set(columnIds);
  if (columns) {
    if (spec.columns.some(c => fields.has(c.id) && c.sourceColumnId))
      throw new Error("Исходный столбец SQL можно только скрыть.");
  } else {
    if (includeHeader && spec.headerRow !== false) {
      if (rows.size) throw new Error("Строку заголовков удалить нельзя.");
      return clearTableCells(spec, { kind: "range", rowIds, columnIds, includeHeader }, page);
    }
    if ((spec.rows?.filter(row => rows.has(row.id)).length ?? 0) !== rows.size)
      throw new Error(spec.sourceResultSetId ? "Исходные строки SQL удалить нельзя." : "Выделенные строки больше недоступны.");
  }

  const cells = tableCellValues(spec);
  const next = clearTableCells(spec, { kind: "range", rowIds, columnIds, includeHeader }, page, cells);
  if (next !== spec) return next;

  // The rectangle can be empty on screen while deleting its axes would
  // discard data outside the current page, slide, filter or visible fields.
  if (columns) {
    if (page.length < (sourceRowCount ?? 0) && spec.columns.some(c => fields.has(c.id) && c.formula))
      throw new Error("За пределами видимых строк могут быть результаты формул.");
    if (spec.edits.some(e => !rows.has(e.rowId) && fields.has(e.columnId) && !empty(e.value)) ||
        spec.rows?.some(row => !rows.has(row.id) && columns.some(id => !empty(cells.value(row, id)))))
      throw new Error("В столбцах есть данные за пределами видимых строк.");
  } else {
    const hidden = spec.columns.filter(c => !fields.has(c.id));
    if ((includeHeader && hidden.some(c => !c.autoName)) ||
        page.some(row => rows.has(row.id) && hidden.some(c => !empty(cells.value(row, c.id)))))
      throw new Error("В скрытых столбцах есть данные. Покажите их перед удалением строки.");
  }
  return spec;
}
