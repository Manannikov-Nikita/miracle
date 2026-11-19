import { tableToMarkdown } from "../../shared/markdown-table";
import {
  VISUAL_TABLE_LIMITS,
  type VisualTableResult,
  type VisualTableSpec,
} from "../../shared/visual-table";
import { evaluateVisualTable } from "../api";
import { formatSqlTableCell } from "./sql-table-model";

export async function visualTableMarkdown(
  table: VisualTableSpec,
  visiblePage: VisualTableResult,
): Promise<string> {
  const rows: string[][] = [];
  while (rows.length < visiblePage.totalRowCount) {
    const page =
      rows.length === visiblePage.offset
        ? visiblePage
        : await evaluateVisualTable({
            table,
            resultSetId: table.sourceResultSetId,
            offset: rows.length,
            limit: VISUAL_TABLE_LIMITS.maxPageSize,
          });
    if (!page.rows.length || page.offset !== rows.length)
      throw new Error("Не удалось получить все строки таблицы.");
    for (const row of page.rows) {
      rows.push(
        table.columns.map((column) =>
          formatSqlTableCell(row.values[column.id], column.type),
        ),
      );
    }
  }
  return tableToMarkdown(
    table.columns.map((column) => column.name),
    rows,
  );
}
