import type { VisualTableSpec } from "../../shared/visual-table";

/** Resolve the drop against the full sheet, including hidden fields. */
export function moveTableColumn(
  spec: VisualTableSpec,
  fromId: string,
  toId: string,
  side: "before" | "after",
): VisualTableSpec {
  const columns = moveColumn(spec.columns, fromId, toId, side);
  return columns === spec.columns ? spec : { ...spec, columns };
}

export function moveColumn<T extends { id: string }>(
  items: T[],
  fromId: string,
  toId: string,
  side: "before" | "after",
): T[] {
  const from = items.findIndex(({ id }) => id === fromId);
  const anchor = items.findIndex(({ id }) => id === toId);
  if (from < 0 || anchor < 0 || from === anchor) return items;

  // Removing the dragged column shifts any later anchor one slot left.
  const to = anchor + Number(side === "after") - Number(from < anchor);
  if (from === to) return items;
  const columns = [...items];
  const [moved] = columns.splice(from, 1);
  columns.splice(to, 0, moved);
  return columns;
}
