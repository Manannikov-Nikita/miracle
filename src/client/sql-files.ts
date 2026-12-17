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
import { layoutCteClosings, layoutSqlLines } from "./sql-format-layout";
import { formatSqlExpressions } from "./sql-format-expressions";
import { formatSqlJoins } from "./sql-format-joins";
import {
  prepareSqlQueries,
  selectAliases,
  wrapQueryLists,
} from "./sql-format-queries";
import { applySqlEdits, type SqlEdit } from "./sql-format-tokens";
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
        // GRANULARITY is a clause in an index definition, but a common
        // case-sensitive column name in SELECT, GROUP BY and expressions.
        const granularity =
          token.type === "RESERVED_CLAUSE" && token.text === "GRANULARITY";
        if (granularity) {
          let next = index + 1;
          while (processed[next]?.type.endsWith("_COMMENT")) next++;
          const value = processed[next]?.type;
          if (value === "NUMBER" || value === "CUSTOM_PARAMETER") continue;
        } else if (token.type !== "RESERVED_KEYWORD") continue;
        const previous = processed[index - 1];
        if (
          granularity ||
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
  const edits: SqlEdit[] = [];
  for (const { aliases } of selectAliases(formatted, engine)) {
    if (aliases.length < 2) continue;
    const columns = aliases.flatMap(({ alias, as }) => {
      // Pad before AS when present, but align the names in mixed lists.
      const end = (as ?? alias).start;
      const marker = formatted.slice(end, alias.start);
      if (marker.includes("\n")) return [];
      const lineStart = formatted.lastIndexOf("\n", end - 1) + 1;
      const prefix = formatted.slice(lineStart, end).trimEnd();
      // Leave aliases on their own lines at the formatter's indentation.
      return prefix
        ? [
            {
              start: lineStart + prefix.length,
              end,
              width: displayWidth(prefix, tabSize) + marker.length,
              nameStart: alias.start,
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
      columns.some(({ nameStart }) => {
        const newline = formatted.indexOf("\n", nameStart);
        const tail = formatted.slice(nameStart, newline < 0 ? undefined : newline);
        return displayWidth(" ".repeat(column) + tail, tabSize) > margin;
      })
    )
      continue;
    for (const { start, end, width } of columns)
      edits.push({ start, end, text: " ".repeat(column - width) });
  }
  return applySqlEdits(formatted, edits);
}
export function sqlFileName(name: string): string {
  const clean = name.trim().replace(/[\\/\u0000-\u001f]/g, "_") || "query";
  return /\.sql$/i.test(clean) ? clean : `${clean}.sql`;
}
