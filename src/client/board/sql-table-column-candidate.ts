import { packSort, sortKeys } from "../../shared/table-sort";
import {
  rebindVisualTableColumns,
  visualTableBoolean,
  visualTableErrorMessage,
  visualTableSpecSchema,
  type VisualTableColumn,
  type VisualTableScalar,
  type VisualTableSpec,
} from "../../shared/visual-table";
import { parseSqlTableCell } from "../../shared/visual-table-cells";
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

export function columnRemovalHint(
  columns: VisualTableColumn[],
  id: string,
  layout?: TableSpec,
) {
  return columnsRemovalHint(columns, new Set([id]), layout);
}

export function columnsRemovalHint(
  columns: VisualTableColumn[],
  ids: ReadonlySet<string>,
  layout?: TableSpec,
): string | undefined {
  if (!ids.size) return "Выберите столбцы для удаления.";
  const removed = columns.filter(item => ids.has(item.id));
  if (removed.length !== ids.size) return "Этот столбец уже удалён.";
  if (removed.some(item => item.sourceColumnId)) return "Исходный столбец SQL можно только скрыть.";
  const remaining = columns.filter(item => !ids.has(item.id));
  const visible = (column: VisualTableColumn) => !layout?.columns?.[column.id]?.hidden;
  if (!remaining.length || (removed.some(visible) && !remaining.some(visible)))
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
    required.some(id => ids.has(id)) ||
    ((pivot || reshape) && sortKeys(layout?.sort).some(key => ids.has(key.column)))
  )
    return "Столбец используется в преобразовании таблицы. Измените его настройки перед удалением.";
  try {
    // Resolve against the original names, which can shadow a surviving ID.
    const dependents = remaining.filter(item => {
      if (!item.formula?.trim()) return false;
      const formula = parseVisualTableFormula(item.formula, columns);
      return visualFormulaDependencies(formula).some(id => ids.has(id));
    });
    if (dependents.length)
      return `Перед удалением измените формулы в столбцах ${dependents.map((item) => `«${item.name}»`).join(", ")}.`;
  } catch (failure) {
    return visualTableErrorMessage(failure);
  }
}

/** Recheck the whole selection against the current schema on commit. */
export function removeTableColumns(
  spec: VisualTableSpec,
  ids: ReadonlySet<string>,
  layout?: TableSpec,
): VisualTableSpec {
  const reason = columnsRemovalHint(spec.columns, ids, layout);
  if (reason) throw new Error(reason);
  const columns = spec.columns.filter(column => !ids.has(column.id));
  // Schema normalization also prunes column, cell and header-cell formatting.
  return visualTableSpecSchema.parse({
    ...spec,
    columns: rebindVisualTableColumns(spec.columns, columns),
    rows: spec.rows?.map(row => ({
      ...row,
      values: Object.fromEntries(Object.entries(row.values).filter(([id]) => !ids.has(id))),
    })),
    edits: spec.edits.filter(edit => !ids.has(edit.columnId)),
    filters: spec.filters?.filter(filter => !ids.has(filter.columnId)),
    sort: packSort(sortKeys(spec.sort).filter(key => !ids.has(key.columnId))),
  });
}

/** Convert the current cells of one column without changing the undo snapshot.
 * The evaluator reads base values before applying edits, including clears. */
export function convertColumnValues(spec: VisualTableSpec, column: VisualTableColumn): VisualTableSpec {
  const { id, type, name } = column;
  const previous = spec.columns.find(item => item.id === id);
  if (!previous || previous.sourceColumnId || previous.type === type) return spec;

  const convert = (value: VisualTableScalar, filter = false) => {
    if (type === "number" && typeof value === "boolean") return value ? "1" : "0";
    try {
      const parsed = parseSqlTableCell(value, type);
      if (filter && parsed === null) throw new Error("Укажите значение для сравнения.");
      return parsed;
    } catch (error) {
      const hint = filter ? "Проверьте значение фильтра" : "Проверьте значения в ячейках";
      throw new Error(`${hint} столбца «${name}». ${visualTableErrorMessage(error)}`);
    }
  };
  const overridden = new Set<string>();
  const edits = spec.edits.map(edit => {
    if (edit.columnId !== id) return edit;
    overridden.add(edit.rowId);
    return { ...edit, value: convert(edit.value) };
  });
  const rows = spec.rows?.map(row => {
    if (!Object.hasOwn(row.values, id)) return row;
    const values = { ...row.values };
    if (overridden.has(row.id)) delete values[id];
    else values[id] = convert(values[id]);
    return { ...row, values };
  });
  // Comparisons use typed operands. Substring filters always match text.
  const filters = spec.filters?.map(filter => {
    if (filter.columnId !== id || filter.value === undefined ||
        filter.op === "contains" || filter.op === "isNull" || filter.op === "notNull") return filter;
    const raw = previous.type === "boolean" && type === "number"
      ? visualTableBoolean(filter.value) ?? filter.value : filter.value;
    return { ...filter, value: String(convert(raw, true)) };
  });
  return { ...spec, rows, edits, filters };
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
    ...convertColumnValues(spec, column),
    columns: rebindVisualTableColumns(spec.columns, columns, id),
  });
  for (const item of candidate.columns) {
    if (item.formula?.trim())
      parseVisualTableFormula(item.formula, candidate.columns);
  }
  return candidate;
}
