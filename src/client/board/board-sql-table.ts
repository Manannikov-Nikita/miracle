import type { BoardNodeData, ResultSet, TableSpec } from "../../shared/types";
import { isDateColumn } from "../../shared/column-types";
import {
  createResultVisualTable,
  VISUAL_TABLE_LIMITS,
  type VisualTableSpec,
} from "../../shared/visual-table";
import { buildTable } from "./tableModel";

// Pivot, format rules and row operations must keep their original semantics.
function requiresSnapshotLayout(
  result: ResultSet | undefined,
  table?: TableSpec,
  visibleColumns?: string[],
) {
  const sortedColumn =
    table?.sort &&
    result?.columns.find((column) => column.id === table.sort?.column);
  return Boolean(
    table?.pivot ||
    table?.reshape ||
    (table?.sort && (!sortedColumn || isDateColumn(sortedColumn))) ||
    table?.filters?.length ||
    table?.wrap ||
    table?.frozenColumns ||
    table?.density === "comfortable" ||
    (!table &&
      visibleColumns &&
      result?.columns.some((c) => !visibleColumns.includes(c.id))) ||
    Object.values(table?.columns ?? {}).some(
      ({ label, width, hidden, ...format }) =>
        hidden || Object.keys(format).length > 0,
    ),
  );
}

export function savedBoardSqlTable(
  data: Pick<
    BoardNodeData,
    "visualTable" | "visualTableEnabled" | "table" | "visibleColumns"
  >,
  result?: ResultSet,
) {
  const grid = data.visualTable;
  if (!grid || data.visualTableEnabled !== false) return grid;
  // Older boards could keep a dormant formula sheet behind an active pivot.
  if (requiresSnapshotLayout(result, data.table, data.visibleColumns))
    return undefined;
  const sort = data.table?.sort;
  if (sort && result?.id === grid.sourceResultSetId) {
    const column = grid.columns.find((c) => c.sourceColumnId === sort.column);
    if (column)
      return {
        ...grid,
        sort: { columnId: column.id, direction: sort.direction },
      };
  }
  return grid;
}

/** Choose the data source for the board grid without writing to the board on open. */
export function resolveBoardSqlTable(
  result: ResultSet,
  visualTable?: VisualTableSpec,
  table?: TableSpec,
  visibleColumns?: string[],
): VisualTableSpec | undefined {
  if (visualTable) return visualTable;
  if (
    result.columns.length > VISUAL_TABLE_LIMITS.columns ||
    result.rowCount > VISUAL_TABLE_LIMITS.sourceRows ||
    result.byteCount > VISUAL_TABLE_LIMITS.sourceBytes ||
    result.rowCount * result.columns.length > VISUAL_TABLE_LIMITS.sourceCells
  )
    return undefined;

  if (requiresSnapshotLayout(result, table, visibleColumns)) return undefined;

  try {
    const base = createResultVisualTable(result);
    if (!table) return base;
    const { columns } = buildTable(result.columns, [], table);
    const byId = new Map(base.columns.map((column) => [column.id, column]));
    const names = new Set<string>();
    const ordered = columns.map(({ id, options }) => {
      const column = byId.get(id)!;
      const name = options.label?.trim() || column.name;
      names.add(name.toLocaleLowerCase());
      return {
        ...column,
        name,
        ...(options.width && { width: options.width }),
      };
    });
    if (names.size !== ordered.length) return undefined;
    return {
      ...base,
      columns: ordered,
      ...(table.sort && {
        sort: { columnId: table.sort.column, direction: table.sort.direction },
      }),
    };
  } catch {
    // Snapshots can have wider names or IDs, or saved options for an older schema.
    // The snapshot reader can display those values or explain the schema mismatch.
    return undefined;
  }
}
