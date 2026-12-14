import {
  clickhouse,
  duckdb,
  formatDialect,
  sql as jdbc,
  trino,
  type DialectOptions,
} from "sql-formatter";
import { DATE_ALIAS_PATTERN } from "../shared/date-batch";
import type { Engine } from "../shared/types";
import { sqlSelectAliasOffsets } from "./sql-completion-context";
import { layoutCteClosings, layoutSqlLines } from "./sql-format-layout";
import { formatSqlExpressions } from "./sql-format-expressions";
import { formatSqlJoins } from "./sql-format-joins";
import { prepareSqlQueries, wrapQueryLists } from "./sql-format-queries";
import { formatSqlStatements } from "./sql-format-statements";
import { finishSqlLayout } from "./sql-format-wrapping";
import { displayWidth } from "./sql-format-width";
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
const dialects = { clickhouse: clickhouseDialect, duckdb, jdbc, trino };

// sql-formatter caches a compiled lexer per dialect object. Keep at most two
// extra variants per engine and reuse its classification of names vs literals.
const quoteDialects = new Map<string, DialectOptions>();
function formattingDialect(
  engine: Engine,
  mode: SqlFormatPreferences["identifierQuotes"],
) {
  const dialect = dialects[engine];
  if (mode === "preserve") return dialect;
  const key = engine + mode;
  const cached = quoteDialects.get(key);
  if (cached) return cached;

  const lexer = dialect.tokenizerOptions;
  const reserved = new Set(
    [
      ...lexer.reservedKeywords,
      ...lexer.reservedClauses,
      ...lexer.reservedDataTypes,
      ...lexer.reservedSelect,
      ...lexer.reservedSetOperations,
      ...lexer.reservedJoins,
      ...lexer.reservedFunctionNames,
      ...(lexer.reservedKeywordPhrases ?? []),
      ...(lexer.reservedDataTypePhrases ?? []),
      "CASE END WHEN ELSE THEN AND OR NOT XOR TRUE FALSE NULL LIMIT BETWEEN",
    ].flatMap((name) => name.toUpperCase().split(/\s+/)),
  );
  const variant: DialectOptions = {
    ...dialect,
    tokenizerOptions: {
      ...lexer,
      postProcess(tokens) {
        const result = lexer.postProcess?.(tokens) ?? tokens;
        for (const [i, token] of result.entries()) {
          // A name before '(' may be a function. Never turn a parameter, a
          // literal, a type, or a quoted keyword into a plain identifier.
          if (result[i + 1]?.text === "(") continue;
          if (
            mode === "quote" &&
            token.type === "IDENTIFIER" &&
            /^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u.test(token.text)
          ) {
            token.text = '"' + token.text + '"';
          } else if (mode === "unquote" && token.type === "QUOTED_IDENTIFIER") {
            const name = token.text.slice(1, -1);
            if (
              /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) &&
              !reserved.has(name.toUpperCase())
            ) {
              token.text = name;
              token.type = "IDENTIFIER" as (typeof tokens)[number]["type"];
            }
          }
        }
        return result;
      },
    },
  };
  quoteDialects.set(key, variant);
  return variant;
}

/** Dialect-aware whitespace formatting; callers apply only successful edits. */
export function formatSql(
  sql: string,
  engine: Engine,
  preferences: Partial<SqlFormatPreferences> = {},
): string {
  const options = { ...defaultSqlFormat, ...preferences };
  if (options.disabled) return sql;
  const formatted = formatDialect(sql, {
    dialect: formattingDialect(engine, options.identifierQuotes),
    tabWidth: options.indent === "tab" ? options.tabSize : options.indent,
    useTabs: options.indent === "tab",
    keywordCase: options.keywordCase,
    identifierCase:
      engine === "clickhouse" ? "preserve" : options.identifierCase,
    dataTypeCase: engine === "clickhouse" ? "preserve" : options.dataTypeCase,
    newlineBeforeSemicolon: options.newlineBeforeSemicolon,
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
  const prepared = prepareSqlQueries(formatted, engine, options);
  const expressions = formatSqlExpressions(prepared, engine, options);
  const lines = layoutSqlLines(expressions, engine, options);
  const lists = wrapQueryLists(lines, engine, options);
  const joins = formatSqlJoins(lists, engine, options);
  const layout = formatSqlStatements(joins, engine, options);
  const aligned = options.alignAliases
    ? alignSelectAliases(layout, engine, options.maxLineLength, options.tabSize)
    : layout;
  const ctes = layoutCteClosings(aligned, engine, options);
  return finishSqlLayout(ctes, sql, engine, options);
}

function alignSelectAliases(
  formatted: string,
  engine: Engine,
  margin: number,
  tabSize: number,
) {
  const edits: { start: number; end: number; spaces: string }[] = [];
  for (const offsets of sqlSelectAliasOffsets(formatted, engine)) {
    const columns = offsets.flatMap((end) => {
      const lineStart = formatted.lastIndexOf("\n", end - 1) + 1;
      const prefix = formatted.slice(lineStart, end).trimEnd();
      // Leave standalone AS lines at the formatter's indentation.
      return prefix
        ? [
            {
              start: lineStart + prefix.length,
              end,
              width: displayWidth(prefix, tabSize),
            },
          ]
        : [];
    });
    if (
      columns.length < 2 ||
      columns.some(
        ({ start }, i) =>
          i > 0 && formatted.lastIndexOf("\n", start) < columns[i - 1].end,
      )
    )
      continue;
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
