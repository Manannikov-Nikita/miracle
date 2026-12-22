import { withTableSlot, type TableSlot } from "./table-scheduler.js";
import type {
  BoardNodeData,
  Cell,
  ChartSpec,
  Column,
} from "../shared/types.js";
import {
  evaluatedVisualTableLayout,
  resolveBoardSqlTable,
  savedBoardSqlTable,
  selectedTableLayout,
  visualTableResultColumns,
} from "../shared/board-table-layout.js";
import { CHART_POINT_LIMIT } from "../shared/chart-appearance.js";
import { isNumericColumn } from "../shared/column-types.js";
import {
  formatTableCell,
  prepareTableData,
  tableSourceSchema,
} from "../shared/tableModel.js";
import {
  VISUAL_TABLE_LIMITS as limits,
  type VisualTableSpec,
  type VisualTableScalar,
} from "../shared/visual-table.js";
import { formatVisualTableCell } from "../shared/visual-table-cells.js";
import type { AgentToolServices } from "./agents/manager.js";
import { boundedRowPreview } from "./agents/result-preview.js";
import { checkTableSourceMetadata } from "./custom-chart-data.js";
import { problem } from "./project-store.js";
import type { EvaluateVisualTableInput } from "./visual-table.js";

interface PreviewInput {
  validateAll?: boolean;
  id: string;
  nodeId: string;
  revision: number;
  slide?: boolean;
  format: "rows" | "display" | "schema";
  offset: number;
  limit: number;
  columnOffset: number;
  columnLimit: number;
}

// The UI may repair missing bindings automatically. Flag stale saved IDs so
// the author can explicitly choose the intended metric after a reshape.
function bindingWarnings(
  chart: ChartSpec,
  columns: Column[],
  rowCount: number,
) {
  const issues: string[] = [];
  const byId = new Map(columns.map((column) => [column.id, column]));
  const x = byId.get(chart.x);
  if (
    !x ||
    (["histogram", "scatter"].includes(chart.kind) && !isNumericColumn(x))
  )
    issues.push("Choose an existing X (numeric for scatter or histogram).");
  if (chart.series && !byId.has(chart.series))
    issues.push("Missing series column.");
  if (
    chart.kind !== "histogram" &&
    (!chart.countRows || chart.kind === "scatter")
  ) {
    if (
      !chart.y.length ||
      chart.y.some((id) => {
        const col = byId.get(id);
        return !col || !isNumericColumn(col);
      })
    )
      issues.push("Choose existing numeric Y columns.");
    if (rowCount * chart.y.length > CHART_POINT_LIMIT)
      issues.push("Too many marks. Aggregate or filter the data.");
  }
  if (
    chart.markRules?.some(
      ({ when }) => when.field === "column" && !byId.has(when.columnId),
    )
  )
    issues.push("A mark rule refers to a missing column.");
  return issues;
}

async function visualRows(
  table: VisualTableSpec,
  source: EvaluateVisualTableInput["source"],
  args: PreviewInput,
  reshape: boolean,
  slot: TableSlot,
) {
  const { evaluateVisualTable, evaluateVisualTableSnapshot } = await import("./visual-table.js");
  if (reshape && !args.validateAll) {
    // Pivot and melt need every row. Do not rebuild DuckDB for each page.
    const { rows } = await evaluateVisualTableSnapshot({ table, source, slot });
    return { rows, total: rows.length, rowIds: [] };
  }
  // DuckDB sorts, filters and evaluates all formulas before paging. Pivot
  // and melt need every input row, using the same limits as the UI snapshot.
  const rows: Cell[][] = [];
  const rowIds: string[] = [];
  let total: number,
    bytes = 0;
  do {
    const page = await evaluateVisualTable({
      table,
      slot,
      source,
      validateAll: args.validateAll && rows.length === 0,
      offset: reshape ? rows.length : args.offset,
      limit: reshape ? limits.maxPageSize : args.limit,
    });
    total = page.totalRowCount;
    if (reshape) {
      bytes += Buffer.byteLength(
        JSON.stringify(page.rows.map((r) => Object.values(r.values))),
      );
      checkTableSourceMetadata(total, table.columns.length, bytes);
      if (!page.rows.length && rows.length < total)
        throw problem(422, "Не удалось получить все строки таблицы.");
    }
    if (!reshape) rowIds.push(...page.rows.map((row) => row.id));
    for (const row of page.rows)
      rows.push(table.columns.map((column) => row.values[column.id] ?? null));
  } while (reshape && rows.length < total);
  return { rows, total, rowIds };
}

export async function previewTableData(
  services: Pick<AgentToolServices, "result" | "rows">,
  data: BoardNodeData,
  args: PreviewInput,
) {
  if (data.kind !== "result" && data.kind !== "table")
    throw problem(
      422,
      "Выберите блок с таблицей или графиком.",
      "BOARD_TABLE_REQUIRED",
    );
  const { id, nodeId, revision, format, offset, limit } = args;
  const snapshot =
    data.kind === "result" && data.resultSetId
      ? await services.result(data.resultSetId)
      : undefined;
  const grid =
    data.view === "custom"
      ? undefined
      : savedBoardSqlTable(data, snapshot, data.kind === "result" && args.slide);
  const columns = grid
    ? visualTableResultColumns(grid, snapshot?.columns)
    : snapshot?.columns;
  if (!columns) throw problem(422, "У блока нет источника таблицы.");
  const sourceSchema = tableSourceSchema(columns);
  if (format === "schema") {
    if (
      offset > sourceSchema.length ||
      (offset &&
        /^[\uDC00-\uDFFF]/u.test(sourceSchema.slice(offset, offset + 1)))
    )
      throw problem(400, "Неверное смещение фрагмента", "INVALID_BOARD_OFFSET");
    // Up to 900 code units including escapes in the JSON string.
    const chunk = sourceSchema
      .slice(offset, offset + 900)
      .replace(/[\uD800-\uDBFF]$/u, "");
    return {
      id,
      nodeId,
      revision,
      offset,
      sourceSchema: chunk,
      nextOffset:
        offset + chunk.length < sourceSchema.length
          ? offset + chunk.length
          : null,
    };
  }
  const layout = grid
    ? evaluatedVisualTableLayout(
        grid,
        data.table,
        snapshot?.columns,
        data.visibleColumns,
      )
    : (data.view ?? "table") === "table" && data.visibleColumns
      ? selectedTableLayout(columns, data.table, data.visibleColumns)
      : data.table;
  const reshape = Boolean(layout?.pivot || layout?.reshape);
  const allRows = reshape || Boolean(layout?.sort || layout?.filters?.length);
  return withTableSlot(undefined, async (slot) => {
    let rows: Cell[][] = [];
    let rowIds: string[] | undefined;
    let total = 0;
    if (snapshot) {
      total = snapshot.rowCount;
      const fullSource = grid || allRows;
      if (fullSource)
        checkTableSourceMetadata(
          total,
          snapshot.columns.length,
          snapshot.byteCount,
        );
      const start = fullSource ? 0 : offset;
      const count = fullSource
        ? total
        : Math.max(0, Math.min(limit, total - start));
      rows = count
        ? ((await services.rows(snapshot.id, start, count)) as Cell[][])
        : [];
      if (rows.length !== count)
        throw problem(409, "Снимок неполный.", "RESULT_ROWS_UNAVAILABLE");
    }
    if (grid)
      ({ rows, total, rowIds } = await visualRows(
        grid,
        snapshot && { result: snapshot, rows },
        args,
        reshape,
        slot,
      ));
    const table = prepareTableData(columns, rows, layout, data.visibleColumns);
    if (allRows) total = table.rows.length;
    const selected = allRows
      ? table.rows.slice(offset, offset + limit)
      : table.rows;
    // Board SQL cards without an explicit visual sheet still use the editable
    // grid's numeric and boolean formatting. Slides retain snapshot formatting.
    const displayGrid =
      grid ??
      (format === "display" &&
      snapshot &&
      !args.slide &&
      !reshape &&
      (data.view ?? "table") === "table"
        ? resolveBoardSqlTable(
            snapshot,
            undefined,
            data.table,
            data.visibleColumns,
          )
        : undefined);
    const displayColumns = new Map(
      displayGrid?.columns.map((column) => [column.id, column]),
    );
    const values =
      format === "display"
        ? selected.map((row) =>
            row.map((cell, index) => {
              const column = table.columns[index];
              const visual =
                !reshape && (cell === null || typeof cell !== "object")
                  ? displayColumns.get(column.id)
                  : undefined;
              return visual
                ? formatVisualTableCell(
                    cell as VisualTableScalar,
                    visual,
                    cell === null
                      ? { nullText: "", ...column.options }
                      : column.options,
                  )
                : formatTableCell(cell, column, column.options).text;
            }),
          )
        : selected;
    return boundedRowPreview(
      {
        id,
        nodeId,
        revision,
        format,
        ...(rowIds &&
          !reshape &&
          Buffer.byteLength(JSON.stringify(rowIds)) <= 1024 && { rowIds }),
        ...(snapshot && {
          resultSetId: snapshot.id,
          partial: snapshot.partial ?? null,
        }),
        ...(data.view === "chart" && data.chart
          ? { bindingWarnings: bindingWarnings(data.chart, table.columns, total) }
          : {}),
        ...(Buffer.byteLength(JSON.stringify(sourceSchema)) <= 1024
          ? { sourceSchema }
          : { schemaLength: sourceSchema.length }),
      },
      table.columns,
      values,
      total,
      { ...args, mode: "preview" },
    );
  });
}
