import {
  rebindVisualTableColumns,
  visualTableSpecSchema,
  type VisualTableColumn,
  type VisualTableSpec,
} from "../../shared/visual-table";
import {
  normalizeVisualFormulaQuotes,
  parseVisualTableFormula,
} from "../../shared/visual-table-formula";

/** Prepare the same immutable table for live preview and save validation. */
export function prepareSqlTableColumnCandidate(
  spec: VisualTableSpec,
  draft: VisualTableColumn,
): VisualTableSpec {
  const { id, name } = draft;
  const existing = spec.columns.find((item) => item.id === id);
  const column: VisualTableColumn = {
    ...existing,
    ...draft,
    name: name.trim(),
    type: existing?.sourceColumnId ? existing.type : draft.type,
    formula: existing?.sourceColumnId
      ? existing.formula
      : normalizeVisualFormulaQuotes(draft.formula?.trim() ?? "") || undefined,
  };
  const columns = existing
    ? spec.columns.map((item) => (item.id === id ? column : item))
    : [...spec.columns, column];
  const candidate = visualTableSpecSchema.parse({
    ...spec,
    columns: rebindVisualTableColumns(spec.columns, columns, id),
  });
  for (const item of candidate.columns) {
    if (item.formula?.trim())
      parseVisualTableFormula(item.formula, candidate.columns);
  }
  return candidate;
}
