export const SQL_COLUMN_IDS = [0, 1, 2, 3] as const;
export type SqlColumnId = (typeof SQL_COLUMN_IDS)[number];
export type SqlColumnValues<T> = [T, T, T, T];
export function sqlColumnValues<T>(
  create: (column: SqlColumnId) => T,
): SqlColumnValues<T> {
  return SQL_COLUMN_IDS.map(create) as SqlColumnValues<T>;
}

export const SQL_TAB_DRAG_TYPE = "application/x-miracle-editor-tab";
export type SqlDocumentDrop = (id: string, column: SqlColumnId) => boolean;
export interface SqlWorkspaceColumns {
  hosts: readonly (HTMLElement | null)[];
  tabHosts?: readonly (HTMLElement | null)[];
  tabSlots?: readonly ReadonlyMap<string, HTMLElement>[];
  onTabIdsChange?: (column: SqlColumnId, ids: string[]) => void;
  hiddenTabHeaders?: readonly { group: SqlColumnId; id: string }[];
  notebookActive?: readonly boolean[];
  onDocumentCountChange?: (column: SqlColumnId, count: number) => void;
  onSelectFile?: (column: SqlColumnId) => void;
  visible: readonly boolean[];
  focused: SqlColumnId;
  onFocus: (column: SqlColumnId) => void;
  onOpenBeside: (column: SqlColumnId) => void;
  onRegisterDocumentDrop?: (drop: SqlDocumentDrop | null) => void;
}

export interface SqlColumnLayout {
  // Only non-primary placements need storing. An unassigned document opens in 0.
  owners: Record<string, SqlColumnId>;
  selected: SqlColumnValues<string>;
}

export function sqlDocumentColumn(
  layout: SqlColumnLayout,
  id: string,
): SqlColumnId {
  return Object.hasOwn(layout.owners, id) ? layout.owners[id] : 0;
}

function stringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((id) => typeof id === "string");
}

export function readSqlColumnLayout(
  storageKey: string,
  legacyId: string,
  columnCount: number = SQL_COLUMN_IDS.length,
): SqlColumnLayout {
  try {
    const stored: {
      selected?: unknown;
      secondary?: unknown;
      owners?: unknown;
    } | null = JSON.parse(localStorage.getItem(storageKey) ?? "null");
    const selected = stored?.selected;
    if (stored && stringList(selected)) {
      let owners: SqlColumnLayout["owners"] | undefined;
      if (selected.length === 2 && stringList(stored.secondary)) {
        owners =
          columnCount < 2
            ? {}
            : Object.fromEntries(
                stored.secondary.map((id) => [id, 1 as const]),
              );
      } else if (
        selected.length === SQL_COLUMN_IDS.length &&
        stored.owners &&
        typeof stored.owners === "object" &&
        !Array.isArray(stored.owners)
      ) {
        owners = Object.fromEntries(
          Object.entries(stored.owners).filter(
            ([, column]) =>
              SQL_COLUMN_IDS.includes(column) &&
              column > 0 &&
              column < columnCount,
          ),
        );
      }
      if (owners) {
        const layout = {
          owners,
          selected: sqlColumnValues((column) => selected[column] ?? ""),
        };
        for (const column of SQL_COLUMN_IDS)
          if (sqlDocumentColumn(layout, layout.selected[column]) !== column)
            layout.selected[column] = "";
        return layout;
      }
    }
  } catch {}
  return { owners: {}, selected: [legacyId, "", "", ""] };
}

export function placeSqlDocument(
  layout: SqlColumnLayout,
  id: string,
  column: SqlColumnId,
): SqlColumnLayout {
  const previous = sqlDocumentColumn(layout, id);
  if (previous === column && layout.selected[column] === id) return layout;
  const selected: SqlColumnValues<string> = [...layout.selected];
  if (selected[previous] === id) selected[previous] = "";
  selected[column] = id;
  if (previous === column) return { owners: layout.owners, selected };
  const owners = { ...layout.owners, [id]: column };
  if (column === 0) delete owners[id];
  return { owners, selected };
}

export function remapSqlDocument(
  layout: SqlColumnLayout,
  from: string,
  to: string,
): SqlColumnLayout {
  const column = sqlDocumentColumn(layout, from);
  if (from === to || (!column && !layout.selected.includes(from)))
    return layout;
  const owners = { ...layout.owners };
  delete owners[from];
  if (to) {
    if (column) owners[to] = column;
    else delete owners[to];
  }
  const selected = sqlColumnValues((group) => {
    const id = layout.selected[group];
    if (id === from) return to;
    return id === to && group !== column ? "" : id;
  });
  return { owners, selected };
}
