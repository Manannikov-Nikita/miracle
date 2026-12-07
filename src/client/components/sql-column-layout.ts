export type SqlColumnId = 0 | 1;
export const SQL_TAB_DRAG_TYPE = "application/x-miracle-editor-tab";
export type SqlDocumentDrop = (id: string, column: SqlColumnId) => boolean;
export interface SqlWorkspaceColumns {
  hosts: readonly [HTMLElement | null, HTMLElement | null];
  tabHosts?: readonly [HTMLElement | null, HTMLElement | null];
  hiddenTabHeaders?: readonly { group: SqlColumnId; id: string }[];
  notebookActive?: readonly [boolean, boolean];
  onDocumentCountChange?: (column: SqlColumnId, count: number) => void;
  onSelectFile?: (column: SqlColumnId) => void;
  visible: readonly [boolean, boolean];
  focused: SqlColumnId;
  onFocus: (column: SqlColumnId) => void;
  onOpenBeside: (column: SqlColumnId) => void;
  onRegisterDocumentDrop?: (drop: SqlDocumentDrop | null) => void;
}

export interface SqlColumnLayout {
  secondary: string[];
  selected: [string, string];
}

export function readSqlColumnLayout(
  storageKey: string,
  legacyId: string,
): SqlColumnLayout {
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey) ?? "null");
    if (
      stored &&
      Array.isArray(stored.secondary) &&
      stored.secondary.every((id: unknown) => typeof id === "string") &&
      Array.isArray(stored.selected) &&
      stored.selected.length === 2 &&
      stored.selected.every((id: unknown) => typeof id === "string")
    ) {
      return {
        secondary: [...new Set<string>(stored.secondary)],
        selected: stored.selected,
      };
    }
  } catch {}
  return { secondary: [], selected: [legacyId, ""] };
}

export function placeSqlDocument(
  layout: SqlColumnLayout,
  id: string,
  column: SqlColumnId,
): SqlColumnLayout {
  const inSecond = layout.secondary.includes(id);
  if (inSecond === (column === 1) && layout.selected[column] === id)
    return layout;
  const secondary =
    column === 1 && !inSecond
      ? [...layout.secondary, id]
      : column === 0 && inSecond
        ? layout.secondary.filter((other) => other !== id)
        : layout.secondary;
  const selected: [string, string] = [...layout.selected];
  const other = column === 0 ? 1 : 0;
  if (selected[other] === id) selected[other] = "";
  selected[column] = id;
  return { secondary, selected };
}

export function remapSqlDocument(
  layout: SqlColumnLayout,
  from: string,
  to: string,
): SqlColumnLayout {
  if (!layout.secondary.includes(from) && !layout.selected.includes(from))
    return layout;
  return {
    secondary: layout.secondary.flatMap((id) =>
      id !== from ? [id] : to ? [to] : [],
    ),
    selected: [
      layout.selected[0] === from ? to : layout.selected[0],
      layout.selected[1] === from ? to : layout.selected[1],
    ],
  };
}
