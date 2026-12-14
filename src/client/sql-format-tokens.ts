import type { Engine } from "../shared/types";
import {
  tokenizeSqlContext,
  type SqlContextToken as Token,
} from "./sql-completion-context";

/** Template names and ClickHouse parameters may contain commas, colons or
 * nested type expressions. Layout passes must never rewrite their contents. */
export function tokenizeFormatSql(
  sql: string,
  engine: Engine,
  onLineComment?: (offset: number) => void,
) {
  const parsed = tokenizeSqlContext(sql, engine, {
    onLineComment,
    skipDisabled: true,
  });
  if (!sql.includes("{")) return parsed;
  const tokens: Token[] = [];
  let start: Token | undefined;
  let depth = 0;
  for (const token of parsed.tokens) {
    if (token.text === "{" && depth++ === 0) start = token;
    if (!start) tokens.push(token);
    else if (token.text === "}" && --depth === 0) {
      tokens.push({
        ...start,
        kind: "string",
        end: token.end,
        text: sql.slice(start.start, token.end),
      });
      start = undefined;
    }
  }
  if (start)
    tokens.push({
      ...start,
      kind: "string",
      end: sql.length,
      text: sql.slice(start.start),
    });
  return { ...parsed, tokens, complete: parsed.complete && !start };
}

export type SqlEdit = { start: number; end: number; text: string };

export function applySqlEdits(sql: string, edits: SqlEdit[]) {
  if (!edits.length) return sql;
  const parts: string[] = [];
  let cursor = 0;
  for (const { start, end, text } of edits.sort((a, b) => a.start - b.start)) {
    if (start < cursor) continue;
    parts.push(sql.slice(cursor, start), text);
    cursor = end;
  }
  return parts.join("") + sql.slice(cursor);
}
