import { clickhouse, duckdb, sql as jdbc, trino } from "sql-formatter";
import type { Engine } from "../types.js";
import { hasClickhouseCombinator } from "../clickhouse-combinators.js";
import type { SqlContextToken as Token } from "../sql-completion-context.js";
import {
  AUTO_SQL_RULER_COLUMN,
  type SqlFormatPreferences,
} from "./preferences.js";
import { tokenizeFormatSql } from "./tokens.js";
import { displayWidth, indentation } from "./width.js";

type Parentheses = { start: number; commas: number[] };
type Branches = {
  start: number;
  when: number[];
  then: number[];
  otherwise?: number;
};
type Expression = (Parentheses | Branches) & { end: number };

const keyword = (token?: Token) =>
  token?.kind === "word" ? token.text.toUpperCase() : "";

// A table or CTE may itself be named e.g. logMap. Its column list is
// separate even if its name looks like a combined aggregate.
function declaresColumns(tokens: Token[], start: number, end: number) {
  let context = start - 2;
  while (tokens[context]?.text === ".") context -= 2;
  if (
    keyword(tokens[context]) === "EXISTS" &&
    keyword(tokens[context - 1]) === "NOT" &&
    keyword(tokens[context - 2]) === "IF"
  )
    context -= 3;
  return (
    /^(TABLE|INTO|VIEW|INDEX)$/.test(keyword(tokens[context])) ||
    (keyword(tokens[end + 1]) === "AS" && tokens[end + 2]?.text === "(")
  );
}

// Keep indexes into the original token stream. Only the whitespace before a
// token is editable. Comments occupy gaps too, and must stay byte-for-byte.
function expressions(tokens: Token[]) {
  const found = new Map<number, Expression>();
  const groups: Parentheses[] = [];
  const cases: Branches[] = [];
  for (const [i, token] of tokens.entries()) {
    if (token.text === "(") groups.push({ start: i, commas: [] });
    if (token.text === ")") {
      const group = groups.pop();
      if (group) found.set(group.start, { ...group, end: i });
    }
    const group = groups.at(-1);
    if (
      group &&
      token.text === "," &&
      token.depth === tokens[group.start].depth + 1
    )
      group.commas.push(i);

    const word = keyword(token);
    if (word === "CASE") cases.push({ start: i, when: [], then: [] });
    const item = cases.at(-1);
    if (!item || token.depth !== tokens[item.start].depth) continue;
    if (word === "WHEN") item.when.push(i);
    if (word === "THEN") item.then.push(i);
    if (word === "ELSE") item.otherwise = i;
    if (word === "END") {
      cases.pop();
      if (item.when.length && item.when.length === item.then.length)
        found.set(item.start, { ...item, end: i });
    }
  }
  return found;
}

export function formatSqlExpressions(
  sql: string,
  engine: Engine,
  options: SqlFormatPreferences,
) {
  const formatParens =
    /[ \t]\(/.test(sql) ||
    options.spaceBeforeCall ||
    options.spaceInsideCall ||
    options.spaceInsideParens ||
    options.spaceBeforeComma ||
    !options.spaceAfterComma ||
    options.argumentWrap !== "default";
  const formatCase =
    !options.caseWrapWhen ||
    !options.caseIndentWhen ||
    options.caseWrapThen ||
    options.caseAlignThen ||
    options.caseEnd !== "case" ||
    options.caseWrapResults ||
    options.caseCollapse;
  if (!formatParens && !formatCase) return sql;

  const { tokens, complete } = tokenizeFormatSql(sql, engine);
  if (!complete || !tokens.length) return sql;
  const spans = expressions(tokens);
  if (!spans.size) return sql;
  const gaps = tokens.map((token, i) =>
    sql.slice(i ? tokens[i - 1].end : 0, token.start),
  );
  const unit = options.indent === "tab" ? "\t" : " ".repeat(options.indent);
  const width = (text: string) => displayWidth(text, options.tabSize);
  const indent = (column: number) => indentation(column, unit, options.tabSize);
  const limit = options.maxLineLength || AUTO_SQL_RULER_COLUMN;

  function space(i: number, count = 1) {
    if (/^[ \t]*$/.test(gaps[i])) gaps[i] = " ".repeat(count);
  }
  function before(i: number, padding: string) {
    if (!/\S/.test(gaps[i])) gaps[i] = padding;
  }

  // sql-formatter renders built-ins and parameterized types without a space.
  // A user-defined function can have a gap before its argument list.
  if (formatParens) {
    const dialect = { clickhouse, duckdb, jdbc, trino }[engine]
      .tokenizerOptions;
    const types = new Set(
      dialect.reservedDataTypes.map((name) => name.toUpperCase()),
    );
    const argumentLists = new Set<number>();
    for (const [start, group] of spans) {
      if (!("commas" in group)) continue;
      const previous = tokens[start - 1];
      const word = keyword(previous);
      const beforeName = tokens[start - 2];
      const name = previous?.kind === "word" || previous?.kind === "quoted";
      // The upstream formatter treats composed names as identifiers and
      // separates the parameters of quantilesIf(...)(...) from its arguments.
      // Edit token gaps only, never the contents of comments or string literals.
      const argumentsOnly = argumentLists.has(start);
      const parameters =
        engine === "clickhouse" && name && tokens[group.end + 1]?.text === "(";
      const composed =
        engine === "clickhouse" && name && hasClickhouseCombinator(word);
      // Classify by expression position, not by a list of known built-ins.
      // Some dialects tokenize callable names as keywords or identifiers.
      const call =
        argumentsOnly ||
        (name &&
          !/^(IN|NOT|AND|OR|WHEN|THEN|ELSE|EXISTS|SELECT|WHERE|ON|HAVING|DISTINCT|ALL|ANY|SOME|CASE|BY|FROM|JOIN|WITH|BETWEEN|IS|LIKE|AS|SETS|UNION|EXCEPT|INTERSECT)$/.test(
            word,
          ) &&
          (composed ||
            parameters ||
            gaps[start] === "" ||
            /^(SELECT|DISTINCT|ALL|FROM|JOIN|WHERE|WHEN|THEN|ELSE|AND|OR|ON|HAVING|BY|WITH|NOT|BETWEEN|RETURNING|QUALIFY|PREWHERE)$/.test(
              keyword(beforeName),
            ) ||
            /^[.(,=+*/%<>!?:|-]$/.test(beforeName?.text ?? "")));
      if (
        types.has(word) ||
        /^(SELECT|WITH|FROM|VALUES)$/.test(keyword(tokens[start + 1])) ||
        /^(OVER|AS|VALUES|USING|FILTER)$/.test(word) ||
        declaresColumns(tokens, start, group.end)
      ) {
        spans.delete(start);
        continue;
      }
      if (call && parameters) argumentLists.add(group.end + 1);
      if (argumentsOnly) space(start, 0);
      else if (call) space(start, options.spaceBeforeCall ? 1 : 0);
      if (
        group.end > start + 1 &&
        (call ? options.spaceInsideCall : options.spaceInsideParens)
      ) {
        space(start + 1);
        space(group.end);
      }
      if (call)
        for (const comma of group.commas) {
          if (options.spaceBeforeComma) space(comma);
          if (!options.spaceAfterComma) space(comma + 1, 0);
        }
      if (!call || options.argumentWrap === "default" || !group.commas.length)
        spans.delete(start);
    }
  }

  // Only fold breaks belonging to this expression. Nested subqueries, multiline
  // strings and comments retain their layout even if the outer text is short.
  function fits(
    start: number,
    end: number,
    prefix: string,
    breaks: Map<number, string>,
  ) {
    let columns = width(prefix);
    for (let i = start; i <= end; i++) {
      if (i !== start) {
        if (/\S/.test(gaps[i])) return false;
        const gap = breaks.get(i) ?? gaps[i];
        if (gap.includes("\n")) return false;
        columns += width(gap);
      }
      if (tokens[i].text.includes("\n")) return false;
      columns += width(tokens[i].text);
      if (columns > limit) return false;
    }
    return true;
  }

  function layoutArguments(
    group: Parentheses & { end: number },
    prefix: string,
  ) {
    const { start, commas, end } = group;
    if (options.argumentWrap === "ifLong") {
      const inner = options.spaceInsideCall ? " " : "";
      const breaks = new Map([
        [start + 1, inner],
        [end, inner],
      ]);
      for (const comma of commas)
        breaks.set(comma + 1, options.spaceAfterComma ? " " : "");
      if (fits(start, end, prefix, breaks)) {
        for (const [i, gap] of breaks) before(i, gap);
        return;
      }
    }
    const base = prefix.match(/^[ \t]*/)?.[0] ?? "";
    before(start + 1, "\n" + base + unit);
    for (const comma of commas) before(comma + 1, "\n" + base + unit);
    before(end, "\n" + base);
  }

  function layoutCase(item: Branches & { end: number }, prefix: string) {
    const { start, when, then, otherwise, end } = item;
    if (options.caseCollapse) {
      const breaks = new Map<number, string>();
      for (const i of [...when, ...then, end]) breaks.set(i, " ");
      if (otherwise !== undefined) breaks.set(otherwise, " ");
      if (fits(start, end, prefix, breaks)) {
        for (const [i, gap] of breaks) before(i, gap);
        return;
      }
    }

    const column = width(prefix);
    const base =
      column < limit ? indent(column) : (prefix.match(/^[ \t]*/)?.[0] ?? "");
    const deeper = (padding: string) => indent(width(padding) + width(unit));
    const branch = options.caseIndentWhen ? deeper(base) : base;
    const wrapped = options.caseWrapWhen;
    for (const i of when) before(i, wrapped ? "\n" + branch : " ");
    const align = options.caseAlignThen && wrapped && !options.caseWrapThen;
    const lengths = align
      ? when.map((i, k) => {
          let condition = tokens[i].text;
          for (let j = i + 1; j < then[k]; j++)
            condition += gaps[j] + tokens[j].text;
          return condition.includes("\n") ? 0 : width(condition);
        })
      : [];
    const longest = lengths.reduce((n, size) => Math.max(n, size), 0);
    const canAlign = longest > 0 && width(branch) + longest + 5 <= limit;
    const thenIndent = options.caseWrapThen ? deeper(branch) : branch;
    for (const [k, i] of then.entries()) {
      if (options.caseWrapThen) before(i, "\n" + thenIndent);
      else if (canAlign && lengths[k]) space(i, longest - lengths[k] + 1);
      if (options.caseWrapResults) before(i + 1, "\n" + deeper(thenIndent));
    }
    if (otherwise !== undefined) {
      const aligned =
        options.caseAlignElse && (canAlign || options.caseWrapThen);
      const padding = aligned
        ? options.caseWrapThen
          ? thenIndent
          : indent(width(branch) + longest + 1)
        : branch;
      before(otherwise, wrapped || aligned ? "\n" + padding : " ");
      if (options.caseWrapResults)
        before(otherwise + 1, "\n" + deeper(padding));
    }
    before(
      end,
      options.caseEnd === "inline"
        ? " "
        : "\n" + (options.caseEnd === "when" ? branch : base),
    );
  }

  // Visit parents before their children so a newly wrapped argument or result
  // becomes the indentation base for any nested calls and CASE expressions.
  let line = "";
  const output: string[] = [];
  for (const [i, token] of tokens.entries()) {
    const gap = gaps[i];
    line = gap.includes("\n")
      ? gap.slice(gap.lastIndexOf("\n") + 1)
      : line + gap;
    const span = spans.get(i);
    if (span && "when" in span && formatCase) layoutCase(span, line);
    if (span && "commas" in span && formatParens) layoutArguments(span, line);
    output.push(gap, token.text);
    line = token.text.includes("\n")
      ? token.text.slice(token.text.lastIndexOf("\n") + 1)
      : line + token.text;
  }
  return output.join("") + sql.slice(tokens[tokens.length - 1].end);
}
