import type { Engine } from "../shared/types";
import {
  sqlQueryScopes,
  sqlScopeClauses,
  sqlScopeListItems,
  sqlProjectionAlias,
  type SqlContextToken as Token,
} from "./sql-completion-context";
import {
  AUTO_SQL_RULER_COLUMN,
  type SqlFormatPreferences as Options,
} from "./sql-format-preferences";
import {
  applySqlEdits,
  tokenizeFormatSql,
  type SqlEdit,
} from "./sql-format-tokens";
import { displayWidth } from "./sql-format-width";

// sql-formatter emits standalone clause headers. Only operate on these exact
// headers; a FROM inside an expression or an identifier isn't a new section.
export function clauseLayout(text: string, o: Options) {
  const common = o.clauseBody;
  const placement = (
    setting: Options["selectBody"],
    fallback: Options["clauseBody"] = common,
    joinList = false,
  ) => ({
    fit: (setting === "default" ? fallback : setting) === "fit",
    joinList,
  });
  switch (text.toUpperCase()) {
    case "SELECT DISTINCT":
    case "SELECT ALL":
      if (o.breakAfterDistinct) return placement("newLine");
      return placement(o.selectBody);
    case "SELECT":
      return placement(o.selectBody);
    case "FROM":
      return placement(o.fromBody, common, o.fromWrap === "default");
    case "PREWHERE":
      return placement(o.whereBody, "newLine");
    case "WHERE":
      return placement(o.whereBody);
    case "HAVING":
      return placement(o.havingBody, "newLine");
    case "GROUP BY ALL":
    case "GROUP BY DISTINCT":
    case "GROUP BY":
      return placement(o.groupBody, common, o.groupWrap === "default");
    case "ORDER BY":
      return placement(o.orderBody, "newLine");
    case "LIMIT":
    case "OFFSET":
      return placement(o.limitBody, "newLine");
    case "WITH":
    case "WITH RECURSIVE":
      return placement(o.withBody, "newLine");
    default:
      return undefined;
  }
}

const word = (token?: Token) =>
  token?.kind === "word" ? token.text.toUpperCase() : "";
const prefix = (sql: string, offset: number) =>
  sql.slice(sql.lastIndexOf("\n", offset - 1) + 1, offset);

// Keep SELECT scopes, modifiers and implicit alias checks identical for
// alignment and AS insertion. Only insertion changes the SQL token stream.
export function* selectAliases(sql: string, engine: Engine) {
  const { tokens } = tokenizeFormatSql(sql, engine);
  for (const scope of sqlQueryScopes(tokens, sql.length)) {
    const aliases: { alias: Token; as?: Token; canAddAs?: boolean }[] = [];
    const end = sqlScopeClauses(tokens, scope)[1]?.start ?? scope.end;
    let start = tokens[scope.index].end;
    const modifier = word(tokens[scope.index + 1]);
    if (modifier === "ALL" || modifier === "DISTINCT")
      start = tokens[scope.index + 1].end;
    for (const item of sqlScopeListItems(
      tokens,
      start,
      end,
      scope.depth,
      true,
    )) {
      const suffix = sqlProjectionAlias(item, scope.depth);
      if (!suffix) continue;
      if (suffix.as) {
        if (item.length >= 3) aliases.push(suffix);
        continue;
      }
      const { alias } = suffix;
      const previous = item.at(-2)!;
      // Avoid interval units, multiword types and named windows.
      if (
        item.some((t) => t.depth === scope.depth && word(t) === "INTERVAL") ||
        (word(previous) === "DOUBLE" && word(alias) === "PRECISION") ||
        (/^(?:BIT|CHAR|CHARACTER)$/.test(word(previous)) &&
          word(alias) === "VARYING") ||
        (word(previous) === "TIME" && word(alias) === "ZONE") ||
        /^(?:INTERVAL|CURRENT|COLLATE|AT|DISTINCT|ALL|NULLS|OVER|FILTER|WITHIN|IGNORE|RESPECT|EXCLUDE|REPLACE|COLUMNS|WINDOW|DIV|MOD|XOR|TO)$/.test(
          word(previous),
        ) ||
        /^(?:ASC|DESC|NULLS|OVER|FILTER|COLLATE|EXCLUDE|REPLACE|ONLY|RANGE|ROWS|PRECEDING|FOLLOWING)$/.test(
          word(alias),
        )
      )
        continue;
      // Pad complex expressions too, but keep AS insertion conservative.
      const canAddAs =
        (previous.text === ")" ||
          previous.kind === "number" ||
          (previous.kind === "word" &&
            (item.length === 2 || item.at(-3)?.text === "."))) &&
        !/^(?:DATE|TIME|TIMESTAMP|ZONE)$/.test(word(previous)) &&
        !/^(?:SECOND|MINUTE|HOUR|DAY|MONTH|YEAR|WEEK|QUARTER)$/.test(word(alias)) &&
        /^[ \t]+$/.test(sql.slice(previous.end, alias.start));
      aliases.push({ alias, canAddAs });
    }
    yield { select: tokens[scope.index], aliases };
  }
}

function addAliases(sql: string, engine: Engine, o: Options) {
  const edits: SqlEdit[] = [];
  for (const { select, aliases } of selectAliases(sql, engine)) {
    const lower =
      o.keywordCase === "lower" ||
      (o.keywordCase === "preserve" && select.text === "select");
    for (const { alias, canAddAs } of aliases) {
      if (!canAddAs) continue;
      edits.push({
        start: alias.start,
        end: alias.start,
        text: lower ? "as " : "AS ",
      });
    }
  }
  return applySqlEdits(sql, edits);
}

export function prepareSqlQueries(sql: string, engine: Engine, o: Options) {
  if (o.useAs) sql = addAliases(sql, engine, o);
  // Compact complete binary operators before measuring CASE conditions.
  // Adjacent unary operators must stay separate (a - -b is not a--b).
  if (!o.spaceAroundOperators) {
    const { tokens } = tokenizeFormatSql(sql, engine);
    const edits: SqlEdit[] = [];
    for (const [i, t] of tokens.entries()) {
      if (t.kind !== "symbol" || !/^[+*/%=<>!|-]$/.test(t.text)) continue;
      const pair = sql.slice(t.start, t.end + 1);
      const compound = /^(?:>=|<=|<>|!=|==|\|\||\*\*|\/\/)$/.test(pair);
      if (!compound && (t.text === "!" || t.text === "|")) continue;
      const a = tokens[i - 1],
        b = tokens[i + (compound ? 2 : 1)];
      if (
        !a ||
        !b ||
        (a.kind === "symbol" && a.text !== ")" && a.text !== "]") ||
        (b.kind === "symbol" && b.text !== "(")
      )
        continue;
      if (
        /^(?:SELECT|DISTINCT|ALL|AS|BY|WHERE|AND|OR|THEN|ELSE|WHEN|LIMIT|RETURNING|FROM|EXCEPT|REPLACE|EXCLUDE)$/.test(
          word(a),
        )
      )
        continue;
      const op = compound ? pair : t.text;
      if (
        !/^[ \t]+$/.test(sql.slice(a.end, t.start)) ||
        !/^[ \t]+$/.test(sql.slice(t.start + op.length, b.start))
      )
        continue;
      edits.push({ start: a.end, end: b.start, text: op });
    }
    sql = applySqlEdits(sql, edits);
  }
  return o.alignCteAs ? alignGroup(sql, engine, o, "WITH") : sql;
}

function alignGroup(
  sql: string,
  engine: Engine,
  o: Options,
  keyword: "WITH" | "ORDER",
) {
  const { tokens } = tokenizeFormatSql(sql, engine);
  const edits: SqlEdit[] = [];
  const groups = new Map<number, number[]>();
  const active = new Map<number, number>();
  for (const [i, t] of tokens.entries()) {
    const k = word(t);
    if (t.text === ";" || t.text === ")") {
      for (const depth of active.keys())
        if (depth > t.depth || t.text === ";") active.delete(depth);
    }
    if (k === keyword && (keyword === "WITH" || word(tokens[i + 1]) === "BY")) {
      active.set(t.depth, i);
      groups.set(i, []);
    }
    if (/^(?:SELECT|LIMIT|OFFSET|UNION|FETCH)$/.test(k)) active.delete(t.depth);
    const group = active.get(t.depth);
    if (group === undefined) continue;
    if (
      keyword === "WITH"
        ? k === "AS" && tokens[i + 1]?.text === "("
        : k === "ASC" || k === "DESC"
    )
      groups.get(group)!.push(t.start);
  }
  for (const starts of groups.values()) {
    if (
      starts.length < 2 ||
      starts.some((at, i) => i > 0 && sql.lastIndexOf("\n", at) < starts[i - 1])
    )
      continue;
    const lines = starts.map((pos) => prefix(sql, pos).trimEnd());
    const target = lines.reduce(
      (n, line) => Math.max(n, displayWidth(line, o.tabSize) + 1),
      0,
    );
    if (
      lines.some(
        (line, i) =>
          !line ||
          (o.maxLineLength &&
            target +
              sql
                .slice(starts[i], starts[i] + o.maxLineLength)
                .split("\n", 1)[0].length >
              o.maxLineLength),
      )
    )
      continue;
    lines.forEach((line, i) =>
      edits.push({
        start: starts[i] - prefix(sql, starts[i]).length + line.length,
        end: starts[i],
        text: " ".repeat(target - displayWidth(line, o.tabSize)),
      }),
    );
  }
  return applySqlEdits(sql, edits);
}

type ListStyle = { wrap: Options["selectWrap"]; max: number; logical: boolean };
function listStyle(
  name: string | undefined,
  o: Options,
): ListStyle | undefined {
  switch (name) {
    case "select":
      return { wrap: o.selectWrap, max: o.selectMaxInline, logical: false };
    case "where":
    case "having":
      return { wrap: o.whereWrap, max: 0, logical: true };
    case "from":
      return { wrap: o.fromWrap, max: 0, logical: false };
    case "groupBy":
      return { wrap: o.groupWrap, max: 0, logical: false };
    case "orderBy":
      return { wrap: o.orderWrap, max: 0, logical: false };
  }
}

// Regroup only whole elements on adjacent lines. Measure the actual first
// column after CTE and keyword alignment. A multi-line expression is a barrier.
export function wrapQueryLists(sql: string, engine: Engine, o: Options) {
  const result = groupQueryLists(sql, engine, o);
  return o.alignOrder ? alignGroup(result, engine, o, "ORDER") : result;
}

function groupQueryLists(sql: string, engine: Engine, o: Options) {
  if (
    !o.selectMaxInline &&
    [o.selectWrap, o.fromWrap, o.whereWrap, o.groupWrap, o.orderWrap].every(
      (mode) => mode === "default" || mode === "chop",
    )
  )
    return sql;
  const { tokens, clean } = tokenizeFormatSql(sql, engine);
  const edits: SqlEdit[] = [];
  const limit = o.maxLineLength || AUTO_SQL_RULER_COLUMN;
  for (const scope of sqlQueryScopes(tokens, sql.length)) {
    const clauses = sqlScopeClauses(tokens, scope);
    let at = scope.index;
    for (const [index, clause] of clauses.entries()) {
      const style = listStyle(clause.name, o);
      if (
        !style ||
        (!style.max && (style.wrap === "default" || style.wrap === "chop"))
      )
        continue;
      const end = clauses[index + 1]?.start ?? scope.end;
      while (at < tokens.length && tokens[at].start < clause.body) at++;
      const head = tokens[at];
      if (!head || head.start >= end) continue;
      const gaps: SqlEdit[] = [];
      let safe = true;
      for (; at + 1 < tokens.length && tokens[at + 1].start < end; at++) {
        const a = tokens[at],
          b = tokens[at + 1];
        const gap = sql.slice(a.end, b.start);
        if (!gap.includes("\n")) continue;
        const sep = style.logical
          ? /^(?:AND|OR)$/.test(
              word(o.logicalOperatorNewline === "before" ? b : a),
            )
          : a.text === ",";
        if (
          !sep ||
          a.depth !== scope.depth ||
          b.depth !== scope.depth ||
          !/^\n[ \t]*$/.test(gap)
        ) {
          safe = false;
          break;
        }
        gaps.push({ start: a.end, end: b.start, text: " " });
      }
      if (
        !safe ||
        !gaps.length ||
        (style.max && gaps.length + 1 > style.max && style.wrap !== "wrap")
      )
        continue;
      const lastEnd = sql.indexOf("\n", gaps.at(-1)!.end);
      const stop = lastEnd === -1 ? sql.length : lastEnd;
      const section = sql.slice(head.start, stop);
      if (section !== clean.slice(head.start, stop)) continue;
      const take: SqlEdit[] = [];
      let used = displayWidth(
        prefix(sql, head.start) + sql.slice(head.start, gaps[0].start),
        o.tabSize,
      );
      for (const [j, gap] of gaps.entries()) {
        const segment = sql.slice(gap.end, gaps[j + 1]?.start ?? stop);
        const length = displayWidth(gap.text + segment, o.tabSize);
        if (used + length <= limit) {
          take.push(gap);
          used += length;
        } else if (style.wrap === "wrap")
          used = displayWidth(prefix(sql, gap.end) + segment, o.tabSize);
        else {
          take.length = 0;
          break;
        }
      }
      edits.push(...take);
    }
  }
  return applySqlEdits(sql, edits);
}
