import type { BoardNodeData, Column, ResultSet, TableSpec } from "./types.js";
import type { TableColumnOptions } from "./tableTypes.js";
import { isDateColumn } from "./column-types.js";
import { jsonValuesEqual } from "./json-values.js";
import { packSort, sortKeys } from "./table-sort.js";
import {
  createResultVisualTable,
  rebindVisualTableColumns,
  visualTableSpecSchema,
  VISUAL_TABLE_LIMITS,
  type VisualTableSpec,
} from "./visual-table.js";
import {
  buildTable,
  createTableSpec,
  tableReshapeIds,
  tableSourceSchema,
} from "./tableModel.js";

import { isVisualTableDecimalInput } from "./visual-table-cells.js";

// Earlier releases selected their visible sheet using this predicate. A board
// can still contain a dormant formula sheet behind its saved snapshot layout.
function wasSnapshotLayout(
  result: Pick<ResultSet, "columns"> | undefined,
  table?: TableSpec,
  visibleColumns?: string[],
) {
  const snapshotSort = sortKeys(table?.sort).some(({ column }) => {
    const field = result?.columns.find(c => c.id === column);
    return !field || isDateColumn(field);
  });
  return Boolean(
    table?.nesting ||
    table?.pivot ||
    table?.reshape ||
    snapshotSort ||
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
  result?: Pick<ResultSet, "id" | "columns">,
  presentation = false,
) {
  const grid = data.visualTable;
  if (!grid || data.visualTableEnabled !== false) return grid;
  // Slides always showed the original snapshot when the sheet was disabled.
  if (presentation) return undefined;
  // Older boards could keep a dormant formula sheet behind an active pivot.
  if (wasSnapshotLayout(result, data.table, data.visibleColumns))
    return undefined;
  const sort = data.table?.sort;
  if (sort && result?.id === grid.sourceResultSetId) {
    const fields = new Map(grid.columns.map(c => [c.sourceColumnId, c.id]));
    const keys = [];
    for (const { column, direction } of sortKeys(sort)) {
      const columnId = fields.get(column);
      if (!columnId) return undefined;
      keys.push({ columnId, direction });
    }
    return { ...grid, sort: packSort(keys) };
  }
  return grid;
}

/** Native SQL metadata preserves date and exact numeric types for chart axes. */
export function visualTableResultColumns(
  grid: VisualTableSpec,
  sourceColumns?: Column[],
): Column[] {
  // Legacy sheets can carry richer SQL types in their stored source schema.
  let pinned = sourceColumns;
  if (
    grid.sourceSchema &&
    (!pinned || tableSourceSchema(pinned) !== grid.sourceSchema)
  ) {
    pinned = undefined;
    try {
      const schema: unknown = JSON.parse(grid.sourceSchema);
      if (
        Array.isArray(schema) &&
        schema.every(
          (c) =>
            Array.isArray(c) &&
            c.length === 3 &&
            c.every((item) => typeof item === "string"),
        )
      )
        pinned = schema.map(([id, name, type]) => ({ id, name, type }));
    } catch {
      // Older sheets may have an opaque signature. Their own column definitions
      // still describe values correctly even if richer SQL type info is absent.
    }
  }
  const source = new Map(pinned?.map((column) => [column.id, column]));
  return grid.columns.map((column) => {
    const original = column.sourceColumnId && source.get(column.sourceColumnId);
    return {
      id: column.id,
      name: original ? original.name : column.name,
      type: original
        ? original.type
        : { text: "String", number: "Decimal", boolean: "Bool" }[column.type],
    };
  });
}

function appearance(options: TableColumnOptions = {}): TableColumnOptions {
  const { label, summary, width, ...rest } = options;
  return rest;
}

/** A saved field selection can coexist with labels, widths and formats.
 * Per-column visibility and an explicit layout order take precedence. */
export function selectedTableLayout(
  columns: Column[],
  table?: TableSpec,
  visibleColumns?: string[],
): TableSpec {
  const layout = table ?? createTableSpec(columns, visibleColumns);
  if (!visibleColumns || layout.pivot || layout.reshape) return layout;
  const ids = new Set(columns.map((c) => c.id));
  const selected = new Set(visibleColumns.filter((id) => ids.has(id)));
  const hidden = columns.filter(
    ({ id }) => !selected.has(id) && layout.columns?.[id]?.hidden === undefined,
  );
  const natural = columns.filter(({ id }) => selected.has(id));
  const order = [...selected];
  const reorder = !layout.order && order.some((id, i) => natural[i].id !== id);
  if (!hidden.length && !reorder) return layout;
  const settings: Record<string, TableColumnOptions> = Object.assign(
    Object.create(null),
    layout.columns,
  );
  for (const { id } of hidden)
    settings[id] = { ...settings[id], hidden: true };
  return {
    ...layout,
    ...(hidden.length > 0 && { columns: settings }),
    ...(reorder && { order }),
  };
}

/** Settings are joined by stable column ID so renaming or inserting a formula
 * does not invalidate the other columns' appearance. The sheet owns the fields
 * also available directly from the grid, including an explicitly cleared sort. */
export function visualTableLayout(
  grid: VisualTableSpec,
  table?: TableSpec,
  sourceColumns?: Column[],
  visibleColumns?: string[],
): TableSpec {
  const metadata = visualTableResultColumns(grid, sourceColumns);
  const stored = selectedTableLayout(
    metadata,
    table,
    visibleColumns && [
      ...visibleColumns,
      ...grid.columns.filter((c) => !c.sourceColumnId).map((c) => c.id),
    ],
  );
  const ids = new Set(grid.columns.map((c) => c.id));
  const generated = tableReshapeIds(metadata);
  const outputColumn = (id: string) =>
    (stored.pivot && id.startsWith("pivot:")) ||
    (stored.reshape?.kind === "pivot" &&
      id.startsWith(generated.pivotPrefix)) ||
    (stored.reshape?.kind === "melt" &&
      (id === generated.key || id === generated.value));
  const columns: Record<string, TableColumnOptions> = Object.create(null);
  for (const [id, options] of Object.entries(stored.columns ?? {})) {
    if (!ids.has(id) && outputColumn(id)) columns[id] = options;
  }
  grid.columns.forEach((column, index) => {
    const options = {
      ...appearance(stored.columns?.[column.id]),
      ...(metadata[index].name !== column.name && { label: column.name }),
      ...(column.width !== undefined && { width: column.width }),
      ...(column.summary && { summary: column.summary }),
    };
    if (Object.keys(options).length) columns[column.id] = options;
  });
  const transformed = stored.pivot || stored.reshape;
  return {
    ...stored,
    // A handwritten table grows with its contents. Keep the compact SQL default.
    ...(!grid.sourceResultSetId && stored.wrap === undefined && { wrap: true }),
    sourceSchema: tableSourceSchema(metadata),
    columns,
    order:
      transformed && stored.order
        ? stored.order.filter((id) => ids.has(id) || outputColumn(id))
        : grid.columns.map((c) => c.id),
    filters: grid.filters?.map(({ columnId, ...filter }) => ({
      ...filter,
      column: columnId,
    })),
    sort: transformed
      ? stored.sort
      : packSort(sortKeys(grid.sort).map(({ columnId, direction }) => ({
          column: columnId,
          direction,
        }))),
  };
}

/** The evaluator already returned exactly these filters and the input order.
 * Only a transformed output has its own sort keys. */
export function evaluatedVisualTableLayout(
  grid: VisualTableSpec,
  table?: TableSpec,
  sourceColumns?: Column[],
  visibleColumns?: string[],
): TableSpec {
  const layout = visualTableLayout(grid, table, sourceColumns, visibleColumns);
  const columns = { ...layout.columns };
  for (const column of grid.columns) {
    // Text/boolean min and max are legal native DuckDB summaries. The snapshot
    // projection computes numeric summaries only; chart rows need no footer.
    if (
      column.type !== "number" &&
      column.summary &&
      !["none", "count"].includes(column.summary)
    )
      columns[column.id] = { ...columns[column.id], summary: undefined };
  }
  return {
    ...layout,
    columns,
    filters: undefined,
    sort: layout.pivot || layout.reshape ? layout.sort : undefined,
  };
}

/** Only persist properties that the grid does not already own. In particular
 * visual widths and filter values have wider historical limits than snapshots. */
export function storedVisualTableLayout(
  grid: VisualTableSpec,
  layout: TableSpec,
): TableSpec {
  const gridIds = new Set(grid.columns.map((c) => c.id));
  const columns = Object.fromEntries(
    Object.entries(layout.columns ?? {}).flatMap(([id, options]) => {
      const keep = gridIds.has(id) ? appearance(options) : options;
      return Object.keys(keep).length ? [[id, keep]] : [];
    }),
  );
  const transformed = layout.pivot || layout.reshape;
  return {
    ...layout,
    columns,
    filters: undefined,
    sort: transformed ? layout.sort : undefined,
    order: transformed ? layout.order : undefined,
  };
}

/** A pivot or reshape sorts its output independently of the input sheet.
 * The sheet still follows source column type overrides in both cases. */
export function visualTableSort(
  table: TableSpec,
  metadata: Column[],
  inputSort?: VisualTableSpec["sort"],
): VisualTableSpec["sort"] {
  const keys = table.pivot || table.reshape
    ? sortKeys(inputSort)
    : sortKeys(table.sort).map(({ column, direction }) => ({ columnId: column, direction }));
  if (!keys.length) return;
  const fields = new Map(metadata.map(column => [column.id, column]));
  return packSort(keys.map(({ columnId, direction }) => {
    const field = fields.get(columnId);
    const chronological = field && isDateColumn(field, table.columns?.[columnId]?.dataType);
    return {
      columnId,
      direction,
      ...(chronological && { semanticType: "date" as const }),
    };
  }));
}

/** Apply the editing panel's patch to the same column definitions, filters and
 * ordering used by cell editing and the formula evaluator. */
export function applyVisualTableLayout(
  grid: VisualTableSpec,
  previous: TableSpec,
  next: TableSpec,
  sourceColumns?: Column[],
): VisualTableSpec {
  const metadata = visualTableResultColumns(grid, sourceColumns);
  let changed = grid;
  if (previous.columns !== next.columns) {
    const update = grid.columns.map((column, index) => {
      const before = previous.columns?.[column.id],
        after = next.columns?.[column.id];
      const name =
        before?.label === after?.label
          ? column.name
          : after?.label?.trim() || metadata[index].name;
      if (
        name === column.name &&
        before?.width === after?.width &&
        before?.summary === after?.summary
      )
        return column;
      return {
        ...column,
        name,
        ...(before?.width !== after?.width && { width: after?.width }),
        ...(before?.summary !== after?.summary && { summary: after?.summary }),
      };
    });
    if (update.some((column, index) => column !== grid.columns[index])) {
      changed = {
        ...changed,
        columns: rebindVisualTableColumns(grid.columns, update),
      };
    }
  }
  // Generated columns and their sort order belong to the output alone.
  const editingOutput =
    (previous.pivot && next.pivot) ||
    (previous.reshape && previous.reshape.kind === next.reshape?.kind);
  if (!editingOutput && previous.order !== next.order && next.order) {
    const rank = new Map(next.order.map((id, i) => [id, i]));
    changed = {
      ...changed,
      columns: [...changed.columns].sort(
        (a, b) => (rank.get(a.id) ?? rank.size) - (rank.get(b.id) ?? rank.size),
      ),
    };
  }
  if (previous.filters !== next.filters)
    changed = {
      ...changed,
      filters: next.filters?.map(({ column, ...filter }) => ({
        ...filter,
        columnId: column,
      })),
    };
  const sort = visualTableSort(next, metadata, editingOutput ? grid.sort : undefined);
  if (!jsonValuesEqual(sort, grid.sort)) changed = { ...changed, sort };
  return changed === grid ? grid : visualTableSpecSchema.parse(changed);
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

  try {
    const base = createResultVisualTable(result);
    if (!table && !visibleColumns) return base;
    table = selectedTableLayout(result.columns, table, visibleColumns);
    buildTable(result.columns, [], table);
    for (const filter of table.filters ?? []) {
      if (["contains", "isNull", "notNull"].includes(filter.op)) continue;
      const type = base.columns.find(
        (column) => column.id === filter.column,
      )?.type;
      const operand = filter.value ?? "";
      if (
        (type === "boolean" && !["true", "false"].includes(operand)) ||
        (type === "number" && !isVisualTableDecimalInput(operand))
      )
        return undefined;
    }
    // Transient SQL grids have no saved sheet yet. Carry a snapshot's explicit
    // scroll setting into the grid and through its first persistent edit.
    const grid = applyVisualTableLayout(
      table.scrollable === undefined || table.pivot || table.reshape || table.nesting
        ? base
        : { ...base, scrollable: table.scrollable },
      createTableSpec(result.columns),
      table,
      result.columns,
    );
    // The snapshot reader included NULLs in "not equal"; SQL <> excludes them.
    if (grid.filters?.some((filter) => filter.op === "neq"))
      return {
        ...grid,
        filters: grid.filters.map((filter) =>
          filter.op === "neq" ? { ...filter, includeNull: true } : filter,
        ),
      };
    return grid;
  } catch {
    // The snapshot reader also supports names and IDs beyond the editable grid limits.
    return undefined;
  }
}
