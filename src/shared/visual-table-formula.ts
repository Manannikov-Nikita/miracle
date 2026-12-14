import type { VisualTableColumn } from "./visual-table.js";
import {
  inferVisualFormulaType,
  isVisualTablePatternOperator,
  validateVisualFormulaCall,
  visualFormulaCatalog,
} from "./visual-formula-catalog.js";

export {
  isVisualTablePatternOperator,
  visualTableAggregateFunctions,
  visualTablePatternOperators,
  visualTableScalarFunctions,
} from "./visual-formula-catalog.js";

export const visualFormulaLengthLimit = 2000;

export function formatVisualFormulaColumnReference(name: string) {
  return `"${name.replaceAll('"', '""')}"`;
}

export type VisualFormulaNode =
  | { kind: "column"; id: string }
  | { kind: "number"; value: string }
  | { kind: "literal"; value: string | boolean | null }
  | {
      kind: "unary";
      op: "+" | "-" | "NOT" | "IS NULL";
      value: VisualFormulaNode;
    }
  | {
      kind: "binary";
      op: string;
      left: VisualFormulaNode;
      right: VisualFormulaNode;
    }
  | { kind: "in"; value: VisualFormulaNode; values: VisualFormulaNode[] }
  | {
      kind: "between";
      value: VisualFormulaNode;
      low: VisualFormulaNode;
      high: VisualFormulaNode;
    }
  | { kind: "call"; name: string; args: VisualFormulaNode[]; window: boolean };

export type VisualFormulaToken = {
  kind: "name" | "number" | "reference" | "string" | "symbol";
  text: string;
  start: number;
  end: number;
  quote?: string;
  closed?: boolean;
};

const symbolPattern = /^(?:<=|>=|!=|<>|\|\||[+*/%,()=<>-])/;

/** Scan incomplete edits too. Offsets refer to the unmodified Monaco text. */
export function scanVisualFormula(source: string): VisualFormulaToken[] {
  const tokens: VisualFormulaToken[] = [];
  for (let start = 0; start < source.length;) {
    const char = source[start];
    if (/\s/u.test(char)) {
      start++;
      continue;
    }
    if (char === "[" || char === '"' || char === "'") {
      const quote = char === "[" ? "]" : char;
      let end = start + 1;
      let closed = false;
      while (end < source.length) {
        if (source[end++] !== quote) continue;
        if (source[end] === quote) {
          end++;
          continue;
        }
        closed = true;
        break;
      }
      tokens.push({
        kind: char === "'" ? "string" : "reference",
        text: source.slice(start, end),
        start,
        end,
        quote,
        closed,
      });
      start = end;
      continue;
    }
    const rest = source.slice(start);
    const number = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(rest)?.[0];
    const name = /^[\p{L}_][\p{L}\p{N}_]*/u.exec(rest)?.[0];
    const text = number ?? name ?? symbolPattern.exec(rest)?.[0] ?? char;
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

type Token = {
  kind: "name" | "number" | "string" | "symbol";
  value: string;
  start: number;
  end: number;
  quoted?: boolean;
};

const predicateLevel = 6;
const priority = new Map<string, number>([
  ["OR", 1],
  ["AND", 2],
  ["IS", 4],
  ...["=", "!=", "<>", "<", ">", "<=", ">="].map((op): [string, number] => [
    op,
    5,
  ]),
  ["IN", predicateLevel],
  ["BETWEEN", predicateLevel],
  ["||", 7],
  ["+", 8],
  ["-", 8],
  ["*", 9],
  ["/", 9],
  ["%", 9],
]);

function endsOperand(token?: Token) {
  return (
    token &&
    (token.kind !== "symbol" || token.value === ")" || token.value === "END")
  );
}

function isInfixWord(word: string) {
  return priority.has(word) || isVisualTablePatternOperator(word);
}

function tokenize(
  source: string,
  tolerant = false,
  columns: VisualTableColumn[] = [],
): Token[] {
  const raw = scanVisualFormula(source);
  const tokens: Token[] = [];
  let cases = 0;
  for (const [index, item] of raw.entries()) {
    const { text, start, end, quote } = item;
    if (quote) {
      if (!item.closed) {
        if (tolerant) break;
        const part = item.kind === "string" ? "текст" : "имя столбца";
        throw new Error(
          `Закройте ${part} знаком «${quote}». Начало фрагмента на позиции ${start + 1}.`,
        );
      }
      tokens.push({
        kind: item.kind === "string" ? "string" : "name",
        value: text.slice(1, -1).replaceAll(quote.repeat(2), quote),
        start,
        end,
        quoted: true,
      });
      continue;
    }
    if (item.kind === "symbol" && !symbolPattern.test(text) && !tolerant)
      throw new Error(
        `Символ «${text}» на позиции ${start + 1} не поддерживается.`,
      );
    if (item.kind === "name") {
      // Classify keywords in context so existing columns named LIKE or AND
      // still resolve at operand positions, including during rename.
      const prev = tokens.at(-1);
      const afterValue = endsOperand(prev);
      const next = raw[index + 1];
      const word = text.toUpperCase();
      const infix = isInfixWord(word);
      const afterNot =
        prev?.kind === "symbol" &&
        prev.value === "NOT" &&
        endsOperand(tokens.at(-2));
      const opensCase =
        word === "CASE" &&
        next?.kind === "name" &&
        next.text.toUpperCase() === "WHEN";
      const casePart =
        cases > 0 &&
        (afterValue || (prev?.kind === "symbol" && prev.value === "CASE")) &&
        ["WHEN", "THEN", "ELSE", "END"].includes(word);
      // At an operand position a legacy column named NOT can itself be
      // followed by a predicate, e.g. NOT IS NULL or NOT ILIKE 'x%'.
      const notColumn =
        word === "NOT" &&
        !afterValue &&
        next &&
        (next.text === "+" ||
          next.text === "-" ||
          (next.kind === "name" && isInfixWord(next.text.toUpperCase()))) &&
        resolveColumn(text, columns);
      const not =
        word === "NOT" &&
        !notColumn &&
        (afterValue ||
          (next &&
            (next.kind !== "symbol" ||
              next.text === "(" ||
              next.text === "+" ||
              next.text === "-")));
      if (opensCase || casePart || not || (infix && (afterValue || afterNot))) {
        if (opensCase) cases++;
        if (word === "END") cases--;
        tokens.push({ kind: "symbol", value: word, start, end });
        continue;
      }
    }
    tokens.push({
      kind: item.kind === "reference" ? "name" : item.kind,
      value: text,
      start,
      end,
    });
  }
  return tokens;
}
function resolveColumn(value: string, columns: VisualTableColumn[]) {
  return (
    columns.find(
      (c) => c.name.toLocaleLowerCase() === value.toLocaleLowerCase(),
    ) ?? columns.find((c) => c.id === value)
  );
}
function resolveColumnToken(
  token: Token,
  next: Token | undefined,
  columns: VisualTableColumn[],
) {
  if (
    token.kind !== "name" ||
    (!token.quoted &&
      ((next?.kind === "symbol" && next.value === "(") ||
        ["null", "true", "false"].includes(token.value.toLowerCase())))
  )
    return;
  return resolveColumn(token.value, columns);
}

export function visualFormulaColumnReferences(
  formula: string,
  columns: VisualTableColumn[],
): { start: number; end: number; columnId: string }[] {
  const tokens = tokenize(formula, true, columns);
  return tokens.flatMap((token, index) => {
    const column = resolveColumnToken(token, tokens[index + 1], columns);
    return column
      ? [{ start: token.start, end: token.end, columnId: column.id }]
      : [];
  });
}

export function parseVisualTableFormula(
  formula: string,
  columns: VisualTableColumn[],
): VisualFormulaNode {
  if (formula.length > visualFormulaLengthLimit)
    throw new Error("Формула превышает 2 000 символов.");
  const tokens = tokenize(formula, false, columns);
  let position = 0;
  let depth = 0;
  let insideAggregate = false;
  function take(value: string) {
    const token = tokens[position];
    if (token?.kind !== "symbol" || token.value !== value) return false;
    position++;
    return true;
  }
  function describe(token: Token) {
    const text = formula.slice(token.start, token.end);
    return `«${text.length > 40 ? text.slice(0, 39) + "…" : text}» (позиция ${token.start + 1})`;
  }
  function expected(message: string): never {
    const token = tokens[position];
    throw new Error(
      token
        ? `${message} перед ${describe(token)}.`
        : `${message} в конце формулы.`,
    );
  }
  function close(fn?: string) {
    if (take(")")) return;
    if (fn && tokens[position])
      expected(`В ${fn} укажите оператор, запятую или «)»`);
    expected(fn ? `Закройте скобку ${fn}` : "Закройте скобку");
  }
  function requireText(
    node: VisualFormulaNode,
    operator: Token,
    side: "left" | "right",
  ) {
    const type = inferVisualFormulaType(node, columns);
    if (!type || type === "text") return;
    const column =
      node.kind === "column" && columns.find((c) => c.id === node.id);
    if (column)
      throw new Error(
        `Для ${describe(operator)} нужен текст. Столбец «${column.name}» имеет тип «${type === "number" ? "Число" : "Да / нет"}».`,
      );
    throw new Error(
      side === "left"
        ? `Слева от ${describe(operator)} нужен текст или текстовый столбец.`
        : `После ${describe(operator)} нужен текстовый шаблон в одинарных кавычках, например '%слово%'.`,
    );
  }
  function list(name: string) {
    const args: VisualFormulaNode[] = [];
    if (!take(")")) {
      do {
        const next = tokens[position];
        if (
          !next ||
          (next.kind === "symbol" && [",", ")"].includes(next.value))
        )
          expected(`В ${name} укажите аргумент №${args.length + 1}`);
        args.push(parse(0));
      } while (take(","));
      close(name);
    }
    return args;
  }
  function call(token: Token): VisualFormulaNode {
    const name = token.value.toLowerCase();
    const definition = visualFormulaCatalog.get(name);
    if (!definition) {
      if (isVisualTablePatternOperator(name.toUpperCase()))
        throw new Error(
          `Поставьте ${describe(token)} между текстом и шаблоном, например 'Москва' ${name.toUpperCase()} '%оск%'.`,
        );
      throw new Error(
        `Функция ${token.value} не поддерживается в формулах таблицы. Доступные функции собраны в меню ƒ.`,
      );
    }
    const window = Boolean(definition.aggregate);
    if (window && insideAggregate)
      throw new Error("Нельзя вкладывать агрегатные функции друг в друга.");
    const outer = insideAggregate;
    insideAggregate ||= window;
    let args: VisualFormulaNode[];
    if (name === "count" && take("*")) {
      close("COUNT");
      args = [];
    } else args = list(name.toUpperCase());
    insideAggregate = outer;
    validateVisualFormulaCall(name, args, columns);
    if (name === "count" && !args.length)
      args.push({ kind: "number", value: "1" });
    return { kind: "call", name, args, window };
  }
  // Searched CASE has the same lazy branches and NULL behaviour as nested IF.
  function conditional(): VisualFormulaNode {
    const branches: {
      condition: VisualFormulaNode;
      value: VisualFormulaNode;
    }[] = [];
    while (take("WHEN")) {
      if (depth + branches.length > 64)
        throw new Error("Формула слишком сложная.");
      const condition = parse(0);
      if (!take("THEN")) expected("После условия WHEN укажите THEN");
      branches.push({ condition, value: parse(0) });
    }
    let otherwise: VisualFormulaNode = take("ELSE")
      ? parse(0)
      : { kind: "literal", value: null };
    if (!take("END")) expected("Завершите CASE словом END");
    for (const { condition, value } of branches.reverse())
      otherwise = {
        kind: "call",
        name: "if",
        args: [condition, value, otherwise],
        window: false,
      };
    return otherwise;
  }
  function primary(): VisualFormulaNode {
    if (++depth > 64) throw new Error("Формула слишком сложная.");
    try {
      if (take("NOT")) return { kind: "unary", op: "NOT", value: parse(3) };
      if (take("CASE")) return conditional();
      for (const op of ["+", "-"] as const)
        if (take(op)) return { kind: "unary", op, value: primary() };
      if (take("(")) {
        const value = parse(0);
        close();
        return value;
      }
      const token = tokens[position++];
      if (!token) throw new Error("Завершите выражение.");
      if (token.kind === "number")
        return { kind: "number", value: token.value };
      if (token.kind === "string")
        return { kind: "literal", value: token.value };
      if (token.kind !== "name")
        throw new Error(
          `Вместо ${describe(token)} укажите значение, столбец или функцию.`,
        );
      if (!token.quoted && take("(")) return call(token);
      const word = token.value.toLowerCase();
      if (!token.quoted && ["null", "true", "false"].includes(word))
        return {
          kind: "literal",
          value: word === "null" ? null : word === "true",
        };
      const column = resolveColumn(token.value, columns);
      if (!column && formula[token.start] === '"')
        throw new Error(
          `Нет столбца ${describe(token)}. Выберите имя из списка «Столбцы». Для обычного текста используйте одинарные кавычки.`,
        );
      if (!column) throw new Error(`Нет столбца «${token.value}».`);
      return { kind: "column", id: column.id };
    } finally {
      depth--;
    }
  }
  function compare(left: VisualFormulaNode, token: Token): VisualFormulaNode {
    if (token.value === "IS") {
      const negate = take("NOT");
      const next = tokens[position];
      if (
        next?.kind !== "name" ||
        next.quoted ||
        next.value.toUpperCase() !== "NULL"
      )
        expected("После IS или IS NOT укажите NULL");
      position++;
      const value: VisualFormulaNode = {
        kind: "unary",
        op: "IS NULL",
        value: left,
      };
      return negate ? { kind: "unary", op: "NOT", value } : value;
    }
    if (token.value === "IN") {
      if (!take("(")) expected("После IN откройте скобку");
      const values = list("IN");
      if (!values.length)
        throw new Error("Укажите хотя бы одно значение в списке IN.");
      return { kind: "in", value: left, values };
    }
    if (token.value === "BETWEEN") {
      const low = parse(predicateLevel + 1);
      if (!take("AND")) expected("Укажите AND между границами BETWEEN");
      return {
        kind: "between",
        value: left,
        low,
        high: parse(predicateLevel + 1),
      };
    }
    requireText(left, token, "left");
    const next = tokens[position];
    if (
      !next ||
      (next.kind === "symbol" && next.value !== "(" && next.value !== "CASE") ||
      (next.kind === "name" &&
        next.quoted &&
        !resolveColumn(next.value, columns))
    )
      throw new Error(
        `После ${describe(token)} нужен текстовый шаблон. Заключите его в одинарные кавычки, например '%слово%'. Двойные кавычки обозначают столбец.`,
      );
    const right = parse(predicateLevel + 1);
    requireText(right, token, "right");
    return { kind: "binary", op: token.value, left, right };
  }
  function parse(min: number): VisualFormulaNode {
    let left = primary();
    while (position < tokens.length) {
      const token = tokens[position];
      if (token.kind !== "symbol") break;
      const negate = token.value === "NOT";
      const operator = negate ? tokens[position + 1] : token;
      if (!operator || operator.kind !== "symbol") break;
      const op = operator.value;
      const predicate =
        isVisualTablePatternOperator(op) || op === "IN" || op === "BETWEEN";
      if (negate && !predicate) break;
      const level = predicate ? predicateLevel : priority.get(op);
      if (level === undefined || level < min) break;
      position += negate ? 2 : 1;
      if (predicate || op === "IS") {
        const value = compare(left, operator);
        left = negate ? { kind: "unary", op: "NOT", value } : value;
      } else {
        left = { kind: "binary", op, left, right: parse(level + 1) };
      }
    }
    return left;
  }
  take("=");
  const node = parse(0);
  if (position < tokens.length)
    throw new Error(`Неожиданная часть формулы ${describe(tokens[position])}.`);
  return node;
}
export function visualFormulaDependencies(node: VisualFormulaNode): string[] {
  switch (node.kind) {
    case "column":
      return [node.id];
    case "unary":
      return visualFormulaDependencies(node.value);
    case "binary":
      return [
        ...visualFormulaDependencies(node.left),
        ...visualFormulaDependencies(node.right),
      ];
    case "in":
      return [node.value, ...node.values].flatMap(visualFormulaDependencies);
    case "between":
      return [node.value, node.low, node.high].flatMap(
        visualFormulaDependencies,
      );
    case "call":
      return node.args.flatMap(visualFormulaDependencies);
    default:
      return [];
  }
}
function rewriteReferences(
  formula: string,
  replacement: (token: Token, next?: Token) => string | undefined,
  tolerant = false,
  columns?: VisualTableColumn[],
) {
  const tokens = tokenize(formula, tolerant, columns);
  let result = "",
    offset = 0;
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token.kind !== "name") continue;
    const name = replacement(token, tokens[index + 1]);
    if (name === undefined) continue;
    result +=
      formula.slice(offset, token.start) +
      formatVisualFormulaColumnReference(name);
    offset = token.end;
  }
  return result + formula.slice(offset);
}

/** Present legacy references in SQL notation without changing quoted text or unfinished input. */
export function normalizeVisualFormulaQuotes(formula: string): string {
  if (!formula.includes("[")) return formula;
  const normalized = rewriteReferences(
    formula,
    (token) => (formula[token.start] === "[" ? token.value : undefined),
    true,
  );
  // Escaping embedded quotes must not make a valid legacy formula too long to save.
  return normalized.length <= visualFormulaLengthLimit ? normalized : formula;
}

/** Resolve against the original schema, including references written as an ID.
 * A new label can hide an ID even if its own column did not change. */
export function rebindVisualFormulaReferences(
  formula: string,
  before: VisualTableColumn[],
  after: VisualTableColumn[],
): string {
  return rewriteReferences(
    formula,
    (token, next) => {
      const original = resolveColumnToken(token, next, before);
      if (!original) return;
      const target = after.find((column) => column.id === original.id);
      if (!target)
        throw new Error(`В формуле используется столбец «${original.name}».`);
      if (
        original.name !== target.name ||
        resolveColumn(token.value, after)?.id !== original.id
      )
        return target.name;
    },
    false,
    before,
  );
}
