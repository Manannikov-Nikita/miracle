import {
  clickhouse,
  duckdb,
  formatDialect,
  trino,
  type DialectOptions,
} from "sql-formatter";
import { DATE_ALIAS_PATTERN } from "../shared/date-batch";
import type { Engine } from "../shared/types";
import { sqlSelectAliasOffsets } from "./sql-completion-context";
import { layoutSqlLines } from "./sql-format-layout";
import {
  defaultSqlFormat,
  type SqlFormatPreferences,
} from "./sql-format-preferences";

// Keep a template intact as one SQL token, including aliases in other scripts.
const dateParameter = {
  regex: String.raw`\{\{${DATE_ALIAS_PATTERN.source.slice(1, -1)}\}\}`,
};
const clickhouseParameters =
  clickhouse.tokenizerOptions.paramTypes?.custom ?? [];

// ClickHouse's keyword dictionary also includes interval abbreviations (N, Q,
// etc.) and ordinary relation names such as EVENTS. In identifier positions
// their case matters. Keep the upstream token handling for literals and syntax.
const clickhouseDialect: DialectOptions = {
  ...clickhouse,
  tokenizerOptions: {
    ...clickhouse.tokenizerOptions,
    postProcess(tokens) {
      const processed =
        clickhouse.tokenizerOptions.postProcess?.(tokens) ?? tokens;
      for (const [index, token] of processed.entries()) {
        if (token.type !== "RESERVED_KEYWORD") continue;
        const previous = processed[index - 1];
        if (
          token.raw.length === 1 ||
          previous?.text === "FROM" ||
          previous?.type === "RESERVED_JOIN"
        ) {
          // sql-formatter exposes the dialect hook but not its TokenType enum.
          token.type = "IDENTIFIER" as (typeof tokens)[number]["type"];
          token.text = token.raw;
        }
      }
      return processed;
    },
  },
};
const dialects = { clickhouse: clickhouseDialect, duckdb, trino };

/** Dialect-aware whitespace formatting; callers apply only successful edits. */
export function formatSql(
  sql: string,
  engine: Engine,
  preferences: Partial<SqlFormatPreferences> = {},
): string {
  const options = { ...defaultSqlFormat, ...preferences };
  const formatted = formatDialect(sql, {
    dialect: dialects[engine],
    tabWidth: options.indent === "tab" ? 4 : options.indent,
    useTabs: options.indent === "tab",
    keywordCase: options.keywordCase,
    functionCase: engine === "clickhouse" ? "preserve" : options.functionCase,
    logicalOperatorNewline: options.logicalOperatorNewline,
    linesBetweenQueries: options.linesBetweenQueries,
    ...(options.maxLineLength
      ? { expressionWidth: options.maxLineLength }
      : {}),
    paramTypes: {
      custom:
        engine === "clickhouse"
          ? [dateParameter, ...clickhouseParameters]
          : [dateParameter],
    },
  });
  const aligned = options.alignAliases
    ? alignSelectAliases(formatted, engine, options.maxLineLength)
    : formatted;
  return layoutSqlLines(aligned, engine, options);
}

function alignSelectAliases(formatted: string, engine: Engine, margin: number) {
  const edits: { start: number; end: number; spaces: string }[] = [];
  for (const offsets of sqlSelectAliasOffsets(formatted, engine)) {
    const columns = offsets.flatMap((end) => {
      const lineStart = formatted.lastIndexOf("\n", end - 1) + 1;
      const prefix = formatted.slice(lineStart, end);
      const width = prefix.trimEnd().length;
      // Leave standalone AS lines at the formatter's indentation.
      return prefix.trim() ? [{ start: lineStart + width, end, width }] : [];
    });
    if (columns.length < 2) continue;
    const column = columns.reduce(
      (max, { width }) => Math.max(max, width + 1),
      0,
    );
    // Avoid adding alignment padding that would force an alias onto a new line.
    if (
      margin &&
      columns.some(({ end }) => {
        const newline = formatted.indexOf("\n", end);
        return (
          column + (newline < 0 ? formatted.length : newline) - end > margin
        );
      })
    )
      continue;
    for (const { start, end, width } of columns)
      edits.push({ start, end, spaces: " ".repeat(column - width) });
  }
  // Compose once from original offsets, also for large projection lists.
  const parts: string[] = [];
  let cursor = 0;
  for (const { start, end, spaces } of edits.sort(
    (a, b) => a.start - b.start,
  )) {
    parts.push(formatted.slice(cursor, start), spaces);
    cursor = end;
  }
  parts.push(formatted.slice(cursor));
  return parts.join("");
}
export function sqlFileName(name: string): string {
  const clean = name.trim().replace(/[\\/\u0000-\u001f]/g, "_") || "query";
  return /\.sql$/i.test(clean) ? clean : `${clean}.sql`;
}
