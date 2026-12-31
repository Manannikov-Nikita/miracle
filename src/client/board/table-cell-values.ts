import type { VisualTableRow, VisualTableSpec } from "../../shared/visual-table";

/** Reading the selection must also work between an edit (or undo) and
 * the next evaluation. Only SQL and calculated values need the snapshot. */
export function tableCellValues(spec: VisualTableSpec) {
  const manual = new Map(spec.rows?.map(row => [row.id, row.values]));
  const computed = new Set(spec.columns.filter(column => column.formula?.trim()).map(column => column.id));
  const edits = new Map<string, Map<string, number>>();
  spec.edits.forEach(({ rowId, columnId }, index) => {
    const fields = edits.get(rowId) ?? new Map<string, number>();
    fields.set(columnId, index);
    edits.set(rowId, fields);
  });
  const editIndex = (rowId: string, columnId: string) => edits.get(rowId)?.get(columnId);
  const value = (row: VisualTableRow, columnId: string) => {
    const index = editIndex(row.id, columnId);
    if (index !== undefined) return spec.edits[index].value;
    const values = computed.has(columnId) ? row.values : manual.get(row.id) ?? row.values;
    return Object.hasOwn(values, columnId) ? values[columnId] : undefined;
  };
  return { editIndex, value };
}
