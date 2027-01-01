import type { TableSpec } from "../../shared/tableTypes";
import {
  nextColumnName,
  rebindVisualTableColumns,
  VISUAL_TABLE_LIMITS,
  visualTableSpecSchema,
  type VisualTableResult,
  type VisualTableRow,
  type VisualTableScalar,
  type VisualTableSpec,
} from "../../shared/visual-table";
import { parseSqlTableCell } from "../../shared/visual-table-cells";
import type { Cell } from "./table-cell-selection";
import { tableCellValues } from "./table-cell-values";
import { pasteTableCaptions } from "./table-paste-captions";
import { extendVisualTablePage } from "./useVisualTableEvaluation";

/** Resolve the existing part of the destination before changing any values.
 * The last row on a page need not be the last row of the table. */
export async function tablePasteRows(
  spec: VisualTableSpec,
  anchor: Cell,
  height: number,
  page: VisualTableResult | undefined,
  signal: AbortSignal,
): Promise<string[]> {
  const first = anchor.kind === "headerCell";
  if (first && (spec.sourceResultSetId || spec.headerRow !== false))
    throw new Error("Выберите ячейку в строке данных.");
  const count = height - Number(first);
  if (!count) return [];
  const missing = "Строки таблицы изменились. Выберите ячейку заново.";
  if (!spec.sourceResultSetId && !spec.filters?.length && !spec.sort) {
    // Include rows appended since the previous evaluation, in drag order.
    const ids = spec.rowOrder?.filter((id): id is string => typeof id === "string")
      ?? spec.rows?.map(row => row.id) ?? [];
    const start = first ? page?.offset ?? 0 : ids.indexOf(anchor.rowId);
    if (start < 0) throw new Error(missing);
    return ids.slice(start, start + count);
  }
  if (!page) throw new Error("Дождитесь загрузки строк таблицы.");
  const start = first ? 0 : page.rows.findIndex(row => row.id === anchor.rowId);
  if (start < 0) throw new Error(missing);
  const end = Math.min(start + count, page.totalRowCount - page.offset);
  if (end <= page.rows.length)
    return page.rows.slice(start, start + count).map(row => row.id);
  const extended = await extendVisualTablePage(spec, undefined, page, end, signal);
  const ids = extended.rows.map(row => row.id);
  if (new Set(ids).size !== ids.length) throw new Error(missing);
  return ids.slice(start);
}

/** Append just the missing axes and validate the entire edit once. */
export function pasteTableRange(
  spec: VisualTableSpec,
  anchor: Cell,
  matrix: readonly string[][],
  existingRows: readonly string[],
  layout?: TableSpec,
) {
  const first = anchor.kind === "headerCell";
  const width = matrix[0].length;
  const visible = spec.columns.filter(c => !layout?.columns?.[c.id]?.hidden);
  const start = visible.findIndex(column => column.id === anchor.columnId);
  if (start < 0) throw new Error("Выберите видимую ячейку.");
  const extraColumns = Math.max(0, start + width - visible.length);
  const extraRows = matrix.length - Number(first) - existingRows.length;
  if (spec.columns.length + extraColumns > VISUAL_TABLE_LIMITS.columns)
    throw new Error(`После вставки в таблице будет больше ${VISUAL_TABLE_LIMITS.columns} столбцов.`);
  if ((spec.rows?.length ?? 0) + extraRows > VISUAL_TABLE_LIMITS.manualRows)
    throw new Error(`После вставки в таблице будет больше ${VISUAL_TABLE_LIMITS.manualRows} ручных строк.`);

  const target = visible.slice(start, start + width);
  const columns = spec.columns.slice();
  for (let i = 0; i < extraColumns; i++) {
    const column = {
      id: crypto.randomUUID(), name: nextColumnName({ ...spec, columns }), type: "text" as const,
      autoName: true,
    };
    columns.push(column);
    target.push(column);
  }
  const columnIds = target.map(c => c.id);
  const next = { ...spec, columns: rebindVisualTableColumns(spec.columns, columns) };
  if (first) next.columns = pasteTableCaptions(next, columnIds, matrix[0]);

  const edits = spec.edits.slice();
  const cells = tableCellValues(spec);
  const added: VisualTableRow[] = [];
  for (let i = Number(first); i < matrix.length; i++) {
    const existing = existingRows[i - Number(first)];
    const row: VisualTableRow = { id: existing ?? crypto.randomUUID(), values: Object.create(null) };
    for (const [j, column] of target.entries()) {
      const raw = matrix[i][j];
      let value: VisualTableScalar;
      try {
        value = parseSqlTableCell(raw === "" ? null : raw, column.type);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        throw new Error(`Строка ${i + 1} вставляемого диапазона, столбец «${column.name}». ${reason}`);
      }
      // Fresh manual rows can store their values directly. SQL and formula
      // results use the same local overrides as ordinary single-cell edits.
      if (!column.formula?.trim()) {
        if (!existing) {
          if (value !== null) row.values[column.id] = value;
          continue;
        }
        // Avoid spending the edit budget on blank padding in sparse ranges.
        if (!spec.sourceResultSetId && (cells.value(row, column.id) ?? null) === value) continue;
      }
      const index = cells.editIndex(row.id, column.id) ?? edits.length;
      if (index >= VISUAL_TABLE_LIMITS.edits)
        throw new Error("Слишком много локальных правок. Выберите меньший диапазон.");
      edits[index] = { rowId: row.id, columnId: column.id, value };
    }
    if (!existing) added.push(row);
  }
  if (added.length) {
    next.rows = [...(spec.rows ?? []), ...added];
    if (spec.rowOrder) next.rowOrder = [...spec.rowOrder, ...added.map(row => row.id)];
  }
  next.edits = edits;
  return visualTableSpecSchema.parse(next);
}
