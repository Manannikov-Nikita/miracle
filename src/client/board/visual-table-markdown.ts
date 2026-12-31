import { tableToMarkdown } from "../../shared/markdown-table";
import {
  VISUAL_TABLE_LIMITS,
  visualTableCaption,
  type VisualTableResult,
  type VisualTableSpec,
} from "../../shared/visual-table";
import { evaluateVisualTable } from "../api";
import type { TableSpec } from "../../shared/tableTypes";
import { formatVisualTableCell } from "./sql-table-model";

export async function visualTableMarkdown(
  table: VisualTableSpec,
  visiblePage: VisualTableResult,
  layout?: TableSpec,
): Promise<string> {
  const visibleColumns = table.columns.filter(
    (column) => !layout?.columns?.[column.id]?.hidden,
  );
  const rows: string[][] = [];
  while (rows.length < visiblePage.totalRowCount) {
    const page =
      rows.length === visiblePage.offset
        ? visiblePage
        : await evaluateVisualTable({
            table,
            offset: rows.length,
            limit: VISUAL_TABLE_LIMITS.maxPageSize,
          });
    if (!page.rows.length || page.offset !== rows.length)
      throw new Error("Не удалось получить все строки таблицы.");
    for (const row of page.rows) {
      rows.push(
        visibleColumns.map((column) =>
          formatVisualTableCell(
            row.values[column.id] ?? null,
            column,
            layout?.columns?.[column.id],
          ),
        ),
      );
    }
  }
  return tableToMarkdown(
    visibleColumns.map((column) => visualTableCaption(table, column)),
    rows,
  );
}
