import type {
  BoardNode,
  BoardNodeData,
  BoardDocument,
  TableSpec,
} from "./types.js";
import { visualTableResultColumns } from "./board-table-layout.js";
import { isDateColumn } from "./column-types.js";
import {
  rebindVisualTableColumns,
  type LinkedGridLayout,
  type VisualTableSpec,
} from "./visual-table.js";

export function isChartSource(node: BoardNode) {
  return (
    !node.data.linkedTableId &&
    (node.data.kind === "table" || node.data.kind === "result")
  );
}

// Hide/resize/paginate are presentation choices on the source, not filters.
const layouts = new WeakMap<TableSpec, TableSpec>();
function chartLayout(table?: TableSpec) {
  if (!table?.columns) return table;
  let layout = layouts.get(table);
  if (!layout) {
    layout = {
      ...table,
      columns: Object.fromEntries(
        Object.entries(table.columns).map(
          ([id, { hidden, width, ...options }]) => [id, options],
        ),
      ),
    };
    layouts.set(table, layout);
  }
  return layout;
}

/** Keep user changes local while continuing to resolve the owner's rows on every refresh. */
export function linkedGridLayout(
  grid: VisualTableSpec,
  edited: VisualTableSpec,
  previous?: LinkedGridLayout,
): LinkedGridLayout {
  const changedColumns = edited.columns.some((column, i) => {
    const before = grid.columns[i];
    return (
      column.id !== before?.id ||
      column.name !== before.name ||
      column.width !== before.width ||
      column.summary !== before.summary
    );
  });
  return {
    sort: edited.sort,
    filters: edited.filters,
    columns: changedColumns
      ? edited.columns.map(({ id, name, width, summary }) => ({
          id,
          name,
          width,
          summary,
        }))
      : previous?.columns,
  };
}

function resolveGrid(
  grid?: VisualTableSpec,
  view?: BoardNodeData["linkedView"],
) {
  if (!grid || !view) return grid;
  const { grid: local, table } = view;
  // An SQL owner can acquire its first editable sheet after a link was
  // filtered. The sheet evaluator reads its own filters and input sort.
  if (!local) {
    const sort = !table.pivot && !table.reshape && table.sort;
    const column = sort && visualTableResultColumns(grid).find(({ id }) => id === sort.column);
    const chronological = column && isDateColumn(column, table.columns?.[column.id]?.dataType);
    return {
      ...grid,
      filters: table.filters?.map(({ column, ...filter }) => ({
        ...filter,
        columnId: column,
        ...(filter.op === "neq" && { includeNull: true as const }),
      })),
      sort: sort
        ? {
            columnId: sort.column,
            direction: sort.direction,
            ...(chronological && { semanticType: "date" as const }),
          }
        : undefined,
    };
  }
  let columns = grid.columns;
  if (local.columns) {
    // Drop removed columns and include new ones. Never restore stale formulas.
    const remaining = new Map(columns.map((column) => [column.id, column]));
    const reordered = local.columns.flatMap(({ id, name, width, summary }) => {
      const current = remaining.get(id);
      if (!current) return [];
      remaining.delete(id);
      return [{ ...current, name, width, summary }];
    });
    try {
      columns = rebindVisualTableColumns(columns, [
        ...reordered,
        ...remaining.values(),
      ]);
    } catch {
      // The owner may have a broken formula. Let the grid report it without
      // throwing during canvas rendering or writing back a different formula.
      columns = grid.columns;
    }
  }
  return { ...grid, columns, sort: local.sort, filters: local.filters };
}

const derived = new WeakMap<
  BoardNodeData,
  WeakMap<BoardNodeData, BoardNodeData>
>();
// Keep stationary cards stable across position updates in the same family.
const renderedCharts = new WeakMap<BoardNode, BoardNode>();
/** Render-only view. A link can never point at another link. */
export function resolveChart(node: BoardNode, owner?: BoardNode): BoardNode {
  if (!owner || owner.id !== node.data.linkedTableId || !isChartSource(owner))
    return node;
  const data = owner.data;
  let family = derived.get(data);
  if (!family) derived.set(data, (family = new WeakMap()));
  let resolved = family.get(node.data);
  if (!resolved) {
    resolved = {
      ...node.data,
      kind: data.kind as "result" | "table",
      source: data.source,
      resultSetId: data.resultSetId,
      visualTable: resolveGrid(data.visualTable, node.data.linkedView),
      visualTableEnabled: data.visualTableEnabled,
      table: node.data.linkedView?.table ?? chartLayout(data.table),
    };
    family.set(node.data, resolved);
  }
  const cached = renderedCharts.get(node);
  if (cached?.data === resolved) return cached;
  const rendered = { ...node, data: resolved };
  renderedCharts.set(node, rendered);
  return rendered;
}

export function chartNodes(nodes: BoardNode[], sources = nodes) {
  if (!nodes.some((n) => n.data.linkedTableId)) return nodes;
  const byId = new Map(sources.map((n) => [n.id, n]));
  return nodes.map((n) =>
    n.data.linkedTableId ? resolveChart(n, byId.get(n.data.linkedTableId)) : n,
  );
}

export function compactChart(node: BoardNode): BoardNode {
  if (!node.data.linkedTableId) return node;
  const {
    source,
    resultSetId,
    visualTable,
    visualTableEnabled,
    table,
    visibleColumns,
    slideTable,
    customChart,
    sourceOnly,
    ...props
  } = node.data;
  return {
    ...node,
    data: {
      ...props,
      kind: "table",
      view: props.view === "table" ? "table" : "chart",
    },
  };
}

export function detachChart(resolved: BoardNode): BoardNode {
  const { linkedTableId, linkedView, ...data } = resolved.data;
  return { ...resolved, data };
}

export function dependents(nodes: BoardNode[], removed: ReadonlySet<string>) {
  return nodes.filter(
    (n) =>
      n.data.linkedTableId &&
      removed.has(n.data.linkedTableId) &&
      !removed.has(n.id),
  );
}

export function removeUnusedSources(document: BoardDocument): BoardDocument {
  if (!document.nodes.some((n) => n.data.sourceOnly)) return document;
  const linked = new Set(document.nodes.map((n) => n.data.linkedTableId));
  const nodes = document.nodes.filter(
    (n) => !n.data.sourceOnly || linked.has(n.id),
  );
  return nodes.length === document.nodes.length
    ? document
    : { ...document, nodes };
}

export function hiddenSource(node: BoardNode): BoardNode {
  const { groupId, ...owner } = node;
  return { ...owner, data: { ...owner.data, sourceOnly: true } };
}

export function chartPosition(
  origin: BoardNode,
  nodes: BoardNode[],
  width: number,
  height: number,
) {
  let x = origin.position.x + (origin.width ?? 480) + 32;
  const y = origin.position.y;
  for (const n of [...nodes].sort((a, b) => a.position.x - b.position.x)) {
    if (
      !n.data.sourceOnly &&
      n.position.y < y + height + 24 &&
      n.position.y + (n.height ?? 300) + 24 > y &&
      n.position.x < x + width + 24 &&
      n.position.x + (n.width ?? 480) + 24 > x
    )
      x = n.position.x + (n.width ?? 480) + 32;
  }
  return { x, y };
}
