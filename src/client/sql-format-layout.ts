import type { Engine } from "../shared/types";
import type { SqlContextToken as Token } from "./sql-completion-context";
import {
  applySqlEdits,
  tokenizeFormatSql,
  type SqlEdit,
} from "./sql-format-tokens";
import type { SqlFormatPreferences } from "./sql-format-preferences";
import { displayWidth as measure, indentation } from "./sql-format-width";
import { clauseLayout } from "./sql-format-queries";

const word = (token?: Token) =>
  token?.kind === "word" ? token.text.toUpperCase() : "";
const queryStarts = new Set(["SELECT", "WITH", "VALUES", "TABLE", "FROM"]);

// A WITH list lives at its own nesting level. A window definition (also AS
// followed by a parenthesis) and a scalar subquery must retain their layout.
function ctePairs(tokens: Token[]) {
  const withAt = new Map<number, number>();
  const pending = new Map<number, number>();
  const pairs = new Map<number, { close: number; withIndex: number }>();
  for (const [i, token] of tokens.entries()) {
    const depth = token.depth;
    const keyword = word(token);
    if (token.text === ";") {
      withAt.clear();
      pending.clear();
    }
    if (token.text === ")") {
      withAt.delete(depth + 1);
      const open = pending.get(depth);
      const withIndex = withAt.get(depth);
      if (open !== undefined && withIndex !== undefined)
        pairs.set(open, { close: i, withIndex });
      pending.delete(depth);
    }
    if (keyword === "WITH") withAt.set(depth, i);
    else if (queryStarts.has(keyword)) withAt.delete(depth);
    if (
      token.text !== "(" ||
      !withAt.has(depth) ||
      !queryStarts.has(word(tokens[i + 1]))
    )
      continue;
    let before = i - 1;
    if (word(tokens[before]) === "MATERIALIZED") {
      before--;
      if (word(tokens[before]) === "NOT") before--;
    }
    if (word(tokens[before]) === "AS") pending.set(depth, i);
  }
  return pairs;
}

// Measure after wrapping and alias alignment. A trailing comma and any
// comment after the closing parenthesis count towards the same line limit.
export function layoutCteClosings(
  sql: string,
  engine: Engine,
  options: SqlFormatPreferences,
) {
  const { cteClosing, maxLineLength, tabSize } = options;
  if (cteClosing === "default" || !/\bwith\b/i.test(sql)) return sql;
  const { tokens } = tokenizeFormatSql(sql, engine);
  const edits: SqlEdit[] = [];
  const lineStart = (pos: number) => sql.lastIndexOf("\n", pos - 1) + 1;
  const unit = options.indent === "tab" ? "\t" : " ".repeat(options.indent);
  for (const [open, { close, withIndex }] of ctePairs(tokens)) {
    const start = tokens[close - 1].end;
    const end = tokens[close].start;
    if (cteClosing === "fit") {
      // Do not swallow a line comment or an intentional blank line.
      if (!/^[ \t]*\r?\n[ \t]*$/.test(sql.slice(start, end))) continue;
      if (maxLineLength) {
        const next = sql.indexOf("\n", end);
        const line =
          sql.slice(lineStart(start), start) +
          sql.slice(end, next < 0 ? sql.length : next);
        if (measure(line, tabSize) > maxLineLength) continue;
      }
      edits.push({ start, end, text: "" });
    } else {
      const anchor =
        cteClosing === "opening"
          ? open
          : cteClosing === "body"
            ? open + 1
            : withIndex;
      const pos = tokens[anchor].start;
      const column = measure(sql.slice(lineStart(pos), pos), tabSize);
      const padding = indentation(column, unit, tabSize);
      const from = lineStart(end);
      if (from >= start && /^[ \t]*$/.test(sql.slice(from, end)))
        edits.push({ start: from, end, text: padding });
      else if (/^[ \t]*$/.test(sql.slice(start, end)))
        edits.push({ start, end, text: "\n" + padding });
    }
  }
  return applySqlEdits(sql, edits);
}

type Break = { start: number; end: number; preferred: boolean };
type Clause = {
  keyword: string;
  indent: string;
  depth: number;
  joinList: boolean;
};
const operator = /^[+\-*/%=<>|&]$/;
function lastLine(text: string) {
  return text.slice(text.lastIndexOf("\n") + 1);
}

// Only replace existing whitespace between tokens. Long individual tokens
// (including quoted strings and comments) may exceed the requested margin.
function wrapLine(
  line: string,
  gaps: Break[],
  options: SqlFormatPreferences,
  unit: string,
) {
  const { maxLineLength: width, tabSize, continuationIndent } = options;
  const displayWidth = (text: string) => measure(text, tabSize);
  if (!width || !gaps.length || displayWidth(line) <= width) return line;
  const indent = line.match(/^[ \t]*/)?.[0] ?? "";
  if (displayWidth(indent) >= width) return line;
  const hangingWidth =
    displayWidth(indent) + (continuationIndent || displayWidth(unit));
  const hanging =
    hangingWidth <= width / 2
      ? indentation(hangingWidth, unit, tabSize)
      : indent;
  const parts: string[] = [];
  let start = 0,
    index = 0;
  let available = width - (displayWidth(indent) - indent.length);
  while (index < gaps.length && line.length - start > available) {
    let choice = index;
    // Prefer a comma or an operator over splitting a pair such as AS name.
    for (
      let i = index;
      i < gaps.length && gaps[i].start - start <= available;
      i++
    ) {
      if (!gaps[choice].preferred || gaps[i].preferred) choice = i;
    }
    const gap = gaps[choice];
    parts.push(line.slice(start, gap.start));
    start = gap.end;
    index = choice + 1;
    available = width - displayWidth(hanging);
  }
  parts.push(line.slice(start));
  return parts.join("\n" + hanging);
}

export function layoutSqlLines(
  sql: string,
  engine: Engine,
  options: SqlFormatPreferences,
) {
  const width = options.maxLineLength;
  const displayWidth = (text: string) => measure(text, options.tabSize);
  const adjustCte =
    (options.cteParentheses === "newLine" || options.cteBody === "fit") &&
    /\bwith\b/i.test(sql);
  const { tokens } = tokenizeFormatSql(sql, engine);
  const ctes = adjustCte ? ctePairs(tokens) : undefined;
  const unit = options.indent === "tab" ? "\t" : " ".repeat(options.indent);
  const output: string[] = [];
  // A joined CTE ends at its closing parenthesis. A hanging SELECT list
  // ends when the formatter returns to the indentation of the next clause.
  const anchors: { depth: number; minIndent: number; shift: number }[] = [];
  let clause: Clause | undefined;
  let joinCte = false;
  let offset = 0,
    index = 0;
  const lines = sql.split("\n");
  for (const [lineIndex, source] of lines.entries()) {
    const afterCteOpening = joinCte;
    joinCte = false;
    const end = offset + source.length;
    const first = tokens[index];
    const originalIndent = source.match(/^[ \t]*/)?.[0] ?? "";
    const body = source.slice(originalIndent.length);
    const startsWithToken = first?.start === offset + originalIndent.length;
    const afterClause: Clause | undefined = clause;
    const header = startsWithToken ? clauseLayout(body, options) : undefined;
    clause = header?.fit
      ? {
          keyword: word(first),
          joinList: header.joinList,
          indent: originalIndent + unit,
          depth: first.depth,
        }
      : undefined;
    let indent = originalIndent;
    // Only reindent leading SQL tokens, never the contents of multiline literals.
    if (startsWithToken) {
      while (anchors.length) {
        const anchor = anchors[anchors.length - 1];
        if (
          first.depth >= anchor.depth &&
          originalIndent.length >= anchor.minIndent
        )
          break;
        anchors.pop();
      }
      const shift = anchors.at(-1)?.shift;
      if (shift)
        indent = indentation(
          Math.max(0, displayWidth(originalIndent) + shift),
          unit,
          options.tabSize,
        );
    }
    if (header && options.keywordAlignment !== "left") {
      const extra =
        options.keywordAlignment === "indented"
          ? word(first) === "WITH"
            ? 0
            : displayWidth(unit)
          : Math.max(0, 6 - first.text.length);
      indent = indentation(displayWidth(indent) + extra, unit, options.tabSize);
    }
    const line = indent + body;
    const origin = offset + originalIndent.length - indent.length;
    const gaps: Break[] = [];
    let cteBreak: Break | undefined;
    while (index < tokens.length && tokens[index].start < end) {
      const current = tokens[index];
      const previous = tokens[index - 1];
      const cte = ctes?.has(index);
      index++;
      if (cte && options.cteBody === "fit") {
        // The lexer skips comments. Join only across a single plain line break.
        joinCte = /^[ \t]*\r?\n[ \t]*$/.test(
          sql.slice(current.end, tokens[index].start),
        );
      }
      if (!previous || previous.end <= offset || previous.end === current.start)
        continue;
      if (!/^[ \t]+$/.test(sql.slice(previous.end, current.start))) continue;
      const gap = {
        start: previous.end - origin,
        end: current.start - origin,
        preferred:
          previous.text === "," ||
          operator.test(current.text) ||
          word(current) === "AS",
      };
      if (cte && options.cteParentheses === "newLine") cteBreak = gap;
      else if (width && !cteBreak) gaps.push(gap);
    }
    offset = end + 1;
    if (
      afterClause &&
      startsWithToken &&
      first.depth === afterClause.depth &&
      originalIndent === afterClause.indent &&
      !cteBreak
    ) {
      // Measure the entire source line before wrapping. Only a plain line
      // break can be removed, never a comment or part of a quoted value.
      const previous = output[output.length - 1];
      if (
        !width ||
        displayWidth(lastLine(previous)) + 1 + displayWidth(body) <= width
      ) {
        output[output.length - 1] += " " + body;
        const align =
          afterClause.keyword === "SELECT"
            ? options.alignSelect
            : afterClause.keyword === "WITH" || options.alignClauseItems;
        if (align) {
          anchors.push({
            depth: first.depth,
            minIndent: originalIndent.length,
            shift:
              displayWidth(lastLine(previous)) +
              1 -
              displayWidth(originalIndent),
          });
        }
        // Continue a simple list only across top-level commas, never a JOIN
        // or a comma inside a function, literal or comment.
        const last = tokens[index - 1];
        if (
          afterClause.joinList &&
          last.text === "," &&
          last.depth === first.depth &&
          last.end === end
        )
          clause = afterClause;
        continue;
      }
    }
    let rendered = wrapLine(
      line.slice(0, cteBreak?.start),
      gaps,
      options,
      unit,
    );
    if (cteBreak) {
      rendered += "\n" + indent + line.slice(cteBreak.end);
    }
    if (afterCteOpening) {
      // Account for the first field as well as SELECT. With a long CTE name
      // the pair may fit together only on its own line.
      const previous = output[output.length - 1];
      const opening = lastLine(previous);
      const query = rendered.trimStart();
      const next = lines[lineIndex + 1];
      const firstField =
        width &&
        clause &&
        next?.startsWith(clause.indent) &&
        tokens[index]?.start === offset + clause.indent.length
          ? " " + next.slice(clause.indent.length)
          : "";
      if (
        !width ||
        displayWidth(opening + query.split("\n", 1)[0] + firstField) <= width
      ) {
        anchors.push({
          depth: first.depth,
          minIndent: 0,
          shift: displayWidth(opening) - displayWidth(originalIndent),
        });
        output[output.length - 1] += query;
        continue;
      }
    }
    output.push(rendered);
  }
  return output.join("\n");
}
