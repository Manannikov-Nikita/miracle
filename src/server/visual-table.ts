import { requireTableSlot, withTableSlot, type TableSlot } from "./table-scheduler.js";
import { openDuckDB } from "./memory-budget.js";
import {
  DuckDBDecimalValue,
  DuckDBScalarFunction,
  HUGEINT,
  VARCHAR,
  type DuckDBConnection,
  type DuckDBResultReader,
} from "@duckdb/node-api";
import { Decimal } from "decimal.js";
import { setImmediate as yieldImmediate } from "node:timers/promises";
import type { Cell, ResultSet } from "../shared/types.js";
import { isDateColumn } from "../shared/column-types.js";
import { dateValue } from "../shared/date-values.js";
import { sortKeys } from "../shared/table-sort.js";
import {
  VISUAL_TABLE_LIMITS as limits,
  VISUAL_TABLE_VALUE_UNSUPPORTED,
  isVisualTableNumeric,
  visualTableBoolean,
  createResultVisualTable,
  orderedManualRows,
  originalVisualTableRowOrder,
  visualTableSourceSchema,
  visualTableSpecSchema,
  type VisualTableColumn,
  type VisualTableResult,
  type VisualTableScalar,
  type VisualTableSpec,
} from "../shared/visual-table.js";
import {
  isVisualTablePatternOperator,
  parseVisualTableFormula,
  visualFormulaDependencies,
  type VisualFormulaNode,
} from "../shared/visual-table-formula.js";
import {
  inferVisualFormulaType,
  visualFormulaCatalog,
  visualFormulaInteger,
} from "../shared/visual-formula-catalog.js";

export interface EvaluateVisualTableInput {
  table: VisualTableSpec;
  /** Full-sheet consumers that need row identity after filtering and sorting. */
  includeRowIds?: boolean;
  slot?: TableSlot;
  source?: { result: ResultSet; rows: Cell[][] };
  offset?: number;
  limit?: number;
  rangeColumns?: string[];
  /** Validate all computed values (even filtered rows) before saving a formula. */
  validateAll?: boolean;
  /** Also report the formula's value before a manual override is applied. */
  previewColumnId?: string;
  signal?: AbortSignal;
}
const quote = (value: string) => `"${value.replaceAll('"', '""')}"`;
const issue = (message: string, statusCode = 422) =>
  Object.assign(new Error(message), { statusCode });
const unsupportedValue = (message: string) =>
  Object.assign(issue(message), { code: VISUAL_TABLE_VALUE_UNSUPPORTED });
const executionMs = 15000;
const maxExpressionBytes = 256 * 1024;
const maxCompiledSqlBytes = 1024 * 1024;
const nonFiniteReason =
  'результат не является конечным числом. При делении на ноль используйте, например, "Сумма" / NULLIF("Количество", 0), чтобы получить пустое значение.';
const unsafeIntegerReason = "результат нельзя представить без потери точности.";
const tooLongReason = "результат превышает 10 000 символов.";
function joinSql(parts: string[], maximum = maxExpressionBytes): string {
  let bytes = 0;
  for (const part of parts) {
    bytes += Buffer.byteLength(part);
    if (bytes > maximum)
      throw issue(
        "Формулы слишком сложные: превышен допустимый размер SQL. Разделите вычисления на несколько столбцов.",
      );
  }
  return parts.join("");
}
function alwaysNull(
  node: VisualFormulaNode,
  nullColumns: ReadonlySet<string>,
): boolean {
  if (node.kind === "literal") return node.value === null;
  if (node.kind === "column") return nullColumns.has(node.id);
  if (node.kind !== "call") return false;
  const isNull = (arg: VisualFormulaNode) => alwaysNull(arg, nullColumns);
  if (node.name === "if") return node.args.slice(1).every(isNull);
  if (["nullif", "min", "max"].includes(node.name)) return isNull(node.args[0]);
  if (["coalesce", "least", "greatest"].includes(node.name))
    return node.args.every(isNull);
  return false;
}
function decimal(value: VisualTableScalar): Decimal {
  if (value === null || !isVisualTableNumeric(value))
    throw unsupportedValue(
      "Число не поддерживается без потери точности. Используйте десятичную строку.",
    );
  const parsed = new Decimal(String(value).trim());
  if (
    !parsed.isFinite() ||
    Math.max(0, parsed.e + 1) + parsed.decimalPlaces() > 38 ||
    parsed.decimalPlaces() > 38
  )
    throw unsupportedValue(
      "Число превышает поддерживаемую точность DuckDB: 38 десятичных разрядов.",
    );
  return parsed;
}
function numericType(values: Iterable<VisualTableScalar>): string {
  let integers = 1,
    scale = 0;
  for (const value of values) {
    if (value === null) continue;
    const parsed = decimal(value);
    integers = Math.max(integers, parsed.e + 1);
    scale = Math.max(scale, parsed.decimalPlaces());
  }
  if (integers + scale > 38)
    throw unsupportedValue(
      "Столбец содержит числа, которые нельзя совместить без потери точности.",
    );
  return `DECIMAL(${Math.max(1, integers + scale)},${scale})`;
}
function inputValue(
  value: Cell | undefined,
  column: VisualTableColumn,
): VisualTableScalar {
  if (value === undefined || value === null) return null;
  if (column.type === "number") {
    decimal(value as VisualTableScalar);
    return String(value);
  }
  if (column.type === "boolean") {
    const parsed = visualTableBoolean(value);
    if (parsed === undefined)
      throw unsupportedValue(
        `«${column.name}»: ожидается логическое значение.`,
      );
    return parsed;
  }
  const text =
    typeof value === "string"
      ? value
      : typeof value === "object"
        ? JSON.stringify(value)
        : String(value);
  if (text.length > limits.cellLength)
    throw unsupportedValue(
      `«${column.name}»: значение превышает 10 000 символов.`,
    );
  return text;
}

// Older VisualTableSpec snapshots stored these newly recognized numeric types
// as text. Keep their saved type so existing edits and formulas still apply.
const legacyTextSourceType =
  /^(?:(?:Nullable|LowCardinality)\(\s*)*(?:FLOAT|U?HUGEINT|U(?:BIGINT|SMALLINT|TINYINT|INTEGER))(?=\s*(?:[(),]|$))/i;

function validateInput(input: EvaluateVisualTableInput) {
  const table = visualTableSpecSchema.parse(input.table);
  const offset = input.offset ?? 0,
    limit = input.limit ?? limits.pageSize;
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset > limits.sourceRows + limits.manualRows ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > limits.maxPageSize
  )
    throw issue("Неверный диапазон строк таблицы.");
  if (table.sourceResultSetId) {
    const source = input.source;
    if (!source || source.result.id !== table.sourceResultSetId)
      throw issue("Для таблицы переданы данные другого снимка.");
    const { result, rows } = source;
    if (
      !Number.isSafeInteger(result.rowCount) ||
      result.rowCount < 0 ||
      !Number.isSafeInteger(result.byteCount) ||
      result.byteCount < 0 ||
      result.rowCount > limits.sourceRows ||
      result.byteCount > limits.sourceBytes ||
      result.rowCount * result.columns.length > limits.sourceCells
    )
      throw issue(
        "Для таблицы допустимы 50 000 строк, 20 MiB и 1 000 000 ячеек. Сократите результат в SQL.",
      );
    if (table.sourceSchema !== visualTableSourceSchema(result.columns))
      throw issue("Столбцы таблицы не соответствуют схеме исходных данных.");
    if (
      rows.length !== result.rowCount ||
      rows.some((row) => row.length !== result.columns.length)
    )
      throw issue("Снимок неполный. Повторите исходный SQL.");
    if (new Set(result.columns.map((c) => c.id)).size !== result.columns.length)
      throw issue("В снимке повторяются идентификаторы столбцов.");
    const originalColumns = createResultVisualTable(result).columns;
    const sourceColumns = new Map(
      result.columns.map((column, index) => [
        column.id,
        { type: originalColumns[index].type, nativeType: column.type },
      ]),
    );
    for (const column of table.columns)
      if (column.sourceColumnId) {
        const original = sourceColumns.get(column.sourceColumnId);
        if (!original) throw issue("Исходный столбец не найден в снимке.");
        const legacyText =
          column.type === "text" &&
          original.type === "number" &&
          legacyTextSourceType.test(original.nativeType);
        if (original.type !== column.type && !legacyText)
          throw issue(
            "Тип исходного столбца нельзя менять. Добавьте вычисляемый столбец.",
          );
      }
    if (
      table.rows?.some(
        ({ beforeSourceIndex }) =>
          beforeSourceIndex !== undefined && beforeSourceIndex >= result.rowCount,
      )
    )
      throw issue("Добавленная строка ссылается на отсутствующую строку снимка.");
    const manualRows = new Set(table.rows?.map((row) => row.id));
    if (table.rowOrder && table.rowOrder.length !== result.rowCount + manualRows.size)
      throw issue("Порядок строк не соответствует размеру снимка SQL.");
    for (const edit of table.edits)
      if (
        !manualRows.has(edit.rowId) &&
        Number(edit.rowId.slice(result.id.length + 1)) >= result.rowCount
      )
        throw issue(
          "Локальная правка ссылается на отсутствующую строку снимка.",
        );
  } else if (input.source)
    throw issue("Собственная таблица не должна содержать снимок SQL.");
  return { table, offset, limit };
}

function compile(
  table: VisualTableSpec,
  types: Map<string, string>,
  offset: number,
  limit: number,
  order: { columnId: string; direction: "asc" | "desc"; byDate: boolean }[],
  rangeColumnIds: string[] = [],
  validateAll = false,
  previewColumnId?: string,
  snapshot = false,
) {
  const parameters: VisualTableScalar[] = [];
  const bind = (value: VisualTableScalar) => {
    parameters.push(value);
    return `$${parameters.length}`;
  };
  const alias = new Map(table.columns.map((c, i) => [c.id, quote(`c_${i}`)]));
  const typed = (value: VisualTableScalar, type: string) =>
    `CAST(${bind(value)} AS ${type})`;
  const numberLiteral = (value: string) => typed(value, numericType([value]));
  let compiledBytes = 0;
  const retainSql = (sql: string) => {
    compiledBytes += Buffer.byteLength(sql);
    if (compiledBytes > maxCompiledSqlBytes)
      throw issue(
        "Формулы слишком сложные: превышен допустимый размер SQL. Разделите вычисления на несколько таблиц.",
      );
    return sql;
  };
  const ctes: string[] = [];
  const addCte = (sql: string) => ctes.push(retainSql(sql));
  addCte(
    `source AS (\n  SELECT "__row_id", "__order", ${table.columns.map((c) => `CAST(${alias.get(c.id)} AS ${types.get(c.id)}) AS ${alias.get(c.id)}`).join(", ")}\n  FROM visual_source\n)`,
  );
  let current = "source",
    stage = 0;
  const precisionChecks: Array<{ source: string; expression: string }> = [];
  const checkFloatingOperands = (...expressions: string[]) => {
    for (const expression of expressions)
      precisionChecks.push({
        source: current,
        expression: retainSql(expression),
      });
  };
  const exactEditChecks: string[] = [];
  const commonTypeChecks: string[] = [];
  const canonicalNumber = (sql: string) =>
    joinSql([
      "(CASE WHEN contains(CAST(",
      sql,
      " AS VARCHAR), '.') THEN rtrim(rtrim(CAST(",
      sql,
      " AS VARCHAR), '0'), '.') ELSE CAST(",
      sql,
      " AS VARCHAR) END)",
    ]);
  // Check the common-type conversion by casting back to the operand's type.
  // This catches scale loss while treating 1e-8 and 0.00000001 as equal.
  function checkCommonType(
    args: string[],
    target: string,
    floatingOnly = false,
  ) {
    if (!args.length) return;
    const differences = args.map((arg) => {
      const roundTrip = joinSql([
        "cast_to_type(cast_to_type(",
        arg,
        ", ",
        target,
        "), ",
        arg,
        ")",
      ]);
      return joinSql([
        canonicalNumber(roundTrip),
        " IS DISTINCT FROM ",
        canonicalNumber(arg),
      ]);
    });
    const changed = joinSql(
      differences.flatMap((sql, i) => (i ? [" OR ", sql] : [sql])),
    );
    const bad = floatingOnly
      ? joinSql([
          "CASE WHEN typeof(",
          target,
          ") IN ('FLOAT', 'DOUBLE') THEN (",
          changed,
          ") ELSE FALSE END",
        ])
      : changed;
    commonTypeChecks.push(
      retainSql(
        joinSql([
          "(SELECT COALESCE(BOOL_OR(bad), FALSE) FROM (SELECT ",
          bad,
          " AS bad FROM ",
          current,
          ") coerced)",
        ]),
      ),
    );
  }
  const nonNullOverrides = new Set(
    table.edits
      .filter((edit) => edit.value !== null)
      .map((edit) => edit.columnId),
  );
  // calculate() visits dependencies first. Remember their NULL status instead
  // of walking each shared subgraph again for every consumer.
  const nullColumns = new Set<string>();
  const nullExpression = (node: VisualFormulaNode) =>
    alwaysNull(node, nullColumns);
  // Avoid a separate precision query for text searches, text lists and
  // boolean conditions. Unknown or mixed types still need the round trip.
  function needsPrecisionCheck(args: VisualFormulaNode[]) {
    let common: "text" | "boolean" | undefined;
    for (const arg of args) {
      if (nullExpression(arg)) continue;
      const type = inferVisualFormulaType(arg, table.columns);
      if (!type || type === "number" || (common && type !== common))
        return true;
      common = type;
    }
    return false;
  }
  // Precision checks run in separate SELECTs. Preserve short-circuit evaluation
  // in those SELECTs as well as in the actual formula.
  const when = (condition: string | undefined, sql: string) =>
    condition ? joinSql(["CASE WHEN ", condition, " THEN ", sql, " END"]) : sql;
  const list = (items: string[]) =>
    joinSql(items.flatMap((item, index) => (index ? [", ", item] : [item])));
  function render(
    node: VisualFormulaNode,
    insideWindow = false,
    condition?: string,
  ): string {
    const child = (arg: VisualFormulaNode) =>
      render(arg, insideWindow, condition);
    const checked = (sql: string) => when(condition, sql);
    switch (node.kind) {
      case "column":
        return alias.get(node.id)!;
      case "number":
        return numberLiteral(node.value);
      case "literal":
        return bind(node.value);
      case "unary": {
        const value = child(node.value);
        if (node.op === "IS NULL") return joinSql(["(", value, " IS NULL)"]);
        return joinSql(["(", node.op === "NOT" ? "NOT " : node.op, value, ")"]);
      }
      case "in":
      case "between": {
        const args =
          node.kind === "in"
            ? [node.value, ...node.values]
            : [node.value, node.low, node.high];
        const operands = args.map(child);
        if (needsPrecisionCheck(args))
          checkCommonType(
            operands.filter((_, i) => !nullExpression(args[i])).map(checked),
            joinSql(["COALESCE(", list(operands), ")"]),
          );
        return node.kind === "in"
          ? joinSql(["(", operands[0], " IN (", list(operands.slice(1)), "))"])
          : joinSql([
              "(",
              operands[0],
              " BETWEEN ",
              operands[1],
              " AND ",
              operands[2],
              ")",
            ]);
      }
      case "binary": {
        const left = child(node.left),
          right = child(node.right);
        if (node.op === "/")
          checkFloatingOperands(checked(left), checked(right));
        const expression = joinSql(["(", left, " ", node.op, " ", right, ")"]);
        if (["AND", "OR", "||"].includes(node.op)) return expression;
        // Pattern matching doesn't coerce the two strings to the boolean
        // result type. Only the operator is emitted, the pattern stays bound.
        if (isVisualTablePatternOperator(node.op)) return expression;
        const comparison = ["=", "!=", "<>", "<", ">", "<=", ">="].includes(
          node.op,
        );
        if (comparison && !needsPrecisionCheck([node.left, node.right]))
          return expression;
        checkCommonType(
          [left, right]
            .filter(
              (_, index) => !nullExpression(index ? node.right : node.left),
            )
            .map(checked),
          comparison
            ? joinSql(["COALESCE(", left, ", ", right, ")"])
            : expression,
          node.op === "*",
        );
        return expression;
      }
      case "call": {
        if (insideWindow && node.window)
          throw issue("Нельзя вкладывать агрегатные функции друг в друга.");
        const args: string[] = [];
        const selected: string[] = [];
        const argumentTypes = visualFormulaCatalog.get(
          node.name,
        )?.argumentTypes;
        const commonType =
          ["if", "coalesce", "least", "greatest", "nullif"].includes(
            node.name,
          ) &&
          needsPrecisionCheck(
            node.name === "if" ? node.args.slice(1) : node.args,
          );
        // A window function computes over the entire input set, even if an IF
        // above it only consumes the window result on some rows.
        let active = node.window ? undefined : condition;
        for (const [index, arg] of node.args.entries()) {
          if (argumentTypes?.[index] === "precision") {
            // Literal and range are validated in the shared function catalog.
            args.push(typed(visualFormulaInteger(arg)!, "INTEGER"));
            continue;
          }
          if (node.name === "if" && index > 0) {
            active = when(
              condition,
              joinSql([
                "(",
                args[0],
                index === 1 ? ") IS TRUE" : ") IS NOT TRUE",
              ]),
            );
          } else if (node.name === "coalesce" && index > 0) {
            active = when(active, joinSql(["(", args[index - 1], ") IS NULL"]));
          }
          let sql = render(arg, insideWindow || node.window, active);
          if (argumentTypes?.[index] === "integer") {
            // A plain BIGINT cast rounds non-integral offsets silently.
            sql = joinSql([
              "(CASE WHEN ",
              sql,
              " <> TRUNC(",
              sql,
              ") THEN error('",
              node.name.toUpperCase(),
              " ожидает целое число в аргументе №",
              String(index + 1),
              ".') ELSE CAST(",
              sql,
              " AS BIGINT) END)",
            ]);
          }
          args.push(sql);
          if (
            commonType &&
            !(node.name === "if" && index === 0) &&
            !nullExpression(arg)
          )
            selected.push(when(active, sql));
        }
        if (["avg", "sqrt", "power"].includes(node.name))
          checkFloatingOperands(...(node.window ? args : args.map(checked)));
        const expression = joinSql([
          node.name.toUpperCase(),
          "(",
          list(args),
          ")",
          node.window ? " OVER ()" : "",
        ]);
        if (commonType) {
          checkCommonType(
            selected,
            node.name === "nullif"
              ? joinSql(["COALESCE(", list(args), ")"])
              : expression,
          );
        }
        return expression;
      }
    }
  }
  function applyEdits(columns: VisualTableColumn[], nullOnly = false) {
    const replacements: string[] = [];
    for (const column of columns) {
      const edits = table.edits.filter((edit) => edit.columnId === column.id);
      if (!edits.length) continue;
      const checks: string[] = [];
      const branches = edits.map((edit) => {
        const row = bind(edit.rowId);
        const value = bind(
          column.type === "number" && edit.value !== null
            ? decimal(edit.value).toFixed()
            : edit.value,
        );
        if (column.type === "number")
          checks.push(
            retainSql(
              `WHEN "__row_id" = ${row} THEN ${canonicalNumber(`CAST(${alias.get(column.id)!} AS ${types.get(column.id)!})`)} IS DISTINCT FROM ${canonicalNumber(`CAST(${value} AS VARCHAR)`)}`,
            ),
          );
        return retainSql(
          `WHEN "__row_id" = ${row} THEN CAST(${value} AS ${types.get(column.id)!})`,
        );
      });
      const field = alias.get(column.id)!;
      const fallback = nullOnly
        ? `CAST(${field} AS ${types.get(column.id)!})`
        : field;
      replacements.push(
        joinSql([
          "CASE ",
          ...branches.flatMap((branch, i) => (i ? [" ", branch] : [branch])),
          ` ELSE ${fallback} END AS ${field}`,
        ]),
      );
      if (checks.length)
        exactEditChecks.push(
          retainSql(
            joinSql([
              "(SELECT COALESCE(BOOL_OR(CASE ",
              ...checks.flatMap((check, i) => (i ? [" ", check] : [check])),
              ` ELSE FALSE END), FALSE) FROM edits_${stage + 1})`,
            ]),
          ),
        );
    }
    if (!replacements.length) return;
    const next = `edits_${++stage}`;
    addCte(
      joinSql(
        [
          `${next} AS (\n  SELECT * REPLACE (`,
          ...replacements.flatMap((replacement, i) =>
            i ? [", ", replacement] : [replacement],
          ),
          `) FROM ${current}\n)`,
        ],
        maxCompiledSqlBytes,
      ),
    );
    current = next;
  }
  applyEdits(table.columns.filter((c) => !c.formula?.trim()));
  const formulas = new Map(
    table.columns
      .filter((c) => c.formula?.trim())
      .map((c) => [
        c.id,
        { column: c, ast: parseVisualTableFormula(c.formula!, table.columns) },
      ]),
  );
  if (previewColumnId !== undefined && !formulas.has(previewColumnId))
    throw issue("Для предпросмотра выберите столбец с формулой.");
  const previewColumn =
    previewColumnId &&
    table.edits.some((edit) => edit.columnId === previewColumnId)
      ? formulas.get(previewColumnId)?.column
      : undefined;
  const rawTypes: { column: VisualTableColumn; sql: string }[] = [];
  const resolving = new Set<string>(),
    resolved = new Set<string>();
  function calculate(id: string) {
    if (resolved.has(id)) return;
    if (resolving.has(id))
      throw issue("Циклическая зависимость между формулами столбцов.");
    resolving.add(id);
    const { column, ast } = formulas.get(id)!;
    for (const dependency of visualFormulaDependencies(ast))
      if (formulas.has(dependency)) calculate(dependency);
    const nullOnly = nullExpression(ast);
    if (!nonNullOverrides.has(id) && nullOnly) nullColumns.add(id);
    const next = `calculation_${++stage}`;
    addCte(
      `${next} AS (\n  SELECT * REPLACE (${render(ast)} AS ${alias.get(id)}) FROM ${current}\n)`,
    );
    current = next;
    if (!nullOnly && table.edits.some((edit) => edit.columnId === id)) {
      // Some type pairs fail to bind the override's CASE at all. Give a
      // column-specific diagnostic before DuckDB sees that generated SQL.
      const inferred = inferVisualFormulaType(ast, table.columns);
      if (inferred) validateColumnType(column, inferred);
      // CASE can promote an unedited formula to the type of the override.
      // Ask the binder for its original type without reading a second copy
      // of the values, including when every row is filtered or overridden.
      rawTypes.push({
        column,
        sql: `(SELECT ${alias.get(id)} FROM ${current} LIMIT 0)`,
      });
    }
    if (previewColumn?.id === id) {
      // The visible data, dependent formulas, filters and row order must still
      // reflect edits. Keep the unedited result for the preview alongside it.
      addCte(
        `before_override AS (SELECT *, ${alias.get(id)} AS "__formula_value" FROM ${current})`,
      );
      current = "before_override";
    }
    applyEdits([column], nullOnly);
    resolving.delete(id);
    resolved.add(id);
  }
  for (const id of formulas.keys()) calculate(id);
  const beforeFilters = current;
  const conditions = (table.filters ?? []).map((filter) => {
    const column = table.columns.find((c) => c.id === filter.columnId)!;
    const name = alias.get(column.id)!;
    if (filter.op === "isNull" || filter.op === "notNull")
      return `${name} IS ${filter.op === "notNull" ? "NOT " : ""}NULL`;
    if (filter.op === "contains")
      return `contains(lower(CAST(${name} AS VARCHAR)), lower(${bind(filter.value!)}))`;
    let value: VisualTableScalar = filter.value!;
    let sqlValue: string;
    if (column.type === "number") sqlValue = numberLiteral(String(value));
    else if (column.type === "boolean") {
      if (!["true", "false"].includes(String(value).toLowerCase()))
        throw issue("Для логического фильтра укажите true или false.");
      value = String(value).toLowerCase() === "true";
      sqlValue = typed(value, "BOOLEAN");
    } else sqlValue = bind(value);
    if (column.type === "number")
      checkCommonType([name, sqlValue], `COALESCE(${name}, ${sqlValue})`);
    if (filter.op === "neq" && filter.includeNull)
      return `${name} IS DISTINCT FROM ${sqlValue}`;
    return `${name} ${{ eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=" }[filter.op]} ${sqlValue}`;
  });
  if (conditions.length) {
    addCte(
      `filtered AS (\n  SELECT * FROM ${current}\n  WHERE ${conditions.join(" AND ")}\n)`,
    );
    current = "filtered";
  }
  const prefix = joinSql(
    ["WITH\n", ...ctes.flatMap((cte, i) => (i ? [",\n", cte] : [cte])), "\n"],
    maxCompiledSqlBytes,
  );
  // Use the original numeric row order to keep ties stable across pages.
  const orderKeys = [];
  for (const { columnId, direction, byDate } of order) {
    const field = `${current}.${alias.get(columnId)}`;
    if (byDate) orderKeys.push(`${field} IS NULL`);
    const key = byDate
      ? `miracle_date_order(CAST(${field} AS VARCHAR))`
      : field;
    orderKeys.push(`${key} ${direction.toUpperCase()} NULLS LAST`);
  }
  orderKeys.push(`${current}."__order"`);
  const rowOrder = orderKeys.join(", ");
  const previewField = previewColumn ? ', "__formula_value"' : "";
  const page = snapshot ? "" : `\nLIMIT ${limit} OFFSET ${offset}`;
  const sql = `${prefix}SELECT "__row_id", ${table.columns.map((c) => `${alias.get(c.id)} AS ${quote(c.name)}`).join(", ")}${previewField}\nFROM ${current}\nORDER BY ${rowOrder}${page};`;
  const summaries = table.columns.filter(
    (c) => c.summary && c.summary !== "none",
  );
  const rangeColumns = table.columns.filter(
    (c) => c.type === "number" && rangeColumnIds.includes(c.id),
  );
  const summaryFields = [
    'COUNT(*) AS "__count"',
    ...summaries.map(
      (c) =>
        `${c.summary!.toUpperCase()}(${alias.get(c.id)}) AS ${quote(c.name)}`,
    ),
    ...rangeColumns.flatMap((c) => [
      `MIN(${alias.get(c.id)})`,
      `MAX(${alias.get(c.id)})`,
    ]),
  ];
  const totals = `SELECT ${summaryFields.join(", ")} FROM ${current}`;
  // Validate before filtering and pagination. Report just the first failing
  // source row per formula, never all rows or their potentially large values.
  const validationFields: string[] = [];
  const validations: {
    column: VisualTableColumn;
    index: number;
    reason: string;
  }[] = [];
  if (validateAll) {
    for (const { column } of formulas.values()) {
      const field = alias.get(column.id)!;
      const check = (invalid: string, reason: string) => {
        validations.push({ column, index: validationFields.length, reason });
        validationFields.push(`MIN(CASE WHEN ${invalid} THEN "__order" END)`);
      };
      if (column.type === "text") {
        check(tooLong(field), tooLongReason);
      } else if (column.type === "number") {
        // Disambiguate isfinite(NULL) from date/timestamp overloads. This
        // conversion is used only for the guard, never for the result.
        const numeric = `CAST(${field} AS DOUBLE)`;
        check(`NOT isfinite(${numeric})`, nonFiniteReason);
        check(
          `typeof(${field}) IN ('FLOAT', 'DOUBLE') AND isfinite(${numeric})
           AND ABS(${numeric}) > 9007199254740991`,
          unsafeIntegerReason,
        );
      } else {
        // Force evaluation of boolean formulas to catch hidden runtime errors.
        validationFields.push(`MIN(${field})`);
      }
    }
  }
  const summarySql = validationFields.length
    ? `${prefix}SELECT * FROM (${totals}) t CROSS JOIN (SELECT ${validationFields.join(", ")} FROM ${beforeFilters}) v;`
    : `${prefix}${totals};`;
  for (const column of summaries)
    if (column.summary === "avg") checkFloatingOperands(alias.get(column.id)!);
  // DuckDB division/AVG/SQRT/POWER use floating point. Reject operands with
  // more than 15 significant decimal digits instead of silently narrowing them.
  const risk = `(ABS(v) > 9007199254740991 OR LENGTH(TRIM(REGEXP_REPLACE(CAST(v AS VARCHAR), '[^0-9]', '', 'g'), '0')) > 15)`;
  // Distinguish invalid operands (e.g. AVG of 1/0) from loss of precision.
  // The maximum reports non-finite values first, without a second scan.
  const operandChecks = precisionChecks.map((check) =>
    retainSql(
      joinSql([
        `(SELECT MAX(CASE WHEN NOT isfinite(CAST(v AS DOUBLE)) THEN 2 WHEN ${risk} THEN 1 ELSE 0 END) FROM (SELECT `,
        check.expression,
        ` AS v FROM ${check.source}) precise)`,
      ]),
    ),
  );
  const checks = [...exactEditChecks, ...commonTypeChecks];
  const precisionSql =
    checks.length || operandChecks.length || rawTypes.length
      ? joinSql(
          [
            prefix,
            "SELECT GREATEST(0, CASE WHEN ",
            ...(checks.length ? [] : ["FALSE"]),
            ...checks.flatMap((check, i) => (i ? [" OR ", check] : [check])),
            " THEN 1 ELSE 0 END",
            ...operandChecks.flatMap((check) => [", ", check]),
            ") AS risk",
            ...rawTypes.flatMap(({ sql }) => [", ", sql]),
            ";",
          ],
          maxCompiledSqlBytes,
        )
      : undefined;
  joinSql([sql, summarySql, precisionSql ?? ""], maxCompiledSqlBytes);
  return {
    sql,
    summarySql,
    summaries,
    rangeColumns,
    parameters,
    precisionSql,
    validations,
    previewColumn,
    nullColumns,
    rawTypes,
  };
}

// JavaScript's string.length counts UTF-16 code units. Only scan for astral
// characters where counting code points alone cannot settle the comparison.
function tooLong(field: string) {
  const text = `CAST(${field} AS VARCHAR)`;
  return `CASE WHEN length(${text}) <= ${Math.floor(limits.cellLength / 2)} THEN FALSE
               WHEN length(${text}) > ${limits.cellLength} THEN TRUE
               ELSE length(regexp_replace(${text}, '[\\x{10000}-\\x{10FFFF}]', 'xx', 'g')) > ${limits.cellLength} END`;
}

function outputScalar(value: unknown, name: string): VisualTableScalar {
  // getRowsJson() turns NaN and infinity into ordinary strings. Read native
  // numbers instead and only stringify types which need lossless transport.
  if (typeof value === "bigint" || value instanceof DuckDBDecimalValue)
    return String(value);
  if (typeof value === "string" && value.length > limits.cellLength)
    throw issue(`«${name}»: ${tooLongReason}`);
  if (value === null || typeof value === "string" || typeof value === "boolean")
    return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw issue(`«${name}»: ${nonFiniteReason}`);
    if (!Number.isInteger(value) || Number.isSafeInteger(value)) return value;
  }
  throw issue(`«${name}»: ${unsafeIntegerReason}`);
}
function validateResultType(
  column: VisualTableColumn,
  type: string,
  nullOnly: boolean,
) {
  // DuckDB may expose untyped NULL as INTEGER. Only accept that fallback
  // when the formula itself is NULL-only, regardless of the visible page.
  if (type === '"NULL"' || (type === "INTEGER" && nullOnly)) return;
  const numeric =
    /^(?:DECIMAL|FLOAT|DOUBLE|HUGEINT|UHUGEINT|BIGINT|UBIGINT|INTEGER|UINTEGER|SMALLINT|USMALLINT|TINYINT|UTINYINT)/.test(
      type,
    );
  const actual = numeric
    ? "number"
    : type === "BOOLEAN"
      ? "boolean"
      : type === "VARCHAR"
        ? "text"
        : undefined;
  if (!actual)
    throw issue(
      `Формула столбца «${column.name}» возвращает неподдерживаемый тип ${type}.`,
    );
  validateColumnType(column, actual);
}

function validateColumnType(
  column: VisualTableColumn,
  actual: VisualTableColumn["type"],
) {
  if (column.type === actual) return;
  const labels = { number: "Число", boolean: "Да / нет", text: "Текст" };
  throw issue(
    `Для столбца «${column.name}» выбран тип «${labels[column.type]}». Формула возвращает «${labels[actual]}». Выберите этот тип результата или измените формулу.`,
  );
}

function validateResultTypes(
  reader: Pick<DuckDBResultReader, "columnType">,
  columns: VisualTableColumn[],
  nullColumns: ReadonlySet<string>,
) {
  columns.forEach((column, index) =>
    validateResultType(
      column,
      String(reader.columnType(index + 1)),
      nullColumns.has(column.id),
    ),
  );
}

type Snapshot = { rows: Cell[][]; rowIds?: string[] };

function snapshotTooLarge() {
  return Object.assign(
    issue(
      "Результат слишком велик для одного снимка. Загрузите его по страницам.",
    ),
    { code: "VISUAL_TABLE_SNAPSHOT_TOO_LARGE" },
  );
}

/** Reuse the compiled plan and source once for a chart. Don't materialize
 * another copy of the full result in the DuckDB reader or send debug SQL. */
async function readSnapshot(
  connection: DuckDBConnection,
  plan: ReturnType<typeof compile>,
  columns: VisualTableColumn[],
  checkActive: () => void,
  includeRowIds = false,
): Promise<Snapshot> {
  const rows: Cell[][] = [];
  const rowIds = includeRowIds ? [] as string[] : undefined;
  let bytes = Buffer.byteLength(JSON.stringify({ rows, rowIds }));
  const result = await connection.stream(plan.sql, plan.parameters);
  try {
    validateResultTypes(result, columns, plan.nullColumns);
    for await (const chunk of result) {
      checkActive();
      const ids = rowIds && chunk.getColumnVector(0);
      const vectors = columns.map((_, index) =>
        chunk.getColumnVector(index + 1),
      );
      for (let i = 0; i < chunk.rowCount; i++) {
        const row = vectors.map((vector, index) =>
          outputScalar(vector.getItem(i), columns[index].name),
        );
        bytes += Buffer.byteLength(JSON.stringify(row)) + (rows.length ? 1 : 0);
        if (rowIds && ids) {
          const id = String(ids.getItem(i));
          bytes += Buffer.byteLength(JSON.stringify(id)) + (rows.length ? 1 : 0);
          rowIds.push(id);
        }
        if (
          bytes > limits.sourceBytes ||
          (rows.length + 1) * columns.length > limits.sourceCells
        )
          throw snapshotTooLarge();
        rows.push(row);
      }
      await yieldImmediate();
    }
    checkActive();
    return rowIds ? { rows, rowIds } : { rows };
  } finally {
    result.closeSync();
  }
}

// A small input can expand into a very large computed text column. Consume
// DuckDB vectors directly and stop at the byte limit before constructing the
// rest of a page. Do not retain both getRows() and row objects.
async function readCalculatedPage(
  connection: DuckDBConnection,
  plan: ReturnType<typeof compile>,
  columns: VisualTableColumn[],
  checkActive: () => void,
) {
  const result = await connection.stream(plan.sql, plan.parameters);
  const rows: VisualTableResult["rows"] = [];
  let bytes = 0;
  try {
    validateResultTypes(result, columns, plan.nullColumns);
    for await (const chunk of result) {
      checkActive();
      const ids = chunk.getColumnVector(0);
      const values = columns.map((_, i) => chunk.getColumnVector(i + 1));
      const preview = plan.previewColumn && chunk.getColumnVector(columns.length + 1);
      for (let i = 0; i < chunk.rowCount; i++) {
        const row = {
          id: String(ids.getItem(i)),
          ...(preview && plan.previewColumn && {
            formulaValue: outputScalar(preview.getItem(i), plan.previewColumn.name),
          }),
          values: Object.fromEntries(columns.map((column, j) => [
            column.id, outputScalar(values[j].getItem(i), column.name),
          ])),
        };
        bytes += Buffer.byteLength(JSON.stringify(row));
        if (bytes > limits.sourceBytes)
          throw issue("Страница таблицы больше 20 МиБ. Сократите объём вычисляемых значений.");
        rows.push(row);
      }
      await yieldImmediate();
    }
    checkActive();
    return rows;
  } finally {
    result.closeSync();
  }
}

export function evaluateVisualTableSnapshot(input: EvaluateVisualTableInput) {
  return executeVisualTable(input, true);
}

export function evaluateVisualTable(input: EvaluateVisualTableInput) {
  return executeVisualTable(input, false);
}

function executeVisualTable(
  input: EvaluateVisualTableInput,
  snapshot: true,
): Promise<Snapshot>;
function executeVisualTable(
  input: EvaluateVisualTableInput,
  snapshot: false,
): Promise<VisualTableResult>;
async function executeVisualTable(
  input: EvaluateVisualTableInput,
  snapshot: boolean,
): Promise<VisualTableResult | Snapshot> {
  if (!input.slot)
    return withTableSlot<VisualTableResult | Snapshot>(input.signal, (slot) => {
      const current = { ...input, slot };
      return snapshot ? executeVisualTable(current, true) : executeVisualTable(current, false);
    });
  requireTableSlot(input.slot);
  const start = performance.now();
  const { signal } = input;
  signal?.throwIfAborted();
  const { table, offset, limit } = validateInput(input);
  let engine: Awaited<ReturnType<typeof openDuckDB>> | undefined,
    connection: DuckDBConnection | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined,
    timedOut = false;
  const deadline = new AbortController();
  const interrupt = () => connection?.interrupt();
  const checkActive = () => {
    signal?.throwIfAborted();
    if (timedOut)
      throw issue("Пересчёт таблицы занял слишком много времени.", 408);
  };
  try {
    checkActive();
    signal?.addEventListener("abort", interrupt, { once: true });
    timer = setTimeout(() => {
      timedOut = true;
      deadline.abort();
      interrupt();
    }, executionMs);
    const snapshotRowCount = input.source?.result.rowCount ?? 0;
    const manualRows = orderedManualRows(table);
    const rowCount = snapshotRowCount + manualRows.length;
    const sourceIndices = new Map(
      input.source?.result.columns.map((c, index) => [c.id, index]),
    );
    const valueAt = (row: number, column: VisualTableColumn) =>
      inputValue(
        row < snapshotRowCount
          ? column.sourceColumnId === undefined
            ? null
            : input.source!.rows[row][sourceIndices.get(column.sourceColumnId)!]
          : Object.hasOwn(manualRows[row - snapshotRowCount].values, column.id)
            ? manualRows[row - snapshotRowCount].values[column.id]
            : null,
        column,
      );
    const rowId = (row: number) =>
      row < snapshotRowCount
        ? `${table.sourceResultSetId}:${row}`
        : manualRows[row - snapshotRowCount].id;
    const types = new Map<string, string>();
    for (const column of table.columns) {
      function* values() {
        for (let row = 0; row < rowCount; row++) yield valueAt(row, column);
        for (const edit of table.edits)
          if (edit.columnId === column.id) yield edit.value;
      }
      types.set(
        column.id,
        column.type === "number"
          ? numericType(values())
          : column.type === "boolean"
            ? "BOOLEAN"
            : "VARCHAR",
      );
      await yieldImmediate();
      checkActive();
    }
    const sortOrder = sortKeys(table.sort).map(({ columnId, direction, semanticType }) => {
      const sourceId = table.columns.find((c) => c.id === columnId)?.sourceColumnId;
      const source = input.source?.result.columns.find((c) => c.id === sourceId);
      return {
        columnId,
        direction,
        byDate: semanticType === "date" || Boolean(source && isDateColumn(source)),
      };
    });
    const plan = compile(
      table,
      types,
      offset,
      limit,
      sortOrder,
      input.rangeColumns,
      input.validateAll,
      input.previewColumnId,
      snapshot,
    );
    const admission = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
    engine = await openDuckDB(128, admission, {
      enable_external_access: "false",
      autoinstall_known_extensions: "false",
      autoload_known_extensions: "false",
      allow_unsigned_extensions: "false",
      max_expression_depth: "200",
    });
    checkActive();
    connection = await engine.instance.connect();
    checkActive();
    if (sortOrder.some((key) => key.byDate)) {
      const dateOrder = DuckDBScalarFunction.create({
        name: "miracle_date_order",
        parameterTypes: [VARCHAR],
        returnType: HUGEINT,
        specialHandling: true,
        mainFunction: (_info, input, output) => {
          const values = input.getColumnVector(0);
          for (let i = 0; i < input.rowCount; i++) {
            const value = values.getItem(i);
            output.setItem(
              i,
              typeof value === "string" ? (dateValue(value) ?? null) : null,
            );
          }
          output.flush();
        },
      });
      try {
        connection.registerScalarFunction(dateOrder);
      } finally {
        dateOrder.destroySync();
      }
    }
    await connection.run(
      `CREATE TEMP TABLE visual_source ("__row_id" VARCHAR, "__order" INTEGER, ${table.columns.map((_, i) => `${quote(`c_${i}`)} VARCHAR`).join(", ")})`,
    );
    checkActive();
    const appender = await connection.createAppender("visual_source");
    try {
      // Only __order changes. Source IDs and edits use the original row index.
      const manualIndices = new Map(
        manualRows.map(({ id }, index) => [id, snapshotRowCount + index]),
      );
      const orderKeys = table.rowOrder ?? originalVisualTableRowOrder(manualRows, snapshotRowCount);
      let order = 0;
      for (const key of orderKeys) {
        const row = typeof key === "number" ? key : manualIndices.get(key)!;
        appender.appendVarchar(rowId(row));
        appender.appendInteger(order++);
        for (const column of table.columns) {
          const value = valueAt(row, column);
          if (value === null) appender.appendNull();
          else appender.appendVarchar(String(value));
        }
        appender.endRow();
        if (order % 500 === 0) {
          await yieldImmediate();
          checkActive();
        }
      }
      appender.flushSync();
    } finally {
      appender.closeSync();
    }
    let summaryReader: DuckDBResultReader | undefined;
    try {
      checkActive();
      if (plan.precisionSql) {
        const check = await connection.runAndReadAll(
          plan.precisionSql,
          plan.parameters,
        );
        try {
          plan.rawTypes.forEach(({ column }, index) =>
            validateResultType(
              column,
              String(check.columnType(index + 1)),
              false,
            ),
          );
          const risk = check.getRows()[0][0];
          if (risk === 2) throw issue(`Ошибка вычисления — ${nonFiniteReason}`);
          if (risk === 1)
            throw issue(
              "Вычисление или локальная правка привели бы к потере точности. Округлите исходное значение явно.",
            );
        } finally {
          check.closeSync();
        }
      }
      checkActive();
      if (snapshot && !input.validateAll)
        return await readSnapshot(connection, plan, table.columns, checkActive, input.includeRowIds);
      summaryReader = await connection.runAndReadAll(
        plan.summarySql,
        plan.parameters,
      );
      checkActive();
      const summary = summaryReader.getRows()[0];
      const validationOffset =
        1 + plan.summaries.length + 2 * plan.rangeColumns.length;
      plan.validations.forEach(({ column, index, reason }) => {
        const failedRow = summary[validationOffset + index];
        if (failedRow === null) return;
        throw issue(
          `«${column.name}», исходная строка ${Number(failedRow) + 1} — ${reason}`,
        );
      });
      const summaries = Object.fromEntries(
        plan.summaries.map((column, index) => [
          column.id,
          outputScalar(summary[index + 1], column.name),
        ]),
      );
      const ranges: NonNullable<VisualTableResult["ranges"]> =
        Object.create(null);
      plan.rangeColumns.forEach((column, index) => {
        const start = 1 + plan.summaries.length + 2 * index;
        const min = outputScalar(summary[start], column.name),
          max = outputScalar(summary[start + 1], column.name);
        if (min !== null && max !== null)
          ranges[column.id] = { min: String(min), max: String(max) };
      });
      checkActive();
      // Mutation checks must cover failures hidden by filters before streaming
      // the transformed input. Reuse this connection and compiled plan.
      if (snapshot)
        return await readSnapshot(connection, plan, table.columns, checkActive, input.includeRowIds);
      const rows = await readCalculatedPage(connection, plan, table.columns, checkActive);
      return {
        columns: table.columns,
        rows,
        summaries,
        ...(plan.rangeColumns.length && { ranges }),
        sourceRowCount: rowCount,
        totalRowCount: Number(summary[0]),
        offset,
        limit,
        sql: plan.sql,
        parameters: plan.parameters,
        elapsedMs: Math.round((performance.now() - start) * 10) / 10,
      };
    } finally {
      summaryReader?.closeSync();
    }
  } catch (error) {
    signal?.throwIfAborted();
    if (timedOut)
      throw issue(
        "Пересчёт таблицы занял слишком много времени. Упростите формулу.",
        408,
      );
    if (error instanceof Error && !("statusCode" in error)) {
      // An unpaginated ORDER BY can exceed DuckDB's memory limit before
      // streaming starts. The chart can still fall back to bounded pages.
      if (snapshot && /Out of Memory Error/i.test(error.message))
        throw snapshotTooLarge();
      if (/overflow|out of range|DECIMAL[^\n]*failed/i.test(error.message))
        throw issue(
          "Вычисление выходит за поддерживаемую точность DuckDB. Уменьшите число значащих разрядов.",
        );
      throw issue(error.message);
    }
    throw error;
  } finally {
    signal?.removeEventListener("abort", interrupt);
    if (timer) clearTimeout(timer);
    try {
      connection?.closeSync();
    } finally {
      engine?.close();
    }
  }
}
