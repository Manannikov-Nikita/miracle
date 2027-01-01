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
import { chartFormula, hasChartAggregation, metricAggregate, metricSource } from "../shared/chart-aggregates.js";
import { isNumericColumn } from "../shared/column-types.js";
import {
  formatTableCell,
  prepareTableData,
  tableSourceSchema,
} from "../shared/tableModel.js";
import type { VisualTableSpec, VisualTableScalar } from "../shared/visual-table.js";
import { formatVisualTableCell } from "../shared/visual-table-cells.js";
import { createTableFormatLookup } from "../shared/visual-table-format.js";
import type { AgentToolServices } from "./agents/manager.js";
import { boundedRowPreview } from "./agents/result-preview.js";
import { checkChartProjection } from "./agents/chart-data.js";
import { checkTableSourceMetadata } from "./custom-chart-data.js";
import { problem } from "./project-store.js";
import type { EvaluateVisualTableInput } from "./visual-table.js";

interface PreviewInput {
  id: string;
  nodeId: string;
  revision: number;
  slide?: boolean;
  format: "rows" | "display" | "styles" | "schema";
  offset: number;
  limit: number;
  columnOffset: number;
  columnLimit: number;
}
type TablePage = Pick<PreviewInput, "format" | "offset" | "limit"> & { validateAll?: boolean };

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
  if (chart.labelColumn && !byId.has(metricSource(chart, chart.labelColumn)) && !chartFormula(chart, chart.labelColumn))
    issues.push("Missing data label column.");
  if (chart.kind === "gantt") {
    if (chart.y.length !== 2 || chart.y.some(id => !byId.has(id)))
      issues.push("Choose existing start and end columns for Gantt.");
    if (chart.ganttProgress && !byId.has(chart.ganttProgress))
      issues.push("Missing Gantt progress column.");
  } else if (
    chart.kind !== "histogram" &&
    (!chart.countRows || chart.kind === "scatter")
  ) {
    if (
      !chart.y.length ||
      chart.y.some((id) => {
        if (chartFormula(chart, id)) return false;
        const col = byId.get(metricSource(chart, id));
        return !col || (!isNumericColumn(col) && metricAggregate(chart, id) !== "count");
      })
    )
      issues.push("Choose existing numeric Y columns.");
    if (!chart.analysis?.filter && !hasChartAggregation(chart) &&
      rowCount * chart.y.length > CHART_POINT_LIMIT)
      issues.push("Too many marks. Aggregate or filter the data.");
  }
  if (
    chart.markRules?.some(
      ({ when }) => when.field === "column" && !byId.has(metricSource(chart, when.columnId)) &&
        !chartFormula(chart, when.columnId),
    )
  )
    issues.push("A mark rule refers to a missing column.");
  return issues;
}

async function visualRows(
  table: VisualTableSpec,
  source: EvaluateVisualTableInput["source"],
  args: TablePage,
  reshape: boolean,
  nested: boolean,
  slot: TableSlot,
  includeOutputSourceIds: boolean,
) {
  const { evaluateVisualTable, evaluateVisualTableSnapshot } = await import("./visual-table.js");
  if (reshape || nested) {
    // Nesting retains source IDs. Melt uses them to identify individual output cells.
    const { rows, rowIds } = await evaluateVisualTableSnapshot({
      table, source, slot, validateAll: args.validateAll, includeRowIds: nested || includeOutputSourceIds,
    });
    // Streaming enforces the byte and cell limits. Manual rows appended to
    // a SQL result can still take the combined input over the row limit.
    checkTableSourceMetadata(rows.length, table.columns.length, 0);
    return { rows, total: rows.length, rowIds };
  }
  const page = await evaluateVisualTable({
    table, slot, source, validateAll: args.validateAll, offset: args.offset, limit: args.limit,
  });
  return {
    rows: page.rows.map(row => table.columns.map(column => row.values[column.id] ?? null)),
    rowIds: page.rows.map(row => row.id),
    total: page.totalRowCount,
  };
}

type TableReader = Pick<AgentToolServices, "result" | "rows">;

async function previewSource(
  services: TableReader,
  data: BoardNodeData,
  slide?: boolean,
  current?: Awaited<ReturnType<TableReader["result"]>>,
) {
  if (data.kind !== "result" && data.kind !== "table")
    throw problem(
      422,
      "Выберите блок с таблицей или графиком.",
      "BOARD_TABLE_REQUIRED",
    );
  const snapshot =
    data.kind === "result" && data.resultSetId
      ? current?.id === data.resultSetId ? current : await services.result(data.resultSetId)
      : undefined;
  const grid =
    data.view === "custom"
      ? undefined
      : savedBoardSqlTable(data, snapshot, data.kind === "result" && slide);
  const columns = grid
    ? visualTableResultColumns(grid, snapshot?.columns)
    : snapshot?.columns;
  if (!columns) throw problem(422, "У блока нет источника таблицы.");
  // Both previews and chart checks need the same projection, before truncating
  // cells or columns to fit the MCP envelope. Keep schema reads metadata-only.
  const read = async (slot: TableSlot, args: TablePage) => {
    const { format, offset, limit } = args;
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
    const nested = !args.validateAll && !reshape && !!layout?.nesting;
    const output = !grid || reshape || nested;
    const formatting = output ? layout?.formatting : grid?.formatting;
    const outputRowStyles = output && format === "styles" &&
      !!formatting?.some(({ target }) => "rowId" in target);
    const allRows = reshape || nested || Boolean(layout?.sort || layout?.filters?.length);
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
        nested,
        slot,
        outputRowStyles && layout?.reshape?.kind === "melt",
      ));
    const table = prepareTableData(
      columns, rows, layout, data.visibleColumns, true, !!snapshot && !grid && allRows && !reshape,
      outputRowStyles ? { rowIds, offset: allRows ? 0 : offset } : undefined,
    );
    if (allRows) total = table.rows.length;
    const selected = allRows
      ? table.rows.slice(offset, offset + limit)
      : table.rows;
    if (rowIds && allRows) rowIds = rowIds.slice(offset, offset + limit);
    if (snapshot && !grid && !reshape)
      rowIds = selected.map((_, i) => `${snapshot.id}:${table.sourceRowIndexes?.[offset + i] ?? offset + i}`);
    // Public rowIds address editable source rows. Computed keys are local to the output.
    const styleRowIds = output
      ? allRows ? table.rowIds?.slice(offset, offset + limit) : table.rowIds
      : rowIds;
    return { table, selected, total, rowIds, nested, reshape, formatting, styleRowIds };
  };
  return { snapshot, columns, grid, read };
}

// The persisted layout intentionally tolerates temporarily absent pivot keys.
// Explicit edits must name real columns, including keys past the first page.
// Check the projection once, before encoding or truncating a preview for MCP.
export async function validateTableChanges(
  services: TableReader,
  data: BoardNodeData,
  slide: boolean,
  editedIds: string[] = [],
  snapshot?: Awaited<ReturnType<TableReader["result"]>>,
) {
  const layout = data.table;
  const transformed = layout?.pivot || layout?.reshape;
  // Include hidden columns only in the validation copy. This lets a single
  // patch both hide and format a column without losing its identity.
  if (transformed && editedIds.length && layout.columns) {
    const columns = Object.assign(Object.create(null), layout.columns);
    for (const id of editedIds) columns[id] = { ...columns[id], hidden: false };
    data = { ...data, table: { ...layout, columns } };
  }
  const { columns, read } = await previewSource(services, data, slide, snapshot);
  return withTableSlot(undefined, async slot => {
    const { table, total } = await read(slot, { format: "rows", offset: 0, limit: 1, validateAll: true });
    if (transformed && editedIds.length) {
      const available = new Set([...columns, ...table.columns].map(column => column.id));
      if (editedIds.some(id => !available.has(id)))
        throw problem(422, "Столбец отсутствует в текущей выборке. Проверьте ID через preview_board_table.", "BOARD_TABLE_INVALID");
    }
    return total;
  });
}

export async function checkChartData(
  services: TableReader,
  data: BoardNodeData,
  args: Pick<PreviewInput, "id" | "nodeId" | "revision" | "slide">,
  specs: ChartSpec[],
) {
  const { snapshot, read } = await previewSource(services, data, args.slide);
  return withTableSlot(undefined, async (slot) => {
    const { table, selected, total } = await read(slot, {
      format: "rows", offset: 0, limit: 512,
    });
    const source = { ...table, rows: selected };
    return {
      rows: total,
      checkedRows: selected.length,
      ...(snapshot && { partial: snapshot.partial ?? null }),
      checks: specs.map((spec) => {
        // projectChart checks the mark limit AFTER local filtering/grouping.
        // A flat chart can also be rejected from the exact total alone.
        const warnings = bindingWarnings(spec, table.columns, total);
        return checkChartProjection(source, spec, selected.length === total, warnings);
      }),
    };
  });
}

export async function previewTableData(
  services: TableReader,
  data: BoardNodeData,
  args: PreviewInput,
) {
  const { id, nodeId, revision, format, offset } = args;
  const { snapshot, columns, grid, read } = await previewSource(services, data, args.slide);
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
  return withTableSlot(undefined, async (slot) => {
    const { table, selected, total, nested, reshape, rowIds, formatting, styleRowIds } = await read(slot, args);
    const parentOffsets = nested ? selected.map((): number | null => null) : undefined;
    if (parentOffsets) {
      for (const { root, children } of table.rowGroups ?? [])
        for (const child of children)
          if (child >= offset && child < offset + selected.length)
            parentOffsets[child - offset] = root;
    }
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
    const styles = format === "styles" && createTableFormatLookup(formatting);
    const values = styles
      ? selected.map((_, i) => table.columns.map(({ id: columnId }) =>
          styles(styleRowIds
            ? { kind: "cell", columnId, rowId: styleRowIds[i] }
            : { kind: "column", columnId })))
      : format === "display"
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
    // Keep headers in the same bounded horizontal projection as the body.
    // The temporary header precedes offset, so nextOffset still counts data rows.
    const page = boundedRowPreview(
      {
        id,
        nodeId,
        revision,
        format,
        ...(parentOffsets && { parentOffsets }),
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
      styles
        ? [table.columns.map(({ id: columnId }) => styles({ kind: "headerCell", columnId })), ...values]
        : values,
      total,
      { ...args, offset: styles ? offset - 1 : offset, mode: "preview" },
    );
    if (!styles) return page;
    const [header, ...body] = page.rows;
    for (const cell of page.truncatedCells)
      if (cell[0] === offset - 1) cell[0] = -1;
    return { ...page, offset, header, rows: body };
  });
}
