import { visualTableResultColumns } from "../shared/board-table-layout.js";
import { chartFormula, metricSource } from "../shared/chart-aggregates.js";
import { compileChartExpression } from "../shared/chart-expression.js";
import { jsonValuesEqual } from "../shared/json-values.js";
import { sortKeys } from "../shared/table-sort.js";
import { needsFullTableSnapshot, snapshotTableSpec, tableSourceSchema } from "../shared/tableModel.js";
import type { BoardDocument, BoardNode, Column, ResultSet } from "../shared/types.js";
import { createResultVisualTable, VISUAL_TABLE_LIMITS } from "../shared/visual-table.js";
import { problem } from "./project-store.js";
import { checkTableSourceMetadata } from "./custom-chart-data.js";

/** Rebind only the addressed card. Positional column IDs may be reused for a
 * different name or type, including by charts linked to the source table. */
export function refreshedSqlCard(
  document: BoardDocument,
  node: BoardNode,
  previous: Column[],
  result: Pick<ResultSet, "id" | "columns" | "source" | "rowCount" | "byteCount">,
) {
  const data = { ...node.data, resultSetId: result.id, source: result.source };
  const previousId = node.data.resultSetId!;
  const next = new Map(result.columns.map(c => [c.id, c]));
  const changed = new Set(previous.filter(c => {
    const replacement = next.get(c.id);
    return replacement?.name !== c.name || replacement.type !== c.type;
  }).map(c => c.id));
  const incompatible = () => problem(409,
    "Состав столбцов изменился. Чтобы сохранить настройки таблицы и графиков, добавьте результат отдельно.");
  for (const card of document.nodes) {
    if (card.data.linkedTableId !== node.id || !card.data.linkedView) continue;
    const { grid, table } = card.data.linkedView;
    if (needsFullTableSnapshot(table) || grid)
      checkTableSourceMetadata(result.rowCount, result.columns.length, result.byteCount);
    if (!changed.size) continue;
    const reshape = table.reshape;
    const fields = [
      ...Object.keys(table.columns ?? {}), ...(table.order ?? []),
      ...(table.filters ?? []).map(filter => filter.column),
      ...sortKeys(table.sort).map(key => key.column),
      table.pivot?.row, table.pivot?.column, table.pivot?.value,
      table.nesting?.column, ...(table.nesting?.groupBy ?? []),
      ...(reshape?.kind === "melt" ? reshape.columns :
        reshape ? [...reshape.rows, reshape.column, reshape.value] : []),
      ...(grid?.columns ?? []).map(column => column.id),
      ...(grid?.filters ?? []).map(filter => filter.columnId),
      ...sortKeys(grid?.sort).map(key => key.columnId),
    ];
    if (fields.some(id => id && changed.has(id))) throw incompatible();
  }
  if (changed.size) {
    if (data.customChart || data.visibleColumns?.some(id => changed.has(id))) throw incompatible();
    for (const card of document.nodes) {
      if (card.id !== node.id && card.data.linkedTableId !== node.id) continue;
      const chart = card.data.chart;
      // Formulas can refer to an input that is not itself on either axis.
      // Never let a reused positional SQL ID silently change a calculation.
      if (chart?.analysis?.formulas) {
        for (const id of chart.y) {
          const formula = chartFormula(chart, id);
          if (!formula) continue;
          try {
            compileChartExpression(formula.expression, previous, column => {
              if (changed.has(column.id)) throw incompatible();
            });
          } catch {
            // A pivoted or renamed input cannot be safely rebound from raw metadata.
            throw incompatible();
          }
        }
      }
      if (chart && (
        [chart.x, ...chart.y.map(id => metricSource(chart, id)), chart.series, chart.labelColumn, chart.ganttProgress, chart.analysis?.filter?.column]
          .some(id => id && changed.has(id)) ||
        chart.markRules?.some(({ when }) => when.field === "column" && changed.has(when.columnId))
      )) throw incompatible();
    }
  }
  // A new snapshot can contain unrelated rows at the old offsets.
  const grid = data.visualTable && { ...data.visualTable };
  if (grid) delete grid.rowOrder;
  if (!grid && data.table && needsFullTableSnapshot(data.table))
    checkTableSourceMetadata(result.rowCount, result.columns.length, result.byteCount);
  if (grid) {
    if (result.rowCount > VISUAL_TABLE_LIMITS.sourceRows ||
        result.byteCount > VISUAL_TABLE_LIMITS.sourceBytes ||
        result.rowCount * result.columns.length > VISUAL_TABLE_LIMITS.sourceCells)
      throw problem(422, "Результат слишком велик для таблицы с формулами.");
    // Applying an override to the same offset after a rerun could edit an unrelated row.
    if (grid.edits.some(edit => edit.rowId.startsWith(previousId + ":")) ||
        grid.rows?.some(row => row.beforeSourceIndex !== undefined && row.beforeSourceIndex >= result.rowCount))
      throw problem(409, "Локальные правки привязаны к старым строкам. Добавьте результат отдельно.");
    data.visualTable = { ...grid, sourceResultSetId: result.id };
    if (grid.sourceSchema !== tableSourceSchema(result.columns)) {
      const original = createResultVisualTable({ id: previousId, columns: previous });
      const fresh = createResultVisualTable(result);
      if (jsonValuesEqual(grid, original)) data.visualTable = fresh;
      else {
        if (changed.size || grid.sourceSchema !== original.sourceSchema) throw incompatible();
        const existing = new Set(previous.map(c => c.id));
        data.visualTable.sourceSchema = fresh.sourceSchema;
        data.visualTable.columns = grid.columns.concat(fresh.columns.filter(c => !existing.has(c.id)));
      }
    }
  }
  if (data.table && !jsonValuesEqual(previous, result.columns)) {
    const columns = data.visualTable
      ? visualTableResultColumns(data.visualTable, result.columns)
      : result.columns;
    const layout = { ...data.table, sourceSchema: tableSourceSchema(columns) };
    if (changed.size && !jsonValuesEqual(layout, snapshotTableSpec(columns, data.table)))
      throw incompatible();
    data.table = layout;
  }
  return { ...node, data };
}
