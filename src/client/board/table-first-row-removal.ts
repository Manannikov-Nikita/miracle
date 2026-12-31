import {
  nextColumnName,
  visualTableSpecSchema,
  type VisualTableSpec,
} from "../../shared/visual-table";
import type { TableFormatRule } from "../../shared/visual-table-format";

export function removeTableRows(
  spec: VisualTableSpec,
  ids: ReadonlySet<string>,
  includeFirst: boolean,
): VisualTableSpec | undefined {
  if (!ids.size) return includeFirst ? removePlainFirstRow(spec) : undefined;
  if (!spec.rows) return;
  const rows = spec.rows.filter(row => !ids.has(row.id));
  // A stale selection or one containing a SQL row invalidates the whole edit.
  if (spec.rows.length - rows.length !== ids.size) return;

  const next = {
    ...spec,
    rows,
    edits: spec.edits.filter(edit => !ids.has(edit.rowId)),
    // Promote only the first survivor, even when a removed row could not
    // be represented as captions. Numeric keys belong to the SQL snapshot.
    ...(spec.rowOrder && { rowOrder: spec.rowOrder.filter(key => typeof key === "number" || !ids.has(key)) }),
  };
  if (includeFirst) return removePlainFirstRow(next);
  // Schema normalization also drops row and cell styles for deleted IDs.
  const result = visualTableSpecSchema.safeParse(next);
  return result.success ? result.data : undefined;
}

/** In a headerless manual table, captions are the first visible row. */
export function removePlainFirstRow(spec: VisualTableSpec): VisualTableSpec | undefined {
  const { rows, rowOrder } = spec;
  if (!rows?.length || spec.headerRow !== false || spec.sourceResultSetId || spec.sort || spec.filters?.length ||
      spec.columns.some(column => column.formula || column.sourceColumnId)) return;
  const first = rowOrder ? rows.find(row => row.id === rowOrder[0]) : rows[0];
  if (!first) return;

  const values = new Map(Object.entries(first.values));
  for (const edit of spec.edits) {
    if (edit.rowId === first.id) values.set(edit.columnId, edit.value);
  }
  const columns = spec.columns.map(column => ({ ...column }));
  for (const column of columns) {
    const value = values.get(column.id);
    if (value == null || value === "") {
      if (!column.autoName) column.name = "";
      column.autoName = true;
      continue;
    }
    // A caption must preserve the value exactly. Do not silently trim or
    // stringify a formatted number or a checkbox.
    if (column.type !== "text" || typeof value !== "string" ||
        value.trim() !== value || /[\r\n\t]/.test(value)) return;
    column.name = value;
    delete column.autoName;
  }
  // Reserve authored names first, including any that look like defaults.
  for (const [index, column] of columns.entries()) {
    if (!column.autoName) continue;
    if (!column.name || columns.some(other =>
      other !== column && other.name.toLocaleLowerCase() === column.name.toLocaleLowerCase())) {
      column.name = nextColumnName({ ...spec, columns }, index + 1);
    }
  }

  // Preserve rule order: row and column styles resolve by their relative age.
  const formatting = spec.formatting?.flatMap<TableFormatRule>(rule => {
    const { target, style } = rule;
    if (target.kind === "header" || target.kind === "headerCell") return [];
    if (!("rowId" in target) || target.rowId !== first.id) return [rule];
    return [{ style, target: target.kind === "row"
      ? { kind: "header" }
      : { kind: "headerCell", columnId: target.columnId } }];
  });
  const result = visualTableSpecSchema.safeParse({
    ...spec,
    columns,
    rows: rows.filter(row => row.id !== first.id),
    edits: spec.edits.filter(edit => edit.rowId !== first.id),
    ...(rowOrder && { rowOrder: rowOrder.slice(1) }),
    ...(formatting && { formatting }),
  });
  return result.success ? result.data : undefined;
}
