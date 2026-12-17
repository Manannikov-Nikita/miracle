import type { Engine } from "../shared/types";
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
import { wrapInLists } from "./sql-format-in";
import type { SqlContextToken as Token } from "./sql-completion-context";

function collapse(sql: string, engine: Engine, o: Options) {
  const { tokens } = tokenizeFormatSql(sql, engine);
  const ranges: { first: number; last: number }[] = [];
  let first = 0;
  const nested = new Map<number, number>();
  for (const [i, t] of tokens.entries()) {
    if (t.text === "(" && /^(?:SELECT|WITH)$/i.test(tokens[i + 1]?.text))
      nested.set(t.depth, i);
    if (t.text === ")" && nested.has(t.depth)) {
      ranges.push({ first: nested.get(t.depth)!, last: i });
      nested.delete(t.depth);
    }
    if (t.text === ";" || i === tokens.length - 1) {
      if (o.collapseShort === "all" && !o.newlineBeforeSemicolon && i > first)
        ranges.push({ first, last: i });
      first = i + 1;
    }
  }
  const edits: SqlEdit[] = [];
  const max = o.maxLineLength || AUTO_SQL_RULER_COLUMN;
  for (const r of ranges) {
    if (r.last - r.first > max * 2) continue;
    const start = tokens[r.first].start,
      end = tokens[r.last].end;
    const lineStart = sql.lastIndexOf("\n", start - 1) + 1,
      lineEnd = sql.indexOf("\n", end);
    let joined = tokens[r.first].text;
    let fits = true;
    for (let i = r.first + 1; i <= r.last; i++) {
      const a = tokens[i - 1],
        b = tokens[i];
      const gap = sql.slice(a.end, b.start);
      if (!/^\s*$/.test(gap) || b.text.includes("\n")) {
        fits = false;
        break;
      }
      const inside = a.text === "(" || b.text === ")";
      joined +=
        (gap.includes("\n")
          ? inside && !o.spaceInsideParens
            ? ""
            : " "
          : gap) + b.text;
    }
    if (
      !fits ||
      displayWidth(
        sql.slice(lineStart, start) +
          joined +
          sql.slice(end, lineEnd === -1 ? sql.length : lineEnd),
        o.tabSize,
      ) > max
    )
      continue;
    edits.push({ start, end, text: joined });
  }
  return applySqlEdits(sql, edits);
}

const isClause = (t: Token) =>
  t.kind === "word" &&
  /^(SELECT|FROM|WITH|GROUP|ORDER|LIMIT|WHERE|HAVING|UNION|SET|JOIN|INSERT|VALUES)$/i.test(
    t.text,
  );

// Infer placement independently for each list. Short or tied lists retain
// their own line breaks, including nested calls and unrelated statements.
function preferredCommas(sql: string, tokens: Token[]) {
  const positions: boolean[] = [];
  type Votes = { indices: number[]; before: number; after: number };
  const lists = new Map<number, Votes>();
  const groups: Votes[] = [];
  for (const [i, t] of tokens.entries()) {
    if (t.text === ";") lists.clear();
    if (t.text === ")" || t.text === "]") lists.delete(t.depth + 1);
    if (isClause(t)) lists.delete(t.depth);
    if (t.text !== ",") continue;
    let group = lists.get(t.depth);
    if (!group) {
      group = { indices: [], before: 0, after: 0 };
      lists.set(t.depth, group);
      groups.push(group);
    }
    const leading =
      i > 0 && /^\s*\n\s*$/.test(sql.slice(tokens[i - 1].end, t.start));
    if (leading) group.before++;
    else if (
      tokens[i + 1] &&
      /^\s*\n\s*$/.test(sql.slice(t.end, tokens[i + 1].start))
    )
      group.after++;
    group.indices.push(positions.length);
    positions.push(leading);
  }
  for (const { indices, before, after } of groups) {
    if (indices.length > 3 && before !== after)
      for (const index of indices) positions[index] = before > after;
  }
  return positions;
}

function lineLayout(sql: string, original: string, engine: Engine, o: Options) {
  const { tokens } = tokenizeFormatSql(sql, engine);
  const source =
    o.keepLineBreaks || o.commaPosition === "auto"
      ? tokenizeFormatSql(original, engine).tokens
      : [];
  const auto =
    o.commaPosition === "auto" ? preferredCommas(original, source) : undefined;
  let commaIndex = -1;
  const edits: SqlEdit[] = [];
  const byClause: Record<string, Options["selectComma"]> = {
    SELECT: o.selectComma,
    FROM: o.fromComma,
    WITH: o.withComma,
    GROUP: o.groupComma,
    ORDER: o.orderComma,
    INSERT: o.insertComma,
    VALUES: o.insertComma,
    SET: o.updateComma,
    CALL: o.argumentComma,
  };
  const clauses = new Map<number, string>();
  const preserve =
    o.keepLineBreaks &&
    tokens.length === source.length &&
    tokens.every(
      (t, i) => t.text.toUpperCase() === source[i].text.toUpperCase(),
    );
  let indent = "";
  for (const [i, t] of tokens.entries()) {
    const prev = tokens[i - 1],
      next = tokens[i + 1];
    if (t.text === ";") clauses.clear();
    if (t.text === ")") clauses.delete(t.depth + 1);
    if (isClause(t)) clauses.set(t.depth, t.text.toUpperCase());
    if (t.text === ",") commaIndex++;
    if (t.text === "(") {
      const parent = clauses.get(t.depth);
      if (parent === "INSERT" || parent === "VALUES")
        clauses.set(t.depth + 1, "INSERT_LIST");
      else if (prev?.kind === "word" || prev?.kind === "quoted")
        clauses.set(t.depth + 1, "CALL");
    }
    if (!prev) continue;
    const start = prev.end,
      end = t.start,
      gap = sql.slice(start, end);
    if (gap.includes("\n"))
      indent = gap.slice(gap.lastIndexOf("\n") + 1).match(/^[ \t]*/)?.[0] ?? "";
    if (!/^\s*$/.test(gap)) continue;
    let text = gap;
    if (preserve) {
      const originalGap = original.slice(source[i - 1].end, source[i].start);
      if (/^\s*\n\s*$/.test(originalGap)) {
        const breaks = Math.max(
          originalGap.split("\n").length - 1,
          gap.split("\n").length - 1,
        );
        text =
          "\n".repeat(breaks) +
          (gap.includes("\n")
            ? indent
            : originalGap.slice(originalGap.lastIndexOf("\n") + 1));
      }
    }
    if (o.keepEmptyLineIndent && text.includes("\n\n"))
      text = text.replace(/\n(?=\n)/g, "\n" + indent);
    if (t.text === "," && next && !gap.includes("\n")) {
      const clause = clauses.get(t.depth);
      const override =
        clause === "INSERT_LIST" ? o.insertComma : byClause[clause ?? ""];
      const position =
        !override || override === "default" ? o.commaPosition : override;
      const leading =
        position === "before" || (position === "auto" && auto?.[commaIndex]);
      const after = sql.slice(t.end, next.start);
      if ((leading || text.includes("\n")) && /^\n[ \t]*$/.test(after)) {
        // Consume both gaps in one edit, even if the user's original comma
        // already started a line. Otherwise the comma can occupy its own row.
        const separator = clause === "CALL" && !o.spaceAfterComma ? "," : ", ";
        const before = text.includes("\n")
          ? text
          : after.replace(separator.length === 1 ? / $/ : /  $/, "");
        edits.push({ start, end: next.start, text: before + separator });
        continue;
      }
    }
    if (text !== gap) edits.push({ start, end, text });
  }
  return applySqlEdits(sql, edits);
}

// Only align consecutive groups of genuine line comments. The same markers
// can also occur in strings, block comments, and disabled regions.
function comments(sql: string, engine: Engine, o: Options) {
  const starts: number[] = [];
  tokenizeFormatSql(sql, engine, (start) => starts.push(start));
  if (!starts.length) return sql;
  const lines = sql.split("\n");
  const width = (s: string) => displayWidth(s, o.tabSize);
  let group: { line: number; body: string; tail: string }[] = [];
  function flush() {
    if (group.length > 1) {
      const column = group.reduce((n, g) => Math.max(n, width(g.body) + 1), 0);
      if (
        !o.maxLineLength ||
        group.every((g) => column + width(g.tail) <= o.maxLineLength)
      ) {
        for (const g of group)
          lines[g.line] = g.body + " ".repeat(column - width(g.body)) + g.tail;
      }
    }
    group = [];
  }
  let index = 0,
    offset = 0;
  for (const [line, text] of lines.entries()) {
    const at = starts[index] - offset;
    offset += text.length + 1;
    if (index >= starts.length || at >= text.length) {
      flush();
      continue;
    }
    index++;
    const body = text.slice(0, at).trimEnd(),
      tail = text.slice(at);
    if (!body) {
      flush();
      if (o.commentAtFirstColumn) lines[line] = tail;
    } else if (o.alignComments) group.push({ line, body, tail });
  }
  flush();
  return lines.join("\n");
}

export function finishSqlLayout(
  sql: string,
  original: string,
  engine: Engine,
  o: Options,
) {
  if (o.collapseShort !== "never") sql = collapse(sql, engine, o);
  if (
    o.keepLineBreaks ||
    o.keepEmptyLineIndent ||
    o.commaPosition !== "after" ||
    [
      o.selectComma,
      o.groupComma,
      o.fromComma,
      o.orderComma,
      o.withComma,
      o.argumentComma,
      o.insertComma,
      o.updateComma,
    ].includes("before")
  )
    sql = lineLayout(sql, original, engine, o);
  if (/\bIN\s*\(/i.test(sql)) sql = wrapInLists(sql, original, engine, o);
  return o.alignComments || o.commentAtFirstColumn
    ? comments(sql, engine, o)
    : sql;
}
