import {
  renameVisualTableColumn,
  visualTableSpecSchema,
  type VisualTableColumn,
  type VisualTableSpec,
} from "../../shared/visual-table";
import {
  normalizeVisualFormulaQuotes,
  parseVisualTableFormula,
  renameVisualFormulaReferences,
} from "../../shared/visual-table-formula";

/** Prepare the same immutable table for live preview and save validation. */
export function prepareSqlTableColumnCandidate(
  spec: VisualTableSpec,
  draft: VisualTableColumn,
): VisualTableSpec {
  const { id, name } = draft;
  const existing = spec.columns.find((item) => item.id === id);
  const renamed = existing ? renameVisualTableColumn(spec, id, name) : spec;
  const draftFormula = normalizeVisualFormulaQuotes(draft.formula?.trim() ?? "");
  const formula = existing?.sourceColumnId
    ? renamed.columns.find((item) => item.id === id)?.formula
    : existing
      ? renameVisualFormulaReferences(draftFormula, spec.columns, id, name) ||
        undefined
      : draftFormula || undefined;
  const column: VisualTableColumn = {
    ...existing,
    ...draft,
    type: existing?.sourceColumnId ? existing.type : draft.type,
    formula,
  };
  const candidate = visualTableSpecSchema.parse({
    ...renamed,
    columns: existing
      ? renamed.columns.map((item) => (item.id === id ? column : item))
      : [...renamed.columns, column],
  });
  for (const item of candidate.columns) {
    if (item.formula?.trim())
      parseVisualTableFormula(item.formula, candidate.columns);
  }
  return candidate;
}
