import type { TableSpec } from "../../shared/tableTypes";
import {
  visualTableCaption,
  type VisualTableRow,
  type VisualTableScalar,
  type VisualTableSpec,
} from "../../shared/visual-table";
import type { TableFormatSelection } from "../../shared/visual-table-format";
import { tableCellValues } from "./table-cell-values";

// Sorting, filtering or changing pages can invalidate a previously selected
// rectangle. Only copy it when all IDs are still consecutive in display order.
function selected<T extends { id: string }>(
  visible: readonly T[], ids: string[] | undefined, fromStart = false,
) {
  if (!ids) return visible;
  const start = fromStart ? 0 : visible.findIndex(item => item.id === ids[0]);
  if (start < 0 || !ids.every((id, i) => visible[start + i]?.id === id)) return;
  return visible.slice(start, start + ids.length);
}

export function copyTableSelection(
  spec: VisualTableSpec,
  selection: TableFormatSelection,
  rows: readonly VisualTableRow[],
  layout?: TableSpec,
): string | undefined {
  const cells = tableCellValues(spec);
  return copyGridSelection(
    selection,
    spec.columns.filter(column => !layout?.columns?.[column.id]?.hidden),
    rows.filter(row => row.id !== "__visual_totals__"),
    column => visualTableCaption(spec, column),
    (row, column) => cells.value(row, column.id),
    spec.headerRow === false,
  );
}

export function copyGridSelection<C extends { id: string }, R extends { id: string }>(
  selection: TableFormatSelection,
  visible: readonly C[],
  rows: readonly R[],
  caption: (column: C) => string,
  value: (row: R, column: C) => VisualTableScalar | undefined,
  plain = false,
) {
  const columns = selected(
    visible,
    "columnIds" in selection ? selection.columnIds : "columnId" in selection ? [selection.columnId] : undefined,
  );
  if (!columns?.length) return;

  const headerOnly = selection.kind === "header" || selection.kind === "headerCell";
  const includeHeader = headerOnly || selection.kind === "table" ||
    ("rowIds" in selection && !!selection.includeHeader) ||
    (plain && (selection.kind === "column" || selection.kind === "columns"));
  const body = selected(
    rows,
    "rowIds" in selection ? selection.rowIds : "rowId" in selection ? [selection.rowId] : headerOnly ? [] : undefined,
    includeHeader,
  );
  if (!body || (!body.length && !includeHeader)) return;

  const single = selection.kind === "cell" || selection.kind === "headerCell";
  function field(value: VisualTableScalar | undefined) {
    const text = String(value ?? "");
    return !single && /["\t\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  }

  const lines: string[] = [];
  if (includeHeader) lines.push(columns.map(column => field(caption(column))).join("\t"));
  for (const row of body) {
    lines.push(columns.map(column => field(value(row, column))).join("\t"));
  }
  // A plain-text clipboard can lose the range marker. Keep a trailing
  // empty cell distinct from the final line break emitted by Excel.
  if (columns.length === 1 && lines.length > 1 && lines.at(-1) === "") lines[lines.length - 1] = '""';
  return lines.join("\n");
}
