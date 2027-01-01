import type { BoardNode, ResultSet } from "../../shared/types";
import { firstChartFrame } from "../../shared/chart-size";
import { CHART_POINT_LIMIT } from "../../shared/chart-appearance";
import { defaultChart } from "./model";
import { withMetricSelection } from "./chart-metrics";
import {
  savedBoardSqlTable,
  visualTableResultColumns,
  visualTableLayout,
} from "./board-sql-table";

export function gridForBoardView(
  node: BoardNode,
  result?: ResultSet,
  presentation = Boolean(node.slideId),
) {
  const data = node.data;
  if (data.kind === "table") return data.visualTable;
  return savedBoardSqlTable(data, result, presentation);
}

export function withBoardResultView(
  node: BoardNode,
  view: "chart" | "table",
  result?: ResultSet,
  presentation = Boolean(node.slideId),
  slideSize?: { width: number; height: number },
): BoardNode {
  if ((node.data.view ?? "table") === view) return node;
  if (view === "table") return { ...node, data: { ...node.data, view } };

  const grid = gridForBoardView(node, result, presentation);
  const columns = grid
    ? visualTableResultColumns(grid, result?.columns)
    : result?.columns;
  if (!columns) return node;
  const table = grid
    ? visualTableLayout(
        grid,
        node.data.table,
        result?.columns,
        node.data.visibleColumns,
      )
    : node.data.table;
  const visible = columns.filter((column) =>
    table
      ? !table.columns?.[column.id]?.hidden
      : !node.data.visibleColumns ||
        node.data.visibleColumns.includes(column.id),
  );
  const chart = node.data.chart ?? defaultChart(visible);
  const observation = chart.y[0];
  const useHistogram =
    !node.data.chart &&
    !table?.pivot &&
    !table?.reshape &&
    !table?.filters?.length &&
    (result?.rowCount ?? 0) + (grid?.rows?.length ?? 0) > CHART_POINT_LIMIT &&
    observation !== undefined;

  return {
    ...node,
    ...firstChartFrame(node, slideSize),
    data: {
      ...node.data,
      view,
      // Pivoted column IDs are known only after evaluating the rows. Leave
      // the initial recommendation to the renderer until the first edit.
      chart:
        !node.data.chart && (table?.pivot || table?.reshape)
          ? undefined
          : useHistogram
            ? { ...chart, kind: "histogram", x: observation, y: [] }
            : node.data.chart ?? withMetricSelection({ ...chart, y: [] }, chart, visible),
    },
  };
}
