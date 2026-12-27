import type { Engine } from "../shared/types.js";
import { afterBlockComment, afterLineComment, dollarQuoteTag, usesBackslashEscapes } from "../shared/sql-quoting.js";

/** Validate one statement per run. The database authorizes the operation. */
export function validateSql(sql: string, engine: Engine): void {
  statementDelimiter(sql, engine);
}

export function normalizeTrinoSql(sql: string): string {
  return withoutDelimiter(sql, "trino");
}

export function normalizeJdbcSql(sql: string): string {
  return withoutDelimiter(sql, "jdbc");
}

/** These protocols accept a statement without its final CLI delimiter. */
function withoutDelimiter(sql: string, engine: Engine) {
  const delimiter = statementDelimiter(sql, engine);
  return delimiter < 0 ? sql : sql.slice(0, delimiter) + sql.slice(delimiter + 1);
}

function statementDelimiter(sql: string, engine: Engine): number {
  if (typeof sql !== "string" || !sql.trim() || sql.length > 1000000)
    throw new Error("SQL пустой или слишком большой");
  let hasCode = false;
  let i = 0;
  let delimiter = -1;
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
      i = afterBlockComment(sql, i);
      if (i < 0) throw new Error("Незакрытый SQL комментарий");
      continue;
    }
    if (delimiter >= 0) throw new Error("Разрешён только один SQL запрос");
    if (c === ";") {
      delimiter = i;
      i++;
      continue;
    }
    hasCode = true;
    if (c === "'" || c === '"' || c === "`") {
      const quote = c;
      const backslashEscapes = usesBackslashEscapes(sql, i, engine);
      let closed = false;
      i++;
      while (i < sql.length) {
        if (backslashEscapes && sql[i] === "\\") {
          i += 2;
          continue;
        }
        if (sql[i] === quote) {
          if (sql[i + 1] === quote) {
            i += 2;
            continue;
          }
          i++;
          closed = true;
          break;
        }
        i++;
      }
      if (!closed) throw new Error("Незакрытая SQL строка");
      continue;
    }
    if (c === "$") {
      const tag = dollarQuoteTag(sql, i, engine);
      if (tag) {
        const end = sql.indexOf(tag, i + tag.length);
        if (end < 0) throw new Error("Незакрытая SQL строка");
        i = end + tag.length;
        continue;
      }
    }
    i++;
  }
  if (!hasCode) throw new Error("SQL не содержит инструкции");
  return delimiter;
}
