import type { TableSpec, TableViewColumn, TableViewData } from "../../shared/tableTypes";
import type { Cell } from "../../shared/types";
import { tableCellDisplay } from "./table-cell-display";

export type TableBranch =
  | { child: true; depth: number }
  | { child: false; depth: number; key: string; expanded: boolean; count: number };

/** Reserve the marker, its gap and the depth offset from table-view.css. */
export function branchWidthEm(branch?: TableBranch) {
  return branch ? 1.65 + branch.depth * 1.1 : 0;
}

export function nestedRows(
  data: TableViewData,
  collapsed: ReadonlySet<string>,
) {
  const branches = new Map<Cell[], TableBranch>();
  if (!data.rowGroups?.length) return { rows: data.rows, branches };
  const parents = new Map(data.rowGroups.map((group) => [group.root, group]));
  const children = new Set<number>();
  for (const group of data.rowGroups) {
    for (const child of group.children) children.add(child);
  }
  const rows: Cell[][] = [];
  // Visit only visible descendants. A hidden subgroup keeps its own collapse
  // key so reopening an ancestor restores the reader's previous view.
  const pending: { index: number; depth: number }[] = [];
  data.rows.forEach((_, top) => {
    if (children.has(top)) return;
    pending.push({ index: top, depth: 0 });
    while (pending.length) {
      const { index, depth } = pending.pop()!;
      const row = data.rows[index];
      rows.push(row);
      const group = parents.get(index);
      if (!group) {
        if (depth) branches.set(row, { child: true, depth });
        continue;
      }
      const expanded = !collapsed.has(group.key);
      branches.set(row, {
        child: false,
        depth,
        key: group.key,
        count: group.children.length,
        expanded,
      });
      if (expanded)
        for (let i = group.children.length - 1; i >= 0; i--)
          pending.push({ index: group.children[i], depth: depth + 1 });
    }
  });
  return { rows, branches };
}

/** First visible level hosts the controls. Keep the original marker for legacy tables. */
export function branchColumns(columns: TableViewColumn[], nesting: TableSpec["nesting"]) {
  if (!nesting) return [];
  const visible = new Map(columns.map((column, i) => [column.id, i]));
  const ids = nesting.multilevel
    ? [...nesting.groupBy, nesting.column]
    : [nesting.column, ...nesting.groupBy];
  const indexes = ids.flatMap(id => visible.get(id) ?? []);
  return indexes.length ? indexes : [0];
}

export function branchLabel(
  branch: Extract<TableBranch, { child: false }>,
  row: Cell[],
  columns: TableViewColumn[],
  indexes: number[],
) {
  const path = indexes.map(i => tableCellDisplay(row[i], columns[i]).text ||
    (row[i] === null ? "NULL" : "Пустая строка")).join(" / ");
  return `${branch.expanded ? "Свернуть" : "Развернуть"} группу «${path}», уровень ${branch.depth + 1} (${branch.count})`;
}
