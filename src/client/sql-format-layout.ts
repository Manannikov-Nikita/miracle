import type { Engine } from "../shared/types";
import {
  tokenizeSqlContext,
  type SqlContextToken as Token,
} from "./sql-completion-context";
import type { SqlFormatPreferences } from "./sql-format-preferences";

const word = (token?: Token) =>
  token?.kind === "word" ? token.text.toUpperCase() : "";
const queryStarts = new Set(["SELECT", "WITH", "VALUES", "TABLE", "FROM"]);

// A WITH list lives at its own nesting level. A window definition (also AS
// followed by a parenthesis) and a scalar subquery must retain their layout.
function cteOpenings(tokens: Token[]) {
  const withAt = new Set<number>();
  const openings = new Set<number>();
  for (const [i, token] of tokens.entries()) {
    const depth = token.depth;
    const keyword = word(token);
    if (token.text === ";") withAt.clear();
    if (token.text === ")") withAt.delete(depth + 1);
    if (keyword === "WITH") withAt.add(depth);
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
    if (word(tokens[before]) === "AS") openings.add(i);
  }
  return openings;
}

type Break = { start: number; end: number; preferred: boolean };
const operator = /^[+\-*/%=<>|&]$/;
const displayWidth = (text: string) => text.replace(/\t/g, "    ").length;

// Keep complete tab stops before spaces when the SQL keyword starts between stops.
function indentation(columns: number, unit: string) {
  if (unit !== "\t") return " ".repeat(columns);
  return "\t".repeat(Math.floor(columns / 4)) + " ".repeat(columns % 4);
}

// Only replace existing whitespace between tokens. Long individual tokens
// (including quoted strings and comments) may exceed the requested margin.
function wrapLine(line: string, gaps: Break[], width: number, unit: string) {
  if (!width || !gaps.length || displayWidth(line) <= width) return line;
  const indent = line.match(/^[ \t]*/)?.[0] ?? "";
  if (displayWidth(indent) >= width) return line;
  const hangingWidth = displayWidth(indent) + displayWidth(unit);
  const hanging =
    hangingWidth <= width / 2 ? indentation(hangingWidth, unit) : indent;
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
  const adjustCte =
    (options.cteParentheses === "newLine" || options.cteBody === "fit") &&
    /\bwith\b/i.test(sql);
  if (!width && !adjustCte) return sql;
  const { tokens } = tokenizeSqlContext(sql, engine);
  const ctes = adjustCte ? cteOpenings(tokens) : undefined;
  const unit = options.indent === "tab" ? "\t" : " ".repeat(options.indent);
  const output: string[] = [];
  // Each joined CTE has its own absolute shift from the formatter's indentation.
  const anchors: { depth: number; shift: number }[] = [];
  let joinNext = false;
  let offset = 0,
    index = 0,
    braces = 0;
  for (const source of sql.split("\n")) {
    const afterCteOpening = joinNext;
    joinNext = false;
    const end = offset + source.length;
    const first = tokens[index];
    const originalIndent = source.match(/^[ \t]*/)?.[0] ?? "";
    let indent = originalIndent;
    // Only reindent leading SQL tokens, never the contents of multiline literals.
    if (first?.start === offset + originalIndent.length) {
      while (anchors.length && anchors[anchors.length - 1].depth > first.depth)
        anchors.pop();
      const shift = anchors.at(-1)?.shift;
      if (shift)
        indent = indentation(
          Math.max(0, displayWidth(originalIndent) + shift),
          unit,
        );
    }
    const line = indent + source.slice(originalIndent.length);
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
        joinNext = /^[ \t]*\r?\n[ \t]*$/.test(
          sql.slice(current.end, tokens[index].start),
        );
      }
      // ClickHouse typed parameters can contain whitespace, commas and parentheses.
      const insideParameter = braces > 0;
      if (current.text === "{") braces++;
      else if (current.text === "}") braces = Math.max(0, braces - 1);
      if (
        insideParameter ||
        !previous ||
        previous.end <= offset ||
        previous.end === current.start
      )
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
    let rendered = wrapLine(line.slice(0, cteBreak?.start), gaps, width, unit);
    if (cteBreak) {
      rendered += "\n" + indent + line.slice(cteBreak.end);
    }
    if (afterCteOpening) {
      // Measure the actual opening line after placement, including indentation.
      const previous = output[output.length - 1];
      const opening = previous.slice(previous.lastIndexOf("\n") + 1);
      const body = rendered.trimStart();
      if (!width || displayWidth(opening + body.split("\n", 1)[0]) <= width) {
        anchors.push({
          depth: first.depth,
          shift: displayWidth(opening) - displayWidth(originalIndent),
        });
        output[output.length - 1] += body;
        continue;
      }
    }
    output.push(rendered);
  }
  return output.join("\n");
}
