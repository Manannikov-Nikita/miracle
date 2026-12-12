import type { VisualTableColumn } from "./visual-table.js";

export const visualFormulaLengthLimit = 2000;

export function formatVisualFormulaColumnReference(name: string) {
  return `"${name.replaceAll('"', '""')}"`;
}

export type VisualFormulaNode =
  | { kind: "column"; id: string }
  | { kind: "number"; value: string }
  | { kind: "literal"; value: string | boolean | null }
  | { kind: "unary"; op: "+" | "-"; value: VisualFormulaNode }
  | {
      kind: "binary";
      op: string;
      left: VisualFormulaNode;
      right: VisualFormulaNode;
    }
  | { kind: "call"; name: string; args: VisualFormulaNode[]; window: boolean };

type Token = {
  kind: "name" | "number" | "string" | "symbol";
  value: string;
  start: number;
  end: number;
  quoted?: boolean;
};
export const visualTableScalarFunctions = new Set([
  "abs",
  "round",
  "ceil",
  "floor",
  "sqrt",
  "power",
  "coalesce",
  "nullif",
  "lower",
  "upper",
  "length",
  "trim",
  "concat",
  "if",
  "greatest",
  "least",
]);
export const visualTableAggregateFunctions = new Set([
  "sum",
  "avg",
  "min",
  "max",
  "count",
]);
function tokenize(source: string, tolerant = false): Token[] {
  const tokens: Token[] = [];
  for (let i = 0; i < source.length;) {
    if (/\s/u.test(source[i])) {
      i++;
      continue;
    }
    const start = i;
    const rest = source.slice(i);
    const numeric = rest.match(/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/);
    if (numeric) {
      i += numeric[0].length;
      tokens.push({ kind: "number", value: numeric[0], start, end: i });
      continue;
    }
    if (["[", '"', "'"].includes(source[i])) {
      const open = source[i++],
        close = open === "[" ? "]" : open;
      let value = "",
        closed = false;
      while (i < source.length) {
        if (source[i] === close) {
          if (source[i + 1] === close) {
            value += close;
            i += 2;
            continue;
          }
          i++;
          closed = true;
          break;
        }
        value += source[i++];
      }
      if (!closed) {
        if (tolerant) break;
        throw new Error("Закройте кавычку или скобку в формуле.");
      }
      tokens.push({
        kind: open === "'" ? "string" : "name",
        value,
        start,
        end: i,
        quoted: true,
      });
      continue;
    }
    const name = rest.match(/^[\p{L}_][\p{L}\p{N}_]*/u);
    if (name) {
      i += name[0].length;
      tokens.push({ kind: "name", value: name[0], start, end: i });
      continue;
    }
    const symbol =
      rest.match(/^(?:<=|>=|!=|<>|[+*/%,()=<>-])/)?.[0] ??
      (tolerant ? source[i] : undefined);
    if (!symbol)
      throw new Error(`Неподдерживаемый символ в формуле: ${source[i]}`);
    i += symbol.length;
    tokens.push({ kind: "symbol", value: symbol, start, end: i });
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
  const tokens = tokenize(formula, true);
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
  const tokens = tokenize(formula.trim().replace(/^=/, ""));
  let position = 0,
    depth = 0;
  const priority: Record<string, number> = {
    "=": 1,
    "!=": 1,
    "<>": 1,
    "<": 1,
    ">": 1,
    "<=": 1,
    ">=": 1,
    "+": 2,
    "-": 2,
    "*": 3,
    "/": 3,
    "%": 3,
  };
  const take = (value: string) =>
    tokens[position]?.kind === "symbol" &&
    tokens[position]?.value === value &&
    (position++, true);
  function primary(): VisualFormulaNode {
    if (++depth > 64) throw new Error("Формула слишком сложная.");
    try {
      for (const op of ["+", "-"] as const)
        if (take(op)) return { kind: "unary", op, value: primary() };
      if (take("(")) {
        const value = parse(0);
        if (!take(")")) throw new Error("Закройте скобку в формуле.");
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
          `Ожидалось имя столбца, число или функция: ${token.value}`,
        );
      if (!token.quoted && take("(")) {
        const name = token.value.toLowerCase();
        if (
          !visualTableScalarFunctions.has(name) &&
          !visualTableAggregateFunctions.has(name)
        )
          throw new Error(`Функция ${token.value} не поддерживается.`);
        const args: VisualFormulaNode[] = [];
        if (!take(")")) {
          if (name === "count" && take("*"))
            args.push({ kind: "number", value: "1" });
          else
            do {
              args.push(parse(0));
            } while (take(","));
          if (!take(")")) throw new Error("Проверьте аргументы функции.");
        }
        if (!args.length || args.length > 20)
          throw new Error("Проверьте количество аргументов функции.");
        return {
          kind: "call",
          name,
          args,
          window: visualTableAggregateFunctions.has(name),
        };
      }
      if (
        !token.quoted &&
        ["null", "true", "false"].includes(token.value.toLowerCase())
      )
        return {
          kind: "literal",
          value:
            token.value.toLowerCase() === "null"
              ? null
              : token.value.toLowerCase() === "true",
        };
      const column = resolveColumn(token.value, columns);
      if (!column) throw new Error(`Нет столбца «${token.value}».`);
      return { kind: "column", id: column.id };
    } finally {
      depth--;
    }
  }
  function parse(min: number): VisualFormulaNode {
    let left = primary();
    while (position < tokens.length) {
      const token = tokens[position],
        level = token.kind === "symbol" ? (priority[token.value] ?? -1) : -1;
      if (level < min) break;
      position++;
      left = { kind: "binary", op: token.value, left, right: parse(level + 1) };
    }
    return left;
  }
  const node = parse(0);
  if (position < tokens.length)
    throw new Error(`Неожиданная часть формулы: ${tokens[position].value}`);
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
) {
  const tokens = tokenize(formula, tolerant);
  let result = "",
    offset = 0;
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token.kind !== "name") continue;
    const name = replacement(token, tokens[index + 1]);
    if (name === undefined) continue;
    result +=
      formula.slice(offset, token.start) + formatVisualFormulaColumnReference(name);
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

export function renameVisualFormulaReferences(
  formula: string,
  columns: VisualTableColumn[],
  id: string,
  name: string,
): string {
  return rewriteReferences(formula, (token, next) =>
    resolveColumnToken(token, next, columns)?.id === id ? name : undefined,
  );
}
