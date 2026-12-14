import { Decimal } from "decimal.js";
import type { VisualTableColumn } from "./visual-table.js";
import type { VisualFormulaNode } from "./visual-table-formula.js";

type ValueType = VisualTableColumn["type"];

export const visualTablePatternOperators = ["ILIKE", "LIKE"] as const;

export function isVisualTablePatternOperator(value: string) {
  return visualTablePatternOperators.some((operator) => operator === value);
}

export type VisualFormulaDefinition = {
  minArgs: number;
  maxArgs: number;
  aggregate?: boolean;
  argumentTypes?: readonly (
    ValueType | "integer" | "precision" | "numberOrBoolean"
  )[];
  /** A missing result type is inherited from the arguments. */
  resultType?: ValueType;
  /** Editable examples used when a single selection cannot fill a call. */
  template?: readonly string[];
  signature: string;
  description: string;
  example: string;
  inputs: string;
};

export type VisualFormulaOperator = Pick<
  VisualFormulaDefinition,
  "signature" | "description" | "example" | "inputs"
> & {
  kind: "operator";
  id: string;
  label: string;
  suffix?: string;
  prefix?: true;
};

const patterns = visualTablePatternOperators.map(
  (label): VisualFormulaOperator => ({
    kind: "operator",
    id: label.toLowerCase(),
    label,
    signature: `текст ${label} 'шаблон'`,
    description:
      label === "ILIKE"
        ? "Поиск без учёта регистра. Результат — «Да / нет»."
        : "Поиск с учётом регистра. Результат — «Да / нет».",
    example:
      label === "ILIKE" ? "'Москва' ILIKE 'моск%'" : "'Москва' LIKE 'Моск%'",
    inputs:
      "'%дом%' — в любом месте, 'дом%' — в начале, '%дом' — в конце. Знак _ заменяет один символ.",
    suffix: " '%%'",
  }),
);

export const visualFormulaOperators: VisualFormulaOperator[] = [
  ...patterns,
  ...patterns.map((item) => ({
    ...item,
    id: "not " + item.id,
    label: "NOT " + item.label,
    signature: item.signature.replace(item.label, "NOT " + item.label),
    description: "Исключает совпадения. " + item.description,
    example: item.example.replace(item.label, "NOT " + item.label),
  })),
  ...["IS NULL", "IS NOT NULL"].map((label): VisualFormulaOperator => ({
    kind: "operator",
    id: label.toLowerCase(),
    label,
    signature: `значение ${label}`,
    description:
      label === "IS NULL"
        ? "Проверяет отсутствие значения."
        : "Проверяет наличие значения.",
    example: `NULL ${label}`,
    inputs: "Пустая строка и ноль считаются значениями.",
  })),
  ...["AND", "OR"].map((label): VisualFormulaOperator => ({
    kind: "operator",
    id: label.toLowerCase(),
    label,
    signature: `условие ${label} условие`,
    description:
      label === "AND"
        ? "Оба условия должны выполняться."
        : "Должно выполняться хотя бы одно условие.",
    example: `1 < 2 ${label} 2 < 3`,
    inputs:
      "Два логических выражения. При необходимости сгруппируйте их скобками.",
    suffix: " ",
  })),
  ...["IN", "NOT IN", "BETWEEN", "NOT BETWEEN"].map(
    (label): VisualFormulaOperator => {
      const list = label.endsWith("IN");
      const negated = label.startsWith("NOT");
      return {
        kind: "operator",
        id: label.toLowerCase(),
        label,
        signature: list
          ? `значение ${label} (значение, …)`
          : `значение ${label} начало AND конец`,
        description: list
          ? negated
            ? "Значение отсутствует в списке."
            : "Значение есть в списке."
          : negated
            ? "Значение вне диапазона."
            : "Значение между границами включительно.",
        example: list ? `2 ${label} (1, 2, 3)` : `2 ${label} 1 AND 3`,
        inputs: list
          ? "Разделяйте значения запятыми."
          : "Укажите нижнюю и верхнюю границы.",
        suffix: list ? " ()" : "  AND ",
      };
    },
  ),
  {
    kind: "operator",
    id: "||",
    label: "||",
    signature: "текст || текст",
    description:
      "Соединяет тексты. Если один из них равен NULL, результат тоже NULL.",
    example: "'Мос' || 'ква'",
    inputs: "Если нужно пропустить NULL, используйте CONCAT.",
    suffix: " ",
  },
  {
    kind: "operator",
    id: "not",
    label: "NOT",
    prefix: true,
    signature: "NOT условие",
    description: "Меняет результат логического условия на противоположный.",
    example: "NOT (1 > 2)",
    inputs: "Логическое выражение. Для NULL результат останется NULL.",
  },
  {
    kind: "operator",
    id: "case",
    label: "CASE WHEN",
    prefix: true,
    signature: "CASE WHEN условие THEN результат ELSE иначе END",
    description: "Выбирает результат первого выполненного условия.",
    example: "CASE WHEN 1 < 2 THEN 'Есть' ELSE 'Нет' END",
    inputs:
      "Пары WHEN и THEN можно повторять. Результаты должны иметь совместимый тип.",
  },
];

const definitions: Record<string, VisualFormulaDefinition> = {
  abs: {
    minArgs: 1,
    maxArgs: 1,
    argumentTypes: ["number"],
    resultType: "number",
    signature: "ABS(число)",
    description: "Возвращает абсолютное значение числа.",
    example: "ABS(-42)",
    inputs: "Одно число или числовое выражение.",
  },
  round: {
    minArgs: 1,
    maxArgs: 2,
    argumentTypes: ["number", "precision"],
    resultType: "number",
    signature: "ROUND(число [, знаки])",
    description: "Округляет число. По умолчанию округляет до целого.",
    example: "ROUND(12.345, 2)",
    inputs:
      "Второй аргумент — целое число от −38 до 38. Введите его напрямую, например 2 или -1.",
  },
  ceil: {
    minArgs: 1,
    maxArgs: 1,
    argumentTypes: ["number"],
    resultType: "number",
    signature: "CEIL(число)",
    description: "Округляет число вверх до целого.",
    example: "CEIL(4.2)",
    inputs: "Одно число или числовое выражение.",
  },
  floor: {
    minArgs: 1,
    maxArgs: 1,
    argumentTypes: ["number"],
    resultType: "number",
    signature: "FLOOR(число)",
    description: "Округляет число вниз до целого.",
    example: "FLOOR(4.8)",
    inputs: "Одно число или числовое выражение.",
  },
  sqrt: {
    minArgs: 1,
    maxArgs: 1,
    argumentTypes: ["number"],
    resultType: "number",
    signature: "SQRT(число)",
    description: "Вычисляет квадратный корень.",
    example: "SQRT(81)",
    inputs: "Одно неотрицательное число.",
  },
  power: {
    minArgs: 2,
    maxArgs: 2,
    argumentTypes: ["number", "number"],
    resultType: "number",
    template: ["2", "2"],
    signature: "POWER(основание, степень)",
    description: "Возводит число в заданную степень.",
    example: "POWER(2, 3)",
    inputs: "Два числовых выражения для основания и показателя степени.",
  },
  coalesce: {
    minArgs: 1,
    maxArgs: 20,
    signature: "COALESCE(значение [, запасное, …])",
    description: "Возвращает первое значение, отличное от NULL.",
    example: "COALESCE(NULL, 0)",
    inputs:
      "Проверяемое значение и необязательные запасные значения совместимого типа.",
  },
  nullif: {
    minArgs: 2,
    maxArgs: 2,
    template: ["0", "0"],
    signature: "NULLIF(значение, образец)",
    description: "Заменяет первое значение на NULL, если оно равно второму.",
    example: "NULLIF(0, 0)",
    inputs: "Два сравнимых значения.",
  },
  lower: {
    minArgs: 1,
    maxArgs: 1,
    argumentTypes: ["text"],
    resultType: "text",
    signature: "LOWER(текст)",
    description: "Переводит текст в нижний регистр.",
    example: "LOWER('МОСКВА')",
    inputs: "Одно текстовое выражение.",
  },
  upper: {
    minArgs: 1,
    maxArgs: 1,
    argumentTypes: ["text"],
    resultType: "text",
    signature: "UPPER(текст)",
    description: "Переводит текст в верхний регистр.",
    example: "UPPER('Москва')",
    inputs: "Одно текстовое выражение.",
  },
  length: {
    minArgs: 1,
    maxArgs: 1,
    argumentTypes: ["text"],
    resultType: "number",
    signature: "LENGTH(текст)",
    description: "Считает символы в тексте.",
    example: "LENGTH('Москва')",
    inputs: "Одно текстовое выражение.",
  },
  trim: {
    minArgs: 1,
    maxArgs: 2,
    argumentTypes: ["text", "text"],
    resultType: "text",
    signature: "TRIM(текст [, символы])",
    description: "Убирает пробелы или заданные символы с обоих краёв текста.",
    example: "TRIM('  Москва  ')",
    inputs: "Текст и необязательная строка с удаляемыми символами.",
  },
  concat: {
    minArgs: 1,
    maxArgs: 20,
    resultType: "text",
    signature: "CONCAT(значение [, …])",
    description: "Соединяет значения в текст и пропускает NULL.",
    example: "CONCAT('Москва', ', Россия')",
    inputs: "Одно или несколько значений в порядке соединения.",
  },
  contains: {
    minArgs: 2,
    maxArgs: 2,
    argumentTypes: ["text", "text"],
    resultType: "boolean",
    template: ["'Москва'", "'оск'"],
    signature: "CONTAINS(текст, фрагмент)",
    description: "Проверяет, есть ли фрагмент в тексте. Регистр важен.",
    example: "CONTAINS('Москва', 'оск')",
    inputs:
      "Два текста. Знаки % и _ воспринимаются буквально. Результат — «Да / нет».",
  },
  starts_with: {
    minArgs: 2,
    maxArgs: 2,
    argumentTypes: ["text", "text"],
    resultType: "boolean",
    template: ["'Москва'", "'Мос'"],
    signature: "STARTS_WITH(текст, начало)",
    description: "Проверяет, начинается ли текст с указанного фрагмента.",
    example: "STARTS_WITH('Москва', 'Мос')",
    inputs: "Два текста. Регистр важен. Результат — «Да / нет».",
  },
  ends_with: {
    minArgs: 2,
    maxArgs: 2,
    argumentTypes: ["text", "text"],
    resultType: "boolean",
    template: ["'Москва'", "'ва'"],
    signature: "ENDS_WITH(текст, конец)",
    description: "Проверяет, заканчивается ли текст указанным фрагментом.",
    example: "ENDS_WITH('Москва', 'ва')",
    inputs: "Два текста. Регистр важен. Результат — «Да / нет».",
  },
  substring: {
    minArgs: 2,
    maxArgs: 3,
    argumentTypes: ["text", "integer", "integer"],
    resultType: "text",
    template: ["'Москва'", "1", "3"],
    signature: "SUBSTRING(текст, начало [, длина])",
    description: "Извлекает часть текста. Первый символ имеет номер 1.",
    example: "SUBSTRING('Москва', 1, 3)",
    inputs:
      "Текст, целая позиция и необязательная целая длина. Без длины берётся текст до конца.",
  },
  left: {
    minArgs: 2,
    maxArgs: 2,
    argumentTypes: ["text", "integer"],
    resultType: "text",
    template: ["'Москва'", "3"],
    signature: "LEFT(текст, длина)",
    description: "Возвращает первые символы текста.",
    example: "LEFT('Москва', 3)",
    inputs: "Текст и целое число символов.",
  },
  right: {
    minArgs: 2,
    maxArgs: 2,
    argumentTypes: ["text", "integer"],
    resultType: "text",
    template: ["'Москва'", "2"],
    signature: "RIGHT(текст, длина)",
    description: "Возвращает последние символы текста.",
    example: "RIGHT('Москва', 2)",
    inputs: "Текст и целое число символов.",
  },
  replace: {
    minArgs: 3,
    maxArgs: 3,
    argumentTypes: ["text", "text", "text"],
    resultType: "text",
    template: ["'г. Москва'", "'г. '", "''"],
    signature: "REPLACE(текст, что_заменить, замена)",
    description: "Заменяет все вхождения одного фрагмента другим.",
    example: "REPLACE('г. Москва', 'г. ', '')",
    inputs: "Три текста. Пустая замена удаляет фрагмент.",
  },
  if: {
    minArgs: 3,
    maxArgs: 3,
    argumentTypes: ["boolean"],
    template: ["TRUE", "1", "0"],
    signature: "IF(условие, если_да, если_нет)",
    description:
      "Выбирает результат в зависимости от условия в текущей строке.",
    example: "IF(10 > 0, 'Есть', 'Нет')",
    inputs:
      "Условие и два результата совместимого типа. Для 'Есть' и 'Нет' выберите тип «Текст».",
  },
  greatest: {
    minArgs: 1,
    maxArgs: 20,
    signature: "GREATEST(значение [, значение, …])",
    description:
      "Возвращает наибольшее из переданных значений в текущей строке.",
    example: "GREATEST(3, 5, 1)",
    inputs: "Сравнимые значения совместимого типа.",
  },
  least: {
    minArgs: 1,
    maxArgs: 20,
    signature: "LEAST(значение [, значение, …])",
    description:
      "Возвращает наименьшее из переданных значений в текущей строке.",
    example: "LEAST(3, 5, 1)",
    inputs: "Сравнимые значения совместимого типа.",
  },
  sum: {
    minArgs: 1,
    maxArgs: 1,
    aggregate: true,
    argumentTypes: ["numberOrBoolean"],
    resultType: "number",
    signature: "SUM(число или условие)",
    description:
      "Суммирует значения по всем строкам до применения фильтров. Сумма одинакова в каждой строке.",
    example: "SUM(100)",
    inputs:
      "Один числовой столбец, числовое выражение или условие. Для условия считает строки со значением TRUE. NULL пропускается.",
  },
  avg: {
    minArgs: 1,
    maxArgs: 1,
    aggregate: true,
    argumentTypes: ["number"],
    resultType: "number",
    signature: "AVG(число)",
    description:
      "Вычисляет среднее по всем строкам таблицы до применения фильтров.",
    example: "AVG(100)",
    inputs:
      "Один числовой столбец или одно числовое выражение. NULL пропускается.",
  },
  min: {
    minArgs: 1,
    maxArgs: 1,
    aggregate: true,
    signature: "MIN(значение)",
    description:
      "Находит минимум по всем строкам таблицы до применения фильтров.",
    example: "MIN(100)",
    inputs:
      "Один столбец или одно выражение со сравнимыми значениями. NULL пропускается.",
  },
  max: {
    minArgs: 1,
    maxArgs: 1,
    aggregate: true,
    signature: "MAX(значение)",
    description:
      "Находит максимум по всем строкам таблицы до применения фильтров.",
    example: "MAX(100)",
    inputs:
      "Один столбец или одно выражение со сравнимыми значениями. NULL пропускается.",
  },
  count: {
    minArgs: 0,
    maxArgs: 1,
    aggregate: true,
    resultType: "number",
    signature: "COUNT(значение) / COUNT(*) / COUNT()",
    description:
      "Считает строки до применения фильтров. С аргументом учитывает строки, где значение отличается от NULL.",
    example: "COUNT(*)",
    inputs:
      "Для всех строк используйте COUNT() или COUNT(*). Для непустых значений укажите столбец.",
  },
};

export const visualFormulaCatalog: ReadonlyMap<
  string,
  VisualFormulaDefinition
> = new Map(Object.entries(definitions));

const names = (aggregate: boolean) =>
  new Set(
    [...visualFormulaCatalog]
      .filter(([, entry]) => Boolean(entry.aggregate) === aggregate)
      .map(([id]) => id),
  );

export const visualTableScalarFunctions = names(false);
export const visualTableAggregateFunctions = names(true);

function numericLiteral(node: VisualFormulaNode) {
  if (node.kind === "number") return node.value;
  if (
    node.kind === "unary" &&
    (node.op === "+" || node.op === "-") &&
    node.value.kind === "number"
  )
    return node.op + node.value.value;
}

/** DuckDB requires an integer in the second position of ROUND. Do not silently
 * round fractional precision literals when converting the input to Number. */
export function visualFormulaInteger(node: VisualFormulaNode) {
  const literal = numericLiteral(node);
  if (literal === undefined) return;
  const value = new Decimal(literal);
  if (value.isInteger() && Number.isSafeInteger(value.toNumber()))
    return value.toNumber();
}

export function validateVisualFormulaCall(
  name: string,
  args: VisualFormulaNode[],
  columns: readonly VisualTableColumn[],
): void {
  const entry = visualFormulaCatalog.get(name);
  if (!entry) throw new Error(`Функция ${name} не поддерживается.`);
  const { minArgs, maxArgs, argumentTypes } = entry;
  if (args.length < minArgs || args.length > maxArgs) {
    const required =
      minArgs === maxArgs
        ? `${minArgs} ${minArgs === 1 ? "аргумент" : "аргумента"}`
        : `от ${minArgs} до ${maxArgs} аргументов`;
    throw new Error(
      `${name.toUpperCase()} принимает ${required}, указано ${args.length}. Например, ${entry.example}.`,
    );
  }
  argumentTypes?.forEach((type, index) => {
    const arg = args[index];
    if (!arg) return;
    // Validate unambiguous types only. Some scalar functions accept
    // implicit conversions, e.g. SQRT with a numeric string literal.
    if (
      type === "text" ||
      type === "integer" ||
      type === "numberOrBoolean" ||
      (type === "number" && entry.aggregate)
    ) {
      const actual = inferVisualFormulaType(arg, columns);
      if (
        actual &&
        actual !== (type === "text" ? "text" : "number") &&
        !(type === "numberOrBoolean" && actual === "boolean")
      ) {
        const label = { number: "Число", boolean: "Да / нет", text: "Текст" };
        const expected = {
          text: "текст",
          integer: "целое число",
          number: "число",
          numberOrBoolean: "число или логическое значение",
        }[type];
        const column =
          arg.kind === "column" && columns.find((c) => c.id === arg.id);
        const source = column ? `Столбец «${column.name}»` : "Выражение";
        throw new Error(
          `${name.toUpperCase()} ожидает ${expected} в аргументе №${index + 1}. ${source} имеет тип «${label[actual]}». Пример — ${entry.example}.`,
        );
      }
    }
    if (type === "precision") {
      const places = visualFormulaInteger(arg);
      if (places === undefined || Math.abs(places) > 38)
        throw new Error(
          "Точность ROUND должна быть целым числом от −38 до 38. Введите число напрямую, например 2 или -1.",
        );
    }
    if (type === "integer") {
      const text = numericLiteral(arg);
      if (text !== undefined && !new Decimal(text).isInteger())
        throw new Error(
          `Аргумент №${index + 1} в ${name.toUpperCase()} должен быть целым числом. Пример — ${entry.example}.`,
        );
    }
  });
}

/** Infer only unambiguous types. DuckDB determines the actual common type. */
export function inferVisualFormulaType(
  node: VisualFormulaNode,
  columns: readonly VisualTableColumn[],
): ValueType | undefined {
  switch (node.kind) {
    case "column":
      return columns.find((column) => column.id === node.id)?.type;
    case "number":
      return "number";
    case "literal":
      return node.value === null
        ? undefined
        : typeof node.value === "boolean"
          ? "boolean"
          : "text";
    case "unary":
      return node.op === "+" || node.op === "-" ? "number" : "boolean";
    case "binary":
      if (node.op === "||") return "text";
      return ["+", "-", "*", "/", "%"].includes(node.op) ? "number" : "boolean";
    case "call": {
      const result = visualFormulaCatalog.get(node.name)?.resultType;
      if (result) return result;
      const operands =
        node.name === "if"
          ? node.args.slice(1)
          : node.name === "nullif"
            ? node.args.slice(0, 1)
            : node.args;
      let common: ValueType | undefined;
      for (const arg of operands) {
        const type = inferVisualFormulaType(arg, columns);
        if (!type) continue;
        if (common && type !== common) return;
        common = type;
      }
      return common;
    }
    default:
      return "boolean";
  }
}
