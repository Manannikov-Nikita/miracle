import type { Engine } from "../shared/types";
import type { SqlContextToken as Token } from "./sql-completion-context";
import { tokenizeFormatSql } from "./sql-format-tokens";
import {
  AUTO_SQL_RULER_COLUMN,
  type SqlFormatPreferences,
} from "./sql-format-preferences";
import { displayWidth, indentation } from "./sql-format-width";

const word = (token?: Token) =>
  token?.kind === "word" ? token.text.toUpperCase() : "";
const modifiers = new Set([
  "GLOBAL",
  "NATURAL",
  "INNER",
  "LEFT",
  "RIGHT",
  "FULL",
  "OUTER",
  "CROSS",
  "SEMI",
  "ANTI",
  "ANY",
  "ALL",
  "ASOF",
  "POSITIONAL",
]);
const boundaries = new Set([
  "SELECT",
  "UNION",
  "INTERSECT",
  "EXCEPT",
  "WHERE",
  "PREWHERE",
  "GROUP",
  "ORDER",
  "HAVING",
  "LIMIT",
  "WINDOW",
  "QUALIFY",
  "SETTINGS",
  "RETURNING",
]);

type Join = {
  start: number;
  table: number;
  condition?: number;
  continued: number[];
};
type Group = { from: number; joins: Join[] };

function relationAlias(tokens: Token[], table: number) {
  const isName = (i: number) => ["word", "quoted"].includes(tokens[i]?.kind);
  if (!isName(table)) return;
  let i = table + 1;
  while (tokens[i]?.text === "." && isName(i + 1)) i += 2;
  const keyword = word(tokens[i]);
  if (keyword === "AS" && isName(i + 1)) return i;
  if (
    isName(i) &&
    !modifiers.has(keyword) &&
    !boundaries.has(keyword) &&
    !["JOIN", "ON", "USING", "FINAL", "SAMPLE", "TABLESAMPLE"].includes(keyword)
  )
    return i;
}

// Keep nested FROM lists independent, even when their JOINs are interleaved.
function sections(tokens: Token[], operatorPosition: "before" | "after") {
  const active = new Map<number, Group>();
  const groups: Group[] = [];
  const openings = new Map<number, number>();
  const subqueries = new Map<number, number>();
  for (const [i, token] of tokens.entries()) {
    const { depth } = token;
    const previous = word(tokens[i - 1]);
    const keyword = word(token);
    if (token.text === "(") {
      if (
        ["SELECT", "WITH"].includes(word(tokens[i + 1])) &&
        previous !== "AS" &&
        previous !== "MATERIALIZED"
      )
        openings.set(depth, i);
    } else if (token.text === ")") {
      active.delete(depth + 1);
      const start = openings.get(depth);
      if (start !== undefined) subqueries.set(start, i);
      openings.delete(depth);
    } else if (token.text === ";") active.clear();
    else if (!keyword || tokens[i - 1]?.text === ".") continue;
    else if (boundaries.has(keyword)) active.delete(depth);
    else if (keyword === "FROM" && previous !== "DISTINCT") {
      const group: Group = { from: i, joins: [] };
      active.set(depth, group);
      groups.push(group);
    } else {
      const group = active.get(depth);
      if (!group) continue;
      const join = group.joins.at(-1);
      if (keyword === "JOIN" && previous !== "ARRAY" && tokens[i + 1]) {
        let start = i;
        while (
          start > group.from + 2 &&
          tokens[start - 2].text !== "." &&
          modifiers.has(word(tokens[start - 1]))
        )
          start--;
        group.joins.push({ start, table: i + 1, continued: [] });
      } else if (join && (keyword === "ON" || keyword === "USING")) {
        join.condition ??= i;
      } else if (join?.condition && (keyword === "AND" || keyword === "OR")) {
        join.continued.push(operatorPosition === "before" ? i : i + 1);
      }
    }
  }
  return { groups, subqueries };
}

export function formatSqlJoins(
  sql: string,
  engine: Engine,
  options: SqlFormatPreferences,
): string {
  const { firstJoin, nextJoin, joinIndent, joinCondition, tabSize } = options;
  const handleJoins =
    firstJoin !== "default" ||
    nextJoin !== "default" ||
    joinIndent !== "default" ||
    joinCondition !== "default" ||
    options.alignJoinTables ||
    options.alignJoinAliases;
  const handleSubqueries =
    options.subqueryOpening !== "default" ||
    options.subqueryBody !== "default" ||
    options.subqueryClosing !== "default";
  if (!handleJoins && !handleSubqueries) return sql;

  const { tokens } = tokenizeFormatSql(sql, engine);
  const { groups, subqueries } = sections(
    tokens,
    options.logicalOperatorNewline,
  );
  if (!groups.some((g) => g.joins.length) && !subqueries.size) return sql;
  const unit = options.indent === "tab" ? "\t" : " ".repeat(options.indent);
  const width = (text: string) => displayWidth(text, tabSize);
  const step = width(unit);
  const limit = options.maxLineLength || AUTO_SQL_RULER_COLUMN;
  const newline = (column: number) =>
    "\n" + indentation(Math.max(0, column), unit, tabSize);

  // Parameters are opaque tokens. Only rewrite plain gaps, never comments.
  const gaps = tokens.map((t, i) =>
    sql.slice(tokens[i - 1]?.end ?? 0, t.start),
  );
  gaps.push(sql.slice(tokens.at(-1)?.end));
  function set(i: number, value: string) {
    if (/^[ \t]*(?:\r?\n[ \t]*)?$/.test(gaps[i])) gaps[i] = value;
  }
  function prefix(i: number) {
    const parts = [gaps[i]];
    while (i > 0 && !parts[parts.length - 1].includes("\n")) {
      i--;
      parts.push(gaps[i] + tokens[i].text);
    }
    const line = parts.reverse().join("");
    return line.slice(line.lastIndexOf("\n") + 1);
  }
  const column = (i: number) => width(prefix(i));
  const indent = (i: number) => width(prefix(i).match(/^[ \t]*/)?.[0] ?? "");
  function fits(i: number) {
    let line = prefix(i);
    for (; i < tokens.length; i++) {
      const text = tokens[i].text + gaps[i + 1];
      const end = text.indexOf("\n");
      line += end < 0 ? text : text.slice(0, end);
      if (line.length > limit) return false;
      if (end >= 0) break;
    }
    return width(line) <= limit;
  }
  function fit(i: number, separator: string, fallback: string) {
    set(i, separator);
    if (!fits(i)) set(i, fallback);
  }

  function align(candidates: number[]) {
    const indices = candidates.filter((i) => /^[ \t]+$/.test(gaps[i]));
    if (indices.length < 2) return;
    // Pad before AS but line up the names even if only some have an AS.
    const columns = indices.map((i) =>
      column(word(tokens[i]) === "AS" ? i + 1 : i),
    );
    const target = columns.reduce((max, value) => Math.max(max, value), 0);
    indices.forEach((i, index) => {
      const gap = gaps[i];
      set(i, gap + " ".repeat(target - columns[index]));
      if (!fits(i)) gaps[i] = gap;
    });
  }

  function layoutJoins({ from, joins }: Group) {
    if (!joins.length) return;
    const base = column(from);
    const tableColumn = column(from + 1);
    for (const [index, { start, condition }] of joins.entries()) {
      const placement = index ? nextJoin : firstJoin;
      const left = {
        table: tableColumn,
        from: base,
        indented: base + step,
        default: indent(start),
      }[joinIndent];
      // Move the condition out of the way before measuring a compact JOIN.
      if (condition && joinCondition !== "default" && joinCondition !== "fit")
        set(condition, newline(left + step));
      if (placement === "fit") fit(start, " ", newline(left));
      else if (placement === "newLine" || joinIndent !== "default")
        set(start, newline(left));
    }
    const rows = joins.filter((join) => gaps[join.start].includes("\n"));
    if (options.alignJoinTables) align(rows.map((j) => j.table));
    if (options.alignJoinAliases) {
      const aliases = rows.map((j) => relationAlias(tokens, j.table));
      align(aliases.filter((i): i is number => i !== undefined));
    }
    for (const { start, table, condition, continued } of joins) {
      if (!condition || joinCondition === "default") continue;
      const left = indent(start) + step;
      if (joinCondition === "fit") fit(condition, " ", newline(left));
      else if (joinCondition === "newLine") set(condition, newline(left));
      else {
        const extra = joinCondition === "tableIndented" ? step : 0;
        set(condition, newline(column(table) + extra));
        if (options.maxLineLength && !fits(condition))
          set(condition, newline(left));
      }
      if (gaps[condition].includes("\n")) {
        const aligned = newline(column(condition));
        for (const i of continued) if (gaps[i].includes("\n")) set(i, aligned);
      }
    }
  }

  function layoutSubquery(open: number, close: number) {
    const body = open + 1;
    const space = options.spaceInsideParens ? " " : "";
    const original = column(body);
    const base = indent(open);
    if (options.subqueryOpening !== "default")
      set(
        open,
        newline(base + (options.subqueryOpening === "indented" ? step : 0)),
      );
    const left = indent(open);
    switch (options.subqueryBody) {
      case "fit":
        fit(body, space, newline(left + step));
        break;
      case "unindented":
        set(body, newline(left));
        break;
      case "aligned":
        set(body, newline(column(open) + 1));
        break;
      case "indented":
        set(body, newline(left + step));
        break;
    }
    const shift = column(body) - original;
    if (shift) {
      for (let i = body + 1; i < close; i++) {
        if (gaps[i].includes("\n")) set(i, newline(column(i) + shift));
      }
    }
    switch (options.subqueryClosing) {
      case "fit":
        fit(close, space, newline(left));
        break;
      case "unindented":
        set(close, newline(left));
        break;
      case "opening":
        set(close, newline(column(open)));
        break;
      case "body":
        set(close, newline(column(body)));
        break;
    }
  }
  if (handleJoins) groups.forEach(layoutJoins);
  // The enclosing subquery establishes the coordinates for its children.
  if (handleSubqueries) {
    for (const [open, close] of [...subqueries].sort(([a], [b]) => a - b))
      layoutSubquery(open, close);
  }
  return (
    tokens.map((token, i) => gaps[i] + token.text).join("") +
    gaps[tokens.length]
  );
}
