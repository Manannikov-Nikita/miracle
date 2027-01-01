import {
  nextColumnName,
  visualTableCaption,
  VISUAL_TABLE_LIMITS,
  type VisualTableColumn,
  type VisualTableSpec,
} from "../../shared/visual-table";
import { rebindVisualFormulaReferences } from "../../shared/visual-table-formula";

/** A manual table without headers stores the first row as column names. */
export function pasteTableCaptions(
  spec: VisualTableSpec,
  ids: readonly string[],
  values: readonly string[],
): VisualTableColumn[] {
  if (spec.headerRow !== false || spec.sourceResultSetId)
    throw new Error("Выберите ячейку в строке данных.");
  const positions = new Map(spec.columns.map((column, i) => [column.id, i]));
  const columns = spec.columns.slice();
  const targets = new Set<string>();
  for (const [i, name] of values.entries()) {
    const id = ids[i];
    const index = positions.get(id);
    if (index === undefined || targets.has(id))
      throw new Error("Столбцы таблицы изменились. Выберите ячейку заново.");
    targets.add(id);
    const column = columns[index];
    if (name === visualTableCaption(spec, column)) continue;
    if (/[\r\n\t]/.test(name))
      throw new Error("В первой строке нельзя сохранить переносы строк или табуляцию. Начните вставку со второй строки.");
    if (name.trim() !== name)
      throw new Error("В первой строке нельзя сохранить пробелы по краям. Уберите их или начните вставку со второй строки.");
    if (name.length > 200)
      throw new Error("Сократите значение в первой строке до 200 символов или начните вставку со второй строки.");
    const next = { ...column, name };
    if (name) delete next.autoName;
    else next.autoName = true;
    columns[index] = next;
  }
  if (columns.every((column, i) => column === spec.columns[i])) return spec.columns;

  // Reserve all authored names together so swaps are legal. Only blank
  // captions can give up their internal name to resolve a collision.
  const names = new Set<string>();
  for (const column of columns) {
    if (column.autoName) continue;
    const key = column.name.toLocaleLowerCase();
    if (names.has(key))
      throw new Error("Значения в первой строке служат названиями столбцов. Укажите разные названия или начните вставку со второй строки.");
    names.add(key);
  }
  for (const [index, column] of columns.entries()) {
    if (!column.autoName || (column.name && !names.has(column.name.toLocaleLowerCase()))) continue;
    columns[index] = { ...column, name: nextColumnName({ ...spec, columns }, index + 1) };
  }

  // Rebind formulas only. Renaming an automatic column here must not make
  // its newly allocated internal name visible in an otherwise empty cell.
  return columns.map(column => {
    if (!column.formula) return column;
    const formula = rebindVisualFormulaReferences(column.formula, spec.columns, columns);
    if (formula.length > VISUAL_TABLE_LIMITS.formulaLength)
      throw new Error("После вставки формула станет длиннее 2 000 символов. Сократите названия столбцов.");
    return formula === column.formula ? column : { ...column, formula };
  });
}
