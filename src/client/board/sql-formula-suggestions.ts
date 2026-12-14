import type { VisualTableColumn } from "../../shared/visual-table";
import {
  inferVisualFormulaType,
  visualFormulaCatalog,
  visualFormulaOperators as operators,
  type VisualFormulaDefinition,
  type VisualFormulaOperator,
} from "../../shared/visual-formula-catalog";
import {
  formatVisualFormulaColumnReference,
  parseVisualTableFormula,
  scanVisualFormula,
  type VisualFormulaToken as Token,
} from "../../shared/visual-table-formula";

type Help = Pick<
  VisualFormulaDefinition,
  "signature" | "description" | "example" | "inputs"
>;
type ValueType = VisualTableColumn["type"];

export type SqlFormulaFunctionSuggestion = Help & {
  kind: "function";
  id: string;
  label: string;
  aggregate: boolean;
};

export type SqlFormulaOperatorSuggestion =
  | VisualFormulaOperator
  | (Help & { kind: "literal"; id: string; label: string });

export type SqlFormulaSuggestion =
  | SqlFormulaFunctionSuggestion
  | SqlFormulaOperatorSuggestion
  | {
      kind: "column";
      id: string;
      label: string;
      columnType: ValueType;
      formula?: string;
    };

const functions: SqlFormulaFunctionSuggestion[] = [...visualFormulaCatalog].map(
  ([id, { signature, description, example, inputs, aggregate }]) => ({
    kind: "function",
    id,
    label: id.toUpperCase(),
    aggregate: Boolean(aggregate),
    signature,
    description,
    example,
    inputs,
  }),
);

const functionsById = new Map(functions.map((item) => [item.id, item]));
const round = functionsById.get("round")!;
const precisions = ["0", "1", "2", "3", "-1", "-2"].map(
  (label): SqlFormulaOperatorSuggestion => ({
    kind: "literal",
    id: "precision-" + label,
    label,
    signature: `ROUND(число, ${label})`,
    description: round.description,
    example: `ROUND(123.456, ${label})`,
    inputs: round.inputs,
  }),
);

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
  "||",
  "AND",
  "OR",
  "NOT",
  "BETWEEN",
  "WHEN",
  "THEN",
  "ELSE",
]);

type CompletionRange = {
  start: number;
  end: number;
  prefix: string;
  quoted?: true;
  openParen?: Token;
  emptyCallEnd?: number;
  operator?: { left: string; hasRight: boolean };
  precision?: boolean;
};

type CompletionContext = {
  enclosingFunction?: SqlFormulaFunctionSuggestion;
  patternHelp?: SqlFormulaOperatorSuggestion;
  argument?: number;
  insideAggregate: boolean;
  range?: CompletionRange;
};

function word(token?: Token) {
  return token?.kind === "name" ? token.text.toUpperCase() : undefined;
}

function precedingOperator(tokens: Token[], index: number) {
  const name = word(tokens[index - 1]);
  if (!name) return;
  const previous = word(tokens[index - 2]);
  return (
    operators.find((item) => item.label === `${previous} ${name}`) ??
    operators.find((item) => item.label === name)
  );
}

function followedByOperator(token?: Token) {
  const name = word(token);
  return (
    name &&
    operators.some((item) => !item.prefix && item.label.split(" ")[0] === name)
  );
}

type Frame = {
  fn?: SqlFormulaFunctionSuggestion;
  argument: number;
  start: number;
};

function enterGroup(tokens: Token[], index: number): Frame {
  const previous = tokens[index - 1];
  return {
    fn:
      previous?.kind === "name"
        ? functionsById.get(previous.text.toLowerCase())
        : undefined,
    argument: 0,
    start: tokens[index].end,
  };
}

// Only split top-level conditions. The AND in BETWEEN belongs to its bounds.
function operandStart(tokens: Token[], start: number, endIndex: number) {
  let groups = 0;
  let between = false;
  let cases = 0;
  let current = start;
  for (let i = 0; i < endIndex; i++) {
    const token = tokens[i];
    if (token.start < start) continue;
    if (token.text === "(") groups++;
    if (token.text === ")") groups--;
    if (groups) continue;
    const keyword = word(token);
    if (keyword === "CASE") cases++;
    if (keyword === "END") cases--;
    if (keyword === "BETWEEN") between = true;
    if (keyword === "AND" && between) {
      between = false;
      continue;
    }
    if (keyword && ["WHEN", "THEN", "ELSE", "OR", "AND"].includes(keyword)) {
      current = token.end;
      if (!cases) start = current;
    }
  }
  return cases ? current : start;
}

/** A window call must not contain or be wrapped by another window call. */
export function wouldNestAggregate(
  formula: string,
  start: number,
  end: number,
) {
  const tokens = scanVisualFormula(formula);
  const stack: Frame[] = [];
  for (let i = 0; i < tokens.length && tokens[i].start < end; i++) {
    const token = tokens[i];
    if (token.start >= start && stack.some((frame) => frame.fn?.aggregate))
      return true;
    if (token.text === "(") {
      const frame = enterGroup(tokens, i);
      if (frame.fn?.aggregate && token.start >= start) return true;
      stack.push(frame);
    } else if (token.text === ")") stack.pop();
  }
  return false;
}

function completionContext(formula: string, cursor: number): CompletionContext {
  if (cursor < 0 || cursor > formula.length) return { insideAggregate: false };
  const tokens = scanVisualFormula(formula);
  const stack: Frame[] = [];
  let index = 0;
  let caseDepth = 0;
  while (tokens[index]?.end <= cursor) {
    const token = tokens[index];
    if (
      token.end === cursor &&
      (token.kind === "name" || token.closed === false)
    )
      break;
    if (word(token) === "CASE" && word(tokens[index + 1]) === "WHEN")
      caseDepth++;
    else if (caseDepth && word(token) === "END") caseDepth--;
    else if (token.text === "(") stack.push(enterGroup(tokens, index));
    else if (token.text === ")") stack.pop();
    else if (token.text === "," && stack.length) {
      const current = stack[stack.length - 1];
      current.argument++;
      current.start = token.end;
    }
    index++;
  }

  const call = stack.filter((frame) => frame.fn).at(-1);
  const context = {
    enclosingFunction: call?.fn,
    argument: call?.argument,
    insideAggregate: stack.some((frame) => frame.fn?.aggregate),
  };
  const token = tokens[index];
  const previous = tokens[index - 1];
  const active = token?.start < cursor ? token : undefined;
  const following = tokens[index + (active ? 1 : 0)];
  const beforeCaseSeparator =
    caseDepth > 0 &&
    ["WHEN", "THEN", "ELSE", "END"].includes(word(following) ?? "");
  if (call?.fn) {
    const definition = visualFormulaCatalog.get(call.fn.id)!;
    if (call.argument >= definition.maxArgs) return context;
    if (
      call.fn.id === "count" &&
      previous?.text === "*" &&
      tokens[index - 2]?.end === call.start
    )
      return context;
    if (definition.argumentTypes?.[call.argument] === "precision") {
      const prefix = formula.slice(call.start, cursor).trimStart();
      if (!/^[+-]?\d*$/.test(prefix) || (following && following.text !== ")"))
        return context;
      return {
        ...context,
        range: {
          start: cursor - prefix.length,
          end: active?.end ?? cursor,
          prefix: prefix.replace(/^\+/, ""),
          precision: true,
        },
      };
    }
  }

  const operator = precedingOperator(tokens, index);
  if (operator?.label.endsWith("LIKE") && (!active || active.kind === "string"))
    return { ...context, patternHelp: operator };
  if (word(previous) === "CASE" && (!active || active.kind === "name"))
    return {
      ...context,
      range: {
        start: previous.start,
        end: active?.end ?? cursor,
        prefix: formula.slice(previous.start, cursor).replace(/\s+/g, " "),
      },
    };

  // Include unfinished multi-word operators in the replacement range.
  let opIndex = index;
  if (word(previous) === "NOT" || word(previous) === "IS") {
    opIndex--;
    if (word(tokens[opIndex - 1]) === "IS") opIndex--;
  }
  const left = tokens[opIndex - 1];
  const start = active?.start ?? cursor;
  const opStart = opIndex === index ? start : tokens[opIndex].start;
  const hasRight = Boolean(
    following &&
    !beforeCaseSeparator &&
    following.text !== ")" &&
    following.text !== ",",
  );
  if (
    left &&
    left.end < opStart &&
    (left.kind === "reference" ||
      left.kind === "string" ||
      (left.kind === "name" &&
        !expressionPredecessors.has(word(left)!) &&
        !operator?.suffix) ||
      left.text === ")" ||
      left.kind === "number") &&
    (!active || active.kind === "name") &&
    !followedByOperator(following) &&
    (!hasRight || following.kind !== "symbol" || following.text === "(")
  ) {
    const leftStart = operandStart(tokens, stack.at(-1)?.start ?? 0, opIndex);
    const operand = formula.slice(leftStart, left.end);
    if (
      left.kind === "number" &&
      !active &&
      operand.trim().replace(/^=/, "").trim() === left.text
    )
      return context;
    return {
      ...context,
      range: {
        start: opStart,
        end: active?.end ?? cursor,
        prefix: formula.slice(opStart, cursor).replace(/\s+/g, " "),
        operator: {
          left: operand,
          hasRight,
        },
      },
    };
  }
  if (
    previous &&
    !operator &&
    !expressionPredecessors.has(word(previous) ?? previous.text)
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
  if (openParen && !context.insideAggregate) {
    let depth = 1;
    for (let i = index + 2; i < tokens.length && depth; i++) {
      if (tokens[i].text === ")") depth--;
      if (tokens[i].text !== "(") continue;
      if (enterGroup(tokens, i).fn?.aggregate) {
        context.insideAggregate = true;
        break;
      }
      depth++;
    }
  }
  if (
    following &&
    !beforeCaseSeparator &&
    !followedByOperator(following) &&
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
    range = {
      start,
      end: active?.end ?? cursor,
      prefix: formula.slice(start, cursor),
      openParen,
      emptyCallEnd:
        openParen && tokens[index + 2]?.text === ")"
          ? tokens[index + 2].end
          : undefined,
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
  if (item.kind === "literal")
    return Boolean(range.precision) && label.startsWith(prefix);
  if (item.kind === "operator") {
    if (item.prefix)
      return (
        !range.operator &&
        !range.quoted &&
        !range.openParen &&
        !range.precision &&
        prefix.length > 0 &&
        label.startsWith(prefix)
      );
    if (range.operator?.hasRight && !item.suffix) return false;
    return Boolean(range.operator) && label.startsWith(prefix);
  }
  if (range.operator || range.precision) return false;
  if (item.kind === "column") return !range.openParen && label.includes(prefix);
  return (
    !range.quoted &&
    item.kind === "function" &&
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
  patternHelp?: SqlFormulaOperatorSuggestion;
} {
  const { range, enclosingFunction, insideAggregate, patternHelp, argument } =
    completionContext(formula, cursor);
  const available = columns.filter((column) => column.id !== currentColumnId);
  const numericColumn = available.find((column) => column.type === "number");
  const textColumn = available.find((column) => column.type === "text");
  const booleanColumn = available.find((column) => column.type === "boolean");
  const exampleFor = (item: SqlFormulaFunctionSuggestion) => {
    if (item.id === "if" && textColumn)
      return {
        ...item,
        example: `IF(${formatVisualFormulaColumnReference(textColumn.name)} ILIKE '%слово%', 'Есть', 'Нет')`,
      };
    const column =
      numericColumn ??
      (item.id === "sum" ? booleanColumn : undefined) ??
      (["min", "max", "count"].includes(item.id) ? available[0] : undefined);
    if (!item.aggregate || !column) return item;
    return {
      ...item,
      example: `${item.label}(${formatVisualFormulaColumnReference(column.name)})`,
    };
  };
  const help = enclosingFunction && exampleFor(enclosingFunction);
  if (!range) return { items: [], enclosingFunction: help, patternHelp };
  if (range.precision)
    return {
      items: precisions.filter((item) => matches(item, range, insideAggregate)),
      enclosingFunction: help,
    };
  if (range.operator) {
    const { left } = range.operator;
    const type = expressionType(left, available);
    const items = operators.filter((item) => {
      if (!type || !matches(item, range, insideAggregate)) return false;
      if (item.label.endsWith("LIKE") || item.label === "||")
        return type === "text";
      if (item.label === "AND" || item.label === "OR")
        return type === "boolean";
      return type !== "boolean" || item.label.startsWith("IS ");
    });
    return { items, enclosingFunction: help };
  }

  const expected =
    help && visualFormulaCatalog.get(help.id)?.argumentTypes?.[argument ?? 0];
  const preferredType =
    expected === "integer" || expected === "numberOrBoolean"
      ? "number"
      : expected;
  if (preferredType) {
    const matchesType = (column: VisualTableColumn) =>
      column.type === preferredType
        ? 2
        : Number(expected === "numberOrBoolean" && column.type === "boolean");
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
  if (range.prefix) candidates.push(...operators.filter((item) => item.prefix));
  const prefix = range.prefix.toLocaleLowerCase();
  const items = candidates.filter((item) =>
    matches(item, range, insideAggregate),
  );
  if (prefix) {
    const startsWith = (item: SqlFormulaSuggestion) =>
      item.label.toLocaleLowerCase().startsWith(prefix);
    items.sort(
      (a, b) =>
        Number(startsWith(b)) - Number(startsWith(a)) ||
        (a.kind === "function" && b.kind === "function"
          ? a.label.length - b.label.length
          : 0),
    );
  }
  return { items, enclosingFunction: help };
}

export function expressionType(
  expression: string,
  columns: readonly VisualTableColumn[],
) {
  try {
    return inferVisualFormulaType(
      parseVisualTableFormula(expression, [...columns]),
      columns,
    );
  } catch {
    // Incomplete left operands must not offer operations for an inferred type.
    return undefined;
  }
}

function resultExamples(type: ValueType) {
  if (type === "text") return ["'Есть'", "'Нет'"];
  if (type === "boolean") return ["TRUE", "FALSE"];
  return ["1", "0"];
}

export function formulaCallEdit(
  name: string,
  argument: string,
  resultType: ValueType,
  inputType?: ValueType,
) {
  const definition = visualFormulaCatalog.get(name.toLowerCase())!;
  const args = [...(definition.template ?? [])];
  if (name === "IF") {
    args.splice(1, 2, ...resultExamples(resultType));
    if (argument && inputType === "text") {
      const prefix = `IF(${argument} ILIKE '%`;
      return {
        text: `${prefix}слово%', ${args[1]}, ${args[2]})`,
        cursor: prefix.length,
        selectTo: prefix.length + "слово".length,
      };
    }
  } else if (name === "NULLIF" && inputType) {
    args[1] =
      inputType === "text" ? "''" : inputType === "boolean" ? "FALSE" : "0";
  }
  if (argument) args[0] = argument;
  const text = `${name}(${args.join(", ")})`;
  const selected = argument ? 1 : 0;
  if (!args[selected]) return { text, cursor: text.length - 1 };
  const cursor = name.length + 1 + (argument ? argument.length + 2 : 0);
  return { text, cursor, selectTo: cursor + args[selected].length };
}

/** Return the one formula edit plus the post-edit caret offset, all in UTF-16 code units. */
export function getSqlFormulaSuggestionEdit(
  formula: string,
  cursor: number,
  item: SqlFormulaSuggestion,
  resultType: ValueType = "number",
):
  | {
      start: number;
      end: number;
      text: string;
      cursor: number;
      selectTo?: number;
    }
  | undefined {
  const { range, insideAggregate } = completionContext(formula, cursor);
  if (!range || !matches(item, range, insideAggregate)) return;
  const { start, end, openParen } = range;
  if (item.kind === "literal") {
    return { start, end, text: item.label, cursor: start + item.label.length };
  }
  if (item.kind === "operator") {
    if (item.prefix) {
      const [yes, no] = resultExamples(resultType);
      const text =
        item.id === "case"
          ? `CASE WHEN TRUE THEN ${yes} ELSE ${no} END`
          : "NOT (TRUE)";
      const offset = start + text.indexOf("TRUE");
      return { start, end, text, cursor: offset, selectTo: offset + 4 };
    }
    if (range.operator?.hasRight) {
      const gap = formula.slice(end).search(/\S/);
      const text = item.label + (gap ? "" : " ");
      const quote = formula[end + gap] === "'" ? 1 : 0;
      return { start, end, text, cursor: start + text.length + gap + quote };
    }
    const text = item.label + (item.suffix ?? "");
    const offset = item.label.endsWith("LIKE")
      ? text.length - 2
      : item.label.endsWith("IN")
        ? text.length - 1
        : item.label.endsWith("BETWEEN")
          ? item.label.length + 1
          : text.length;
    return { start, end, text, cursor: start + offset };
  }
  if (item.kind === "column") {
    const text = formatVisualFormulaColumnReference(item.label);
    return { start, end, text, cursor: start + text.length };
  }
  const fillEmptyCall =
    range.emptyCallEnd && visualFormulaCatalog.get(item.id)?.template;
  if (openParen && !fillEmptyCall) {
    const text = item.label;
    return {
      start,
      end,
      text,
      cursor: openParen.end + text.length - (end - start),
    };
  }
  const edit = formulaCallEdit(item.label, "", resultType);
  return {
    start,
    end: range.emptyCallEnd ?? end,
    text: edit.text,
    cursor: start + edit.cursor,
    ...(edit.selectTo !== undefined && { selectTo: start + edit.selectTo }),
  };
}
