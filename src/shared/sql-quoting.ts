import type { Engine } from "./types.js";

// Keep statement selection, date substitution and server validation in sync.
export function afterLineComment(sql: string, start: number) {
  // SQL files can use CR alone. A following statement must not disappear
  // into a comment simply because this file didn't use LF.
  for (let i = start; i < sql.length; i++) {
    if (sql[i] === "\n" || sql[i] === "\r") return i + 1;
  }
  return sql.length;
}

export function afterBlockComment(sql: string, start: number) {
  let depth = 1;
  for (let i = start + 2; i < sql.length; i++) {
    if (sql.startsWith("/*", i)) {
      depth++;
      i++;
    } else if (sql.startsWith("*/", i)) {
      if (--depth === 0) return i + 2;
      i++;
    }
  }
  return -1;
}

export function usesBackslashEscapes(sql: string, start: number, engine: Engine) {
  return engine === "clickhouse" || (
    (engine === "duckdb" || engine === "jdbc") &&
    sql[start] === "'" &&
    /[Ee]/.test(sql[start - 1] ?? "") &&
    !/[\w$]/.test(sql[start - 2] ?? "")
  );
}

export function dollarQuoteTag(sql: string, start: number, engine: Engine) {
  if (engine === "trino" || sql[start] !== "$") return;
  return sql.slice(start).match(/^\$(?:[A-Za-z_]\w*)?\$/)?.[0];
}
