import type { Engine } from "../shared/types";
import { afterBlockComment, afterLineComment, dollarQuoteTag, usesBackslashEscapes } from "../shared/sql-quoting";

/** Locate a statement using the same UTF-16 offsets as Monaco's text model. */
export function sqlStatementAt(
  sql: string,
  offset: number,
  engine: Engine,
): string | null {
  const caret = Math.max(
    0,
    Math.min(sql.length, Number.isNaN(offset) ? 0 : Math.trunc(offset)),
  );
  let start = 0;
  let i = 0;
  let hasCode = false;
  let malformedComment = false;
  let previous: string | null = null;

  while (i < sql.length) {
    const c = sql[i]!;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (sql.startsWith("--", i) || (engine === "clickhouse" && c === "#")) {
      i = afterLineComment(sql, i);
      continue;
    }
    if (sql.startsWith("/*", i)) {
      const end = afterBlockComment(sql, i);
      malformedComment = end < 0;
      i = malformedComment ? sql.length : end;
      continue;
    }
    if (c === ";") {
      const statement = hasCode ? sql.slice(start, i + 1).trim() : null;
      // A caret just after ';' is the usual editor position at line end.
      // Directly adjacent SQL still owns its own first-character position.
      const atDelimiterEnd =
        caret === i + 1 && (caret === sql.length || /\s/.test(sql[caret]!));
      if (caret <= i || atDelimiterEnd) return statement;
      if (statement) previous = statement;
      start = i + 1;
      hasCode = false;
      i++;
      continue;
    }

    hasCode = true;
    if (c === "'" || c === '"' || c === "`") {
      const quote = c;
      const backslashEscapes = usesBackslashEscapes(sql, i, engine);
      i++;
      while (i < sql.length) {
        if (backslashEscapes && sql[i] === "\\") {
          i += 2;
        } else if (sql[i] === quote) {
          if (sql[i + 1] === quote) i += 2;
          else {
            i++;
            break;
          }
        } else i++;
      }
      continue;
    }
    if (c === "$") {
      const tag = dollarQuoteTag(sql, i, engine);
      if (tag) {
        const end = sql.indexOf(tag, i + tag.length);
        i = end < 0 ? sql.length : end + tag.length;
        continue;
      }
    }
    i++;
  }

  if (hasCode) return sql.slice(start).trim();
  // An unfinished comment is not a harmless trailing suffix: executing the
  // previous query from inside it would be an unexpected fallback.
  return malformedComment ? null : previous;
}
