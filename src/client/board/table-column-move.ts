import type { VisualTableSpec } from "../../shared/visual-table";

/** Resolve the drop against the full sheet, including hidden fields. */
export function moveTableColumn(
  spec: VisualTableSpec,
  fromId: string,
  toId: string,
  side: "before" | "after",
): VisualTableSpec {
  const from = spec.columns.findIndex(({ id }) => id === fromId);
  const anchor = spec.columns.findIndex(({ id }) => id === toId);
  if (from < 0 || anchor < 0 || from === anchor) return spec;

  // Removing the dragged column shifts any later anchor one slot left.
  const to = anchor + Number(side === "after") - Number(from < anchor);
  if (from === to) return spec;
  const columns = [...spec.columns];
  const [moved] = columns.splice(from, 1);
  columns.splice(to, 0, moved);
  return { ...spec, columns };
}
