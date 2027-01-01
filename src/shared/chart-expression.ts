import type { Decimal } from "decimal.js";
import { isNumericColumn } from "./column-types.js";
import { chartAggregate, decimal } from "./tableModel.js";
import type { Cell, Column } from "./types.js";

export const CHART_EXPRESSION_LIMIT = 500;
const operationLimit = 64;
const aggregateLimit = 12;
type Aggregate = Parameters<typeof chartAggregate>[2];
const methods: Aggregate[] = ["sum", "avg", "min", "max", "count", "median"];
type Value = Decimal | null;
type Evaluate = (inputs: Value[]) => Value;

/** Brackets protect punctuation in display names. An explicit @ selects an ID. */
export function chartExpressionColumn(column: Column, columns?: readonly Column[]): string {
  const byId = !column.name || columns?.some(other =>
    other.id !== column.id && other.name.toLowerCase() === column.name.toLowerCase());
  const text = byId ? column.id : column.name;
  return (byId ? "@[" : "[") + text.replaceAll("]", "]]") + "]";
}

function calculate(op: string, a: Value, b: Value): Value {
  if (a === null || b === null) return null;
  let value: Decimal;
  switch (op) {
    case "+": value = a.plus(b); break;
    case "-": value = a.minus(b); break;
    case "*": value = a.times(b); break;
    case "/":
      if (b.isZero()) return null;
      value = a.div(b);
      break;
    default: throw new Error("Неизвестная арифметическая операция.");
  }
  // Decimal uses the bounded table context. Do not mask overflow by dividing
  // by infinity later, or turn a nonzero product into a valid zero.
  if (!value.isFinite() ||
      (value.isZero() && (op === "*" || op === "/") && !a.isZero() && !b.isZero()))
    throw new Error("Результат формулы выходит за допустимый диапазон.");
  return value;
}

/** Bind columns once, then evaluate the expression separately for each X/series group. */
export function compileChartExpression(
  expression: string,
  columns: readonly Column[],
  onColumn?: (column: Column) => void,
): (rows: Cell[][]) => Cell {
  if (expression.length > CHART_EXPRESSION_LIMIT)
    throw new Error(`В формуле допускается до ${CHART_EXPRESSION_LIMIT} символов.`);
  if (!expression.trim()) throw new Error("Введите формулу с агрегатной функцией.");
  const names = new Map<string, number>();
  const ids = new Map<string, number>();
  columns.forEach(({ name, id }, index) => {
    const key = name.toLowerCase();
    names.set(key, names.has(key) ? -1 : index);
    ids.set(id, index);
  });
  const inputs: { method: Aggregate; index: number }[] = [];
  let position = 0;
  let operations = 0;
  function operation() {
    if (++operations > operationLimit)
      throw new Error(`Упростите формулу до ${operationLimit} операций.`);
  }
  function peek() {
    while (position < expression.length && /\s/.test(expression[position])) position++;
    return expression[position];
  }
  function close() {
    if (peek() !== ")") throw new Error(`Ожидается «)» на позиции ${position + 1}.`);
    position++;
  }

  function columnIndex(method: Aggregate): number {
    const byId = peek() === "@";
    if (byId) position++;
    let name = "";
    if (peek() === "[") {
      position++;
      for (;;) {
        if (position === expression.length) throw new Error("Закройте ссылку на столбец знаком «]».");
        const char = expression[position++];
        if (char === "]") {
          if (expression[position] !== "]") break;
          position++;
        }
        name += char;
      }
    } else {
      if (byId) throw new Error("Запишите идентификатор столбца в виде @[id].");
      const end = expression.indexOf(")", position);
      if (end < 0) throw new Error(`Закройте скобку функции ${method}.`);
      name = expression.slice(position, end).trim();
      position = end;
      if (name === "*" && method === "count") return -1;
      if (!name || /[()[\]]/.test(name) || name === "*")
        throw new Error(`В ${method} укажите один столбец, например ${method}([Выручка]).`);
    }
    const index = byId ? ids.get(name) : names.get(name.toLowerCase()) ?? ids.get(name);
    if (index === undefined) throw new Error(`Столбец «${name}» не найден.`);
    if (index === -1) throw new Error(`Несколько столбцов с именем «${name}». Укажите @[id].`);
    if (method !== "count" && !isNumericColumn(columns[index]))
      throw new Error(`Для ${method} нужен числовой столбец. Проверьте тип «${name}».`);
    onColumn?.(columns[index]);
    return index;
  }

  function operand(): Evaluate {
    const char = peek();
    if (char === "+" || char === "-" || char === "−") {
      position++;
      operation();
      const next = operand();
      return char === "+" ? next : values => next(values)?.negated() ?? null;
    }
    if (char === "(") {
      position++;
      operation();
      const value = parse();
      close();
      return value;
    }
    const rest = expression.slice(position);
    const literal = /^(?:\d+(?:[.,]\d*)?|[.,]\d+)(?:e[+-]?\d+)?/i.exec(rest)?.[0];
    if (literal) {
      position += literal.length;
      const number = decimal(literal.replace(",", "."));
      if (!number) throw new Error(`Недопустимое число «${literal}».`);
      return () => number;
    }
    const word = /^[a-z]+/i.exec(rest)?.[0];
    if (!word) throw new Error(`Ожидается число или агрегатная функция на позиции ${position + 1}.`);
    const method = methods.find(name => name === word.toLowerCase());
    if (!method) throw new Error(`Неизвестная функция «${word}». Доступны ${methods.join(", ")}.`);
    position += word.length;
    if (peek() !== "(") throw new Error(`После ${word} укажите столбец в скобках.`);
    position++;
    operation();
    const index = columnIndex(method);
    close();
    // Repeated aggregates (especially medians) scan a group only once.
    let slot = inputs.findIndex(input => input.method === method && input.index === index);
    if (slot < 0) {
      if (inputs.length >= aggregateLimit)
        throw new Error(`В одной формуле допускается до ${aggregateLimit} разных агрегатов.`);
      slot = inputs.push({ method, index }) - 1;
    }
    return values => values[slot];
  }

  function parse(minPriority = 1): Evaluate {
    let result = operand();
    for (;;) {
      const char = peek();
      const op = char === "−" ? "-" : char;
      const priority = op === "*" || op === "/" ? 2 : op === "+" || op === "-" ? 1 : 0;
      if (priority < minPriority) return result;
      position++;
      operation();
      const left = result;
      const right = parse(priority + 1);
      result = values => calculate(op, left(values), right(values));
    }
  }

  const evaluate = parse();
  const extra = peek();
  if (extra) throw new Error(`Лишний символ «${extra}» на позиции ${position + 1}.`);
  return rows => {
    const values = inputs.map(({ method, index }) => {
      // Unlike table totals, COUNT(column) excludes nulls. COUNT(*) includes every row.
      if (method === "count")
        return decimal(index < 0 ? rows.length : rows.reduce((n, row) => n + Number(row[index] != null), 0));
      const aggregate = chartAggregate(rows, index, method);
      if (aggregate === null) return null;
      const number = decimal(aggregate);
      if (!number) throw new Error("Агрегат выходит за допустимый диапазон.");
      return number;
    });
    const value = evaluate(values);
    if (value === null) return null;
    // Keep integers exact and avoid sending a thousand digits for every 1/3.
    // Compact powers of ten also round-trip through the table's decimal reader.
    const output = value.isInteger() ? value : value.toSignificantDigits(38);
    return Math.abs(output.e) >= 100 ? output.toExponential() : output.toString();
  };
}
