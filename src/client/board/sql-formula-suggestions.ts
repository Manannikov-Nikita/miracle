import type { VisualTableColumn } from "../../shared/visual-table";
import {
  visualTableAggregateFunctions,
  visualTableScalarFunctions,
} from "../../shared/visual-table-formula";

export type SqlFormulaFunctionSuggestion = {
  kind: "function";
  id: string;
  label: string;
  signature: string;
  description: string;
  example: string;
  inputs?: string;
  aggregate: boolean;
};

export type SqlFormulaSuggestion =
  | SqlFormulaFunctionSuggestion
  | {
      kind: "column";
      id: string;
      label: string;
      columnType: VisualTableColumn["type"];
      formula?: string;
    };

type FunctionHelp = Pick<
  SqlFormulaFunctionSuggestion,
  "signature" | "description" | "example" | "inputs"
>;

const functionHelp: Record<string, FunctionHelp> = {
  abs: {
    signature: "ABS(число)",
    description: "Возвращает абсолютное значение числа.",
    example: "ABS(-42)",
    inputs: "Одно число или числовое выражение.",
  },
  round: {
    signature: "ROUND(число [, знаки])",
    description: "Округляет число. По умолчанию округляет до целого.",
    example: "ROUND(12.345, 2)",
    inputs:
      "Число и, при необходимости, целое от −38 до 38. Отрицательная точность округляет десятки, сотни и далее.",
  },
  ceil: {
    signature: "CEIL(число)",
    description: "Округляет число вверх до целого.",
    example: "CEIL(4.2)",
    inputs: "Одно число или числовое выражение.",
  },
  floor: {
    signature: "FLOOR(число)",
    description: "Округляет число вниз до целого.",
    example: "FLOOR(4.8)",
    inputs: "Одно число или числовое выражение.",
  },
  sqrt: {
    signature: "SQRT(число)",
    description: "Вычисляет квадратный корень.",
    example: "SQRT(81)",
    inputs: "Одно неотрицательное число.",
  },
  power: {
    signature: "POWER(основание, степень)",
    description: "Возводит число в заданную степень.",
    example: "POWER(2, 3)",
    inputs: "Два числовых выражения для основания и показателя степени.",
  },
  coalesce: {
    signature: "COALESCE(значение, запасное [, …])",
    description: "Возвращает первое значение, отличное от NULL.",
    example: "COALESCE(NULL, 0)",
    inputs:
      "Проверяемое значение и одно или несколько запасных значений совместимого типа.",
  },
  nullif: {
    signature: "NULLIF(значение, образец)",
    description: "Заменяет первое значение на NULL, если оно равно второму.",
    example: "NULLIF(0, 0)",
    inputs: "Два сравнимых значения.",
  },
  lower: {
    signature: "LOWER(текст)",
    description: "Переводит текст в нижний регистр.",
    example: "LOWER('МОСКВА')",
    inputs: "Одно текстовое выражение.",
  },
  upper: {
    signature: "UPPER(текст)",
    description: "Переводит текст в верхний регистр.",
    example: "UPPER('Москва')",
    inputs: "Одно текстовое выражение.",
  },
  length: {
    signature: "LENGTH(текст)",
    description: "Считает символы в тексте.",
    example: "LENGTH('Москва')",
    inputs: "Одно текстовое выражение.",
  },
  trim: {
    signature: "TRIM(текст [, символы])",
    description: "Убирает пробелы или заданные символы с обоих краёв текста.",
    example: "TRIM('  Москва  ')",
    inputs: "Текст и необязательная строка с удаляемыми символами.",
  },
  concat: {
    signature: "CONCAT(значение [, …])",
    description: "Соединяет значения в текст и пропускает NULL.",
    example: "CONCAT('Москва', ', Россия')",
    inputs: "Одно или несколько значений в порядке соединения.",
  },
  if: {
    signature: "IF(условие, если_да, если_нет)",
    description:
      "Выбирает результат в зависимости от условия в текущей строке.",
    example: "IF(10 > 0, 'Есть', 'Нет')",
    inputs: "Логическое условие и два результата совместимого типа.",
  },
  greatest: {
    signature: "GREATEST(значение, значение [, …])",
    description:
      "Возвращает наибольшее из переданных значений в текущей строке.",
    example: "GREATEST(3, 5, 1)",
    inputs: "Сравнимые значения совместимого типа.",
  },
  least: {
    signature: "LEAST(значение, значение [, …])",
    description:
      "Возвращает наименьшее из переданных значений в текущей строке.",
    example: "LEAST(3, 5, 1)",
    inputs: "Сравнимые значения совместимого типа.",
  },
  sum: {
    signature: "SUM(число)",
    description:
      "Суммирует значения по всем строкам таблицы и возвращает одну и ту же сумму в каждой строке.",
    example: "SUM(100)",
    inputs:
      "Один числовой столбец или одно числовое выражение. NULL пропускается.",
  },
  avg: {
    signature: "AVG(число)",
    description: "Вычисляет одно среднее значение по всем строкам таблицы.",
    example: "AVG(100)",
    inputs:
      "Один числовой столбец или одно числовое выражение. NULL пропускается.",
  },
  min: {
    signature: "MIN(значение)",
    description: "Находит одно минимальное значение по всем строкам таблицы.",
    example: "MIN(100)",
    inputs:
      "Один столбец или одно выражение со сравнимыми значениями. NULL пропускается.",
  },
  max: {
    signature: "MAX(значение)",
    description: "Находит одно максимальное значение по всем строкам таблицы.",
    example: "MAX(100)",
    inputs:
      "Один столбец или одно выражение со сравнимыми значениями. NULL пропускается.",
  },
  count: {
    signature: "COUNT(значение) / COUNT(*)",
    description:
      "Считает строки во всей таблице. С аргументом учитывает строки, где значение отличается от NULL.",
    example: "COUNT(*)",
    inputs: "Один столбец, выражение или * для подсчёта всех строк.",
  },
};

const functions = [
  ...visualTableScalarFunctions,
  ...visualTableAggregateFunctions,
].flatMap((id): SqlFormulaFunctionSuggestion[] => {
  const help = functionHelp[id];
  if (!help) return [];
  return [
    {
      kind: "function",
      id,
      label: id.toUpperCase(),
      aggregate: visualTableAggregateFunctions.has(id),
      ...help,
    },
  ];
});
const functionsById = new Map(functions.map((item) => [item.id, item]));

const preferredColumnTypes: Partial<Record<string, VisualTableColumn["type"]>> =
  {
    sum: "number",
    avg: "number",
    abs: "number",
    round: "number",
    ceil: "number",
    floor: "number",
    sqrt: "number",
    power: "number",
    lower: "text",
    upper: "text",
    trim: "text",
    length: "text",
  };

export function formatSqlFormulaColumnReference(name: string) {
  return `[${name.replaceAll("]", "]]")}]`;
}

type Token = {
  kind: "name" | "number" | "reference" | "string" | "symbol";
  text: string;
  start: number;
  end: number;
  quote?: string;
  closed?: boolean;
};

// Match the formula grammar but keep an open quoted token so it can be completed.
function scanFormula(formula: string): Token[] {
  const tokens: Token[] = [];
  for (let start = 0; start < formula.length;) {
    const char = formula[start];
    if (/\s/u.test(char)) {
      start++;
      continue;
    }
    if (char === "[" || char === '"' || char === "'") {
      const quote = char === "[" ? "]" : char;
      let end = start + 1;
      let closed = false;
      while (end < formula.length) {
        if (formula[end++] !== quote) continue;
        if (formula[end] === quote) {
          end++;
          continue;
        }
        closed = true;
        break;
      }
      tokens.push({
        kind: char === "'" ? "string" : "reference",
        text: formula.slice(start, end),
        start,
        end,
        quote,
        closed,
      });
      start = end;
      continue;
    }
    const remaining = formula.slice(start);
    const number = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(
      remaining,
    )?.[0];
    const name = /^[\p{L}_][\p{L}\p{N}_]*/u.exec(remaining)?.[0];
    const text =
      number ?? name ?? /^(?:<=|>=|!=|<>)/.exec(remaining)?.[0] ?? char;
    const end = start + text.length;
    tokens.push({
      kind: number ? "number" : name ? "name" : "symbol",
      text,
      start,
      end,
    });
    start = end;
  }
  return tokens;
}

const literalNames = new Set(["null", "true", "false"]);
const expressionPredecessors = new Set([
  "(",
  ",",
  "+",
  "-",
  "*",
  "/",
  "%",
  "=",
  "!=",
  "<>",
  "<",
  ">",
  "<=",
  ">=",
]);

type CompletionRange = {
  start: number;
  end: number;
  prefix: string;
  quoted?: true;
  openParen?: Token;
};

type CompletionContext = {
  enclosingFunction?: SqlFormulaFunctionSuggestion;
  insideAggregate: boolean;
  range?: CompletionRange;
};

function completionContext(formula: string, cursor: number): CompletionContext {
  if (cursor < 0 || cursor > formula.length) return { insideAggregate: false };
  const tokens = scanFormula(formula);
  const stack: (SqlFormulaFunctionSuggestion | undefined)[] = [];
  let index = 0;
  while (tokens[index]?.end <= cursor) {
    const token = tokens[index];
    if (
      token.end === cursor &&
      (token.kind === "name" || (token.kind === "reference" && !token.closed))
    )
      break;
    if (token.kind === "symbol" && token.text === "(") {
      const previous = tokens[index - 1];
      stack.push(
        previous?.kind === "name"
          ? functionsById.get(previous.text.toLowerCase())
          : undefined,
      );
    } else if (token.kind === "symbol" && token.text === ")") stack.pop();
    index++;
  }

  const context = {
    enclosingFunction: stack.filter((item) => item).at(-1),
    insideAggregate: stack.some((item) => item?.aggregate),
  };
  const token = tokens[index];
  const previous = tokens[index - 1];
  const active = token?.start < cursor ? token : undefined;
  const following = tokens[index + (active ? 1 : 0)];
  if (
    previous &&
    (previous.kind !== "symbol" || !expressionPredecessors.has(previous.text))
  )
    return context;
  if (active && active.kind !== "name" && active.kind !== "reference")
    return context;
  if (active?.kind === "name" && literalNames.has(active.text.toLowerCase()))
    return context;

  const openParen =
    active?.kind === "name" &&
    following?.kind === "symbol" &&
    following.text === "("
      ? following
      : undefined;
  if (
    following &&
    !openParen &&
    (following.kind !== "symbol" ||
      !(following.text === ")" || expressionPredecessors.has(following.text)) ||
      following.text === "(")
  )
    return context;

  let range: CompletionRange;
  if (active?.kind === "reference") {
    range = {
      start: active.start,
      end: active.closed ? active.end : cursor,
      prefix: formula
        .slice(active.start + 1, cursor)
        .replaceAll(active.quote!.repeat(2), active.quote!),
      quoted: true,
    };
  } else {
    const start = active?.start ?? cursor;
    range = {
      start,
      end: active?.end ?? cursor,
      prefix: formula.slice(start, cursor),
      openParen,
    };
  }
  return { ...context, range };
}

function matches(
  item: SqlFormulaSuggestion,
  range: CompletionRange,
  insideAggregate: boolean,
) {
  const prefix = range.prefix.toLocaleLowerCase();
  const label = item.label.toLocaleLowerCase();
  if (item.kind === "column") return !range.openParen && label.includes(prefix);
  return (
    !range.quoted &&
    !(insideAggregate && item.aggregate) &&
    label.startsWith(prefix)
  );
}

/** Return the matching entries and help for the innermost known call at a UTF-16 offset. */
export function getSqlFormulaSuggestions(
  formula: string,
  cursor: number,
  columns: readonly VisualTableColumn[],
  currentColumnId?: string,
): {
  items: SqlFormulaSuggestion[];
  enclosingFunction?: SqlFormulaFunctionSuggestion;
} {
  const { range, enclosingFunction, insideAggregate } = completionContext(
    formula,
    cursor,
  );
  const available = columns.filter((column) => column.id !== currentColumnId);
  const numericColumn = available.find((column) => column.type === "number");
  const exampleFor = (item: SqlFormulaFunctionSuggestion) => {
    const column =
      numericColumn ??
      (["min", "max", "count"].includes(item.id) ? available[0] : undefined);
    if (!item.aggregate || !column) return item;
    return {
      ...item,
      example: `${item.label}(${formatSqlFormulaColumnReference(column.name)})`,
    };
  };
  const help = enclosingFunction && exampleFor(enclosingFunction);
  if (!range) return { items: [], enclosingFunction: help };

  const preferredType = help && preferredColumnTypes[help.id];
  if (preferredType) {
    const matchesType = (column: VisualTableColumn) =>
      Number(column.type === preferredType);
    available.sort((a, b) => matchesType(b) - matchesType(a));
  }

  const columnItems = available.map((column): SqlFormulaSuggestion => ({
    kind: "column",
    id: column.id,
    label: column.name,
    columnType: column.type,
    ...(column.formula ? { formula: column.formula } : {}),
  }));
  const functionItems = functions.map(exampleFor);
  const candidates =
    help && !range.prefix
      ? [...columnItems, ...functionItems]
      : [...functionItems, ...columnItems];
  const prefix = range.prefix.toLocaleLowerCase();
  const items = candidates.filter((item) =>
    matches(item, range, insideAggregate),
  );
  if (prefix) {
    const startsWith = (item: SqlFormulaSuggestion) =>
      item.label.toLocaleLowerCase().startsWith(prefix);
    items.sort((a, b) => Number(startsWith(b)) - Number(startsWith(a)));
  }
  return { items, enclosingFunction: help };
}

/** Return the one formula edit plus the post-edit caret offset, all in UTF-16 code units. */
export function getSqlFormulaSuggestionEdit(
  formula: string,
  cursor: number,
  item: SqlFormulaSuggestion,
) {
  const { range, insideAggregate } = completionContext(formula, cursor);
  if (!range || !matches(item, range, insideAggregate)) return;
  const { start, end, openParen } = range;
  if (item.kind === "column") {
    const text = formatSqlFormulaColumnReference(item.label);
    return { start, end, text, cursor: start + text.length };
  }
  if (openParen) {
    const text = item.label;
    return {
      start,
      end,
      text,
      cursor: openParen.end + text.length - (end - start),
    };
  }
  return {
    start,
    end,
    text: `${item.label}()`,
    cursor: start + item.label.length + 1,
  };
}
