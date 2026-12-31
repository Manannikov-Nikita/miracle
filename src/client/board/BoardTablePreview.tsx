import { memo, type CSSProperties } from "react";
import type { BoardNodeData, TableSpec } from "../../shared/types";
import { visualTableCaption, type VisualTableColumn, type VisualTableSpec } from "../../shared/visual-table";
import { createTableFormatLookup } from "../../shared/visual-table-format";
import { tableAppearanceProps, tableHeaderHeight, tableRowHeight } from "./table-appearance";
import { formatInk } from "./table-format-view";
import "./BoardTablePreview.css";

// Only the column metadata is embedded in an SQL snapshot. A legacy signature
// or a very wide schema can safely fall back to the neutral grid.
function snapshotColumns(table?: TableSpec, visible?: string[]): VisualTableColumn[] {
  const schema = table?.sourceSchema;
  if (!schema || schema.length > 64_000) return [];
  try {
    const tuples: unknown = JSON.parse(schema);
    if (!Array.isArray(tuples) || tuples.length > 256) return [];
    const columns = new Map<string, VisualTableColumn>();
    for (const tuple of tuples) {
      if (!Array.isArray(tuple) || tuple.length !== 3 || !tuple.every(item => typeof item === "string")) return [];
      const [id, name] = tuple;
      columns.set(id, { id, name: table.columns?.[id]?.label ?? name, type: "text" });
    }
    const ordered: VisualTableColumn[] = [];
    for (const id of table.order ?? visible ?? []) {
      const column = columns.get(id);
      if (column) ordered.push(column);
      columns.delete(id);
    }
    return ordered.concat([...columns.values()]);
  } catch {
    return [];
  }
}

// Never expose raw rows in place of a filtered, reordered or computed result.
// The overview must not request or evaluate a table to populate the preview.
function previewRows(data: BoardNodeData, grid: VisualTableSpec | undefined, count: number) {
  const { table } = data;
  if (!grid || data.kind !== "table" || grid.sourceResultSetId || !grid.rows ||
      grid.filters?.length || grid.sort || grid.rowOrder || table?.filters?.length || table?.sort ||
      grid.edits.length > 512) return [];
  const rows = grid.rows.slice(0, count);
  if (!grid.edits.length) return rows;
  const edited = rows.map(row => ({ ...row, values: Object.assign(Object.create(null), row.values) }));
  const byId = new Map(edited.map(row => [row.id, row]));
  for (const { rowId, columnId, value } of grid.edits) {
    const row = byId.get(rowId);
    if (row) row.values[columnId] = value;
  }
  return edited;
}

const line = (value: string) => value.slice(0, 100).replace(/[\r\n\t]/g, " ");

type Props = { data: BoardNodeData; width: number; height: number };

// Each column is one clipped multiline text run, regardless of the row count.
export default memo(function BoardTablePreview({ data, width, height }: Props) {
  const { table, visibleColumns } = data;
  const transformed = table?.pivot || table?.reshape || table?.nesting;
  const grid = !transformed && data.visualTableEnabled !== false ? data.visualTable : undefined;
  const source = transformed ? [] : grid?.columns ?? snapshotColumns(table, visibleColumns);
  const visible = visibleColumns && new Set(visibleColumns);
  const columns = source.filter(({ id, sourceColumnId }) =>
    !table?.columns?.[id]?.hidden && !(sourceColumnId && table?.columns?.[sourceColumnId]?.hidden) &&
    (!visible || visible.has(id) || (sourceColumnId && visible.has(sourceColumnId))));
  const header = grid?.headerRow !== false;
  const baseHeight = tableRowHeight(table);
  const rowCount = grid && !grid.sourceResultSetId ? grid.rows?.length : undefined;
  const headingHeight = header ? tableHeaderHeight(table) : 0;
  const rowHeight = data.tableFillHeight && rowCount
    ? Math.max(baseHeight, (height - headingHeight) / (rowCount + (header ? 0 : 1)))
    : baseHeight;
  const rows = columns.length ? previewRows(data, grid, Math.min(12, Math.ceil(height / rowHeight))) : [];
  const formatting = grid ? grid.formatting : table?.formatting;
  const format = formatting?.length && formatting.length <= 128 ? createTableFormatLookup(formatting) : undefined;
  const weights = columns.map(column => column.width ?? table?.columns?.[column.id]?.width ?? 160);
  const total = weights.reduce((sum, size) => sum + size, 0);
  const shown = columns.slice(0, Math.min(8, Math.ceil(width / 48)));
  const stretch = total ? Math.max(1, width / total) : 1;
  return (
    <div
      className="board-table-preview"
      aria-hidden="true"
      data-plain-first-row={!header || undefined}
      data-preview-continuation={columns.length > shown.length || !columns.length || undefined}
      {...tableAppearanceProps(table?.appearance, {
        "--preview-row-height": rowHeight + "px",
        "--preview-caption-height": (headingHeight || rowHeight) + "px",
      } as CSSProperties)}
    >
      {shown.map((column, i) => {
        const { id } = column;
        const caption = grid ? visualTableCaption(grid, column) : column.name;
        const heading = format?.({ kind: "headerCell", columnId: id });
        const body = format?.({ kind: "column", columnId: id });
        const options = table?.columns?.[id];
        const text = column.formula || column.sourceColumnId ? "" : rows.map(row => {
          const value = Object.hasOwn(row.values, id) ? row.values[id] : null;
          const mapped = options?.mappings?.find(item => item.value === (value === null ? null : String(value)));
          return line(mapped?.text ?? (value == null ? "" : String(value)));
        }).join("\n");
        return (
          <div key={id} style={{
            flexBasis: weights[i] * stretch,
            backgroundColor: body?.background,
            color: body && formatInk(body),
            textAlign: body?.textAlign ?? options?.align,
          }}>
            <span style={{
              backgroundColor: heading?.background,
              color: heading && formatInk(heading),
              fontWeight: heading?.bold === undefined ? undefined : heading.bold ? 700 : 400,
              textAlign: heading?.textAlign ?? (header ? table?.appearance?.headerAlign : table?.appearance?.rowAlign),
            }}>{header && column.autoName
              ? <span className="board-table-preview-placeholder">{line(caption)}</span>
              : line(caption)}</span>
            {text}
          </div>
        );
      })}
    </div>
  );
});
