import { sortKeys } from "../../shared/table-sort";
import {
  rebindVisualTableColumns,
  visualTableErrorMessage,
  visualTableSpecSchema,
  type VisualTableColumn,
  type VisualTableSpec,
} from "../../shared/visual-table";
import {
  normalizeVisualFormulaQuotes,
  parseVisualTableFormula,
  visualFormulaDependencies,
} from "../../shared/visual-table-formula";
import type { TableSpec } from "../../shared/tableTypes";

export function lastVisibleColumn(
  columns: VisualTableColumn[],
  id: string,
  layout?: TableSpec,
) {
  return (
    !layout?.columns?.[id]?.hidden &&
    !columns.some(
      (item) => item.id !== id && !layout?.columns?.[item.id]?.hidden,
    )
  );
}

/** Recheck against the current schema on commit, not just when opening a menu. */
export function columnRemovalHint(
  columns: VisualTableColumn[],
  id: string,
  layout?: TableSpec,
) {
  const column = columns.find((item) => item.id === id);
  if (!column) return "Этот столбец уже удалён.";
  if (column.sourceColumnId) return "Исходный столбец SQL можно только скрыть.";
  if (columns.length <= 1 || lastVisibleColumn(columns, id, layout))
    return "Оставьте хотя бы один видимый столбец.";
  const { pivot, reshape } = layout ?? {};
  const required = pivot
    ? [pivot.row, pivot.column, pivot.value]
    : reshape?.kind === "melt"
      ? reshape.columns
      : reshape
        ? [...reshape.rows, reshape.column, reshape.value]
        : [];
  if (
    required.includes(id) ||
    ((pivot || reshape) && sortKeys(layout?.sort).some(key => key.column === id))
  )
    return "Столбец используется в преобразовании таблицы. Измените его настройки перед удалением.";
  try {
    const dependents = columns.filter((item) =>
      item.id !== id && item.formula?.trim()
        ? visualFormulaDependencies(
            parseVisualTableFormula(item.formula, columns),
          ).includes(id)
        : false,
    );
    if (dependents.length)
      return `Перед удалением измените формулы в столбцах ${dependents.map((item) => `«${item.name}»`).join(", ")}.`;
  } catch (failure) {
    return visualTableErrorMessage(failure);
  }
}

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
