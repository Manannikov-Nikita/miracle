import type { TableColumnOptions, TableSpec } from "../../shared/tableTypes";
import type { VisualTableColumn, VisualTableRow, VisualTableScalar } from "../../shared/visual-table";
import type { createTableFormatLookup, TableFormatSelection, TableFormatStyle } from "../../shared/visual-table-format";
import { presentationColors } from "./presentation-colors";
import { tableValueAlignment, type tableGridCellStyle } from "./tableModel";
import { fontStack } from "./text-fonts";

export function formatInk(style: TableFormatStyle) {
  return style.textColor ?? (style.background && presentationColors(style.background).text);
}

export function tableVerticalAlign(align: TableFormatStyle["verticalAlign"]) {
  if (!align) return "";
  return align === "top" ? "start" : align === "bottom" ? "end" : "center";
}

export function showsTableCheckbox(value: VisualTableScalar | undefined, options: TableColumnOptions) {
  if (value == null && options.nullText !== undefined) return false;
  return !options.mappings?.some(entry => entry.value === (value == null ? null : String(value)));
}

/** Resolve the toolbar icon from the displayed data without writing the result
 * into the format rule. A column's icon describes its body, not its heading. */
export function tableSelectionAlignment(
  selection: TableFormatSelection,
  columns: VisualTableColumn[],
  rows: VisualTableRow[],
  layout: TableSpec | undefined,
  format: ReturnType<typeof createTableFormatLookup>,
  headerRow = true,
): TableFormatStyle["textAlign"] {
  const columnIds = "columnIds" in selection ? new Set(selection.columnIds) : undefined;
  const rowIds = "rowIds" in selection ? new Set(selection.rowIds) : undefined;
  const selectedRows = "rowId" in selection ? rows.filter(row => row.id === selection.rowId)
    : rowIds ? rows.filter(row => rowIds.has(row.id)) : rows;
  let common: TableFormatStyle["textAlign"];
  for (const column of columns) {
    const columnId = column.id;
    const options = layout?.columns?.[columnId] ?? {};
    if (options.hidden || (columnIds && !columnIds.has(columnId)) ||
        ("columnId" in selection && selection.columnId !== columnId)) continue;
    if (selection.kind === "header" || selection.kind === "headerCell" ||
        ("includeHeader" in selection && selection.includeHeader)) {
      const align = format({ kind: "headerCell", columnId }).textAlign ??
        (headerRow ? layout?.appearance?.headerAlign ?? options.align
          : options.align ?? layout?.appearance?.rowAlign) ?? "left";
      if (common && common !== align) return;
      common = align;
      if (!rowIds) continue;
    }
    const bodyAlign = options.align ?? layout?.appearance?.rowAlign;
    if (!selectedRows.length && (selection.kind === "column" || selection.kind === "columns")) {
      const align = column.type === "boolean" ? "center" : bodyAlign ?? (column.type === "number" ? "right" : "left");
      if (common && common !== align) return;
      common = align;
    }
    for (const row of selectedRows) {
      const value = row.values[columnId] ?? null;
      const checkbox = column.type === "boolean" && showsTableCheckbox(value, options);
      const align = format({ kind: "cell", columnId, rowId: row.id }).textAlign ??
        (checkbox ? "center" : bodyAlign ?? tableValueAlignment(value, column.type === "number"));
      if (common && common !== align) return;
      common = align;
    }
  }
  return common;
}

/** AG Grid reuses cells. Explicitly clear any properties removed by undo or reset. */
export function formatGridCell(base: ReturnType<typeof tableGridCellStyle>, style: TableFormatStyle) {
  // AG Grid normally centers a single line by making it as tall as the row.
  const verticalAlign = style.verticalAlign ?? (style.lineHeight ? "middle" : undefined);
  const lineHeight = style.lineHeight ?? 1.4;
  return {
    ...base,
    textAlign: style.textAlign ?? base.textAlign,
    alignContent: tableVerticalAlign(verticalAlign),
    lineHeight: verticalAlign ? String(lineHeight) : "",
    paddingBlock: style.verticalAlign ? "4px" : "",
    "--table-control-height": style.verticalAlign ? `${lineHeight}em` : "",
    "--table-check-align": style.textAlign ?? "",
    color: formatInk(style) ?? base.color,
    backgroundColor: style.background ?? base.backgroundColor,
    backgroundImage: style.background ? "none" : base.backgroundImage,
    fontFamily: style.fontFamily ? fontStack(style.fontFamily) : "",
    fontSize: style.fontSize ? `${style.fontSize}px` : "",
    fontWeight: style.bold ? "700" : "",
    fontStyle: style.italic ? "italic" : "",
    textDecoration: style.underline ? "underline" : "",
  };
}
