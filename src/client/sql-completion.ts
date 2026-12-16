import type {
  Engine,
  QuerySource,
  SchemaTable,
  SqlFunctionCatalog,
} from "../shared/types";
import type { MetadataSchema } from "../shared/metadata";
import { duckdbIdentifier } from "../shared/local-duckdb";
import { JDBC_DEFAULT_SCHEMA } from "../shared/jdbc";
import { jdbcIdentifier } from "./jdbc-sql";
import { sameTrinoCatalog, trinoIdentifier } from "../shared/trino-identifiers";
import {
  nameRelevance,
  prepareSearchQuery,
  relevanceScore,
  type PreparedSearchQuery,
} from "../shared/search-relevance";
import type { MetadataStore } from "./metadata-store";
import {
  clickhouseFunctionSuggestions,
  clickhouseKeywords,
  isClickhouseAggregateFunction,
} from "./clickhouse-completion";
import {
  sqlCompletionContext,
  sqlExpressionKey,
  sqlStructure,
  tokenizeSqlContext,
} from "./sql-completion-context";

import {
  standardFunctionSuggestions,
  standardNonScalarFunction,
} from "./sql-functions";

import {
  sqlRelationResolver,
  sqlRelations,
  sqlRelationScopes,
  type SqlRelation,
} from "./sql-relations";

type Context = Pick<QuerySource, "database" | "catalog" | "schema"> & {
  engine?: Engine;
  url?: string;
};
export interface SqlSuggestion {
  label: string;
  insertText: string;
  kind: "keyword" | "table" | "column" | "schema" | "function";
  documentation?: string;
  filterText?: string;
  sortText?: string;
  detail?: string;
}

interface RankedSuggestion {
  item: SqlSuggestion;
  rank: number;
}

function matchSuggestion(
  item: SqlSuggestion,
  choices: string[],
  query: PreparedSearchQuery | undefined,
  path?: string,
): RankedSuggestion | undefined {
  if (!query) return { item, rank: 0 };
  let score = 0;
  for (const name of choices) {
    const match = nameRelevance(name, query);
    if (match) score = Math.max(score, relevanceScore(match));
  }
  if (path) {
    const match = nameRelevance(path, query, true);
    if (match) score = Math.max(score, relevanceScore(match));
  }
  if (!score) return;
  const bestScore = relevanceScore({
    coverage: Math.max(1, query.terms.length),
    phrase: true,
    rank: 0,
  });
  const rank = bestScore - score;
  return {
    rank,
    item: {
      ...item,
      // Monaco rejects weak internal matches and scores before sortText. Give
      // every accepted match the same score so our context/rank can order it.
      // The provider must refresh this list when the typed word changes.
      filterText: query.query,
      sortText: `${String(rank).padStart(9, "0")}:${item.sortText || `2:${item.label}`}`,
    },
  };
}

const keywords = [
  "SELECT",
  "FROM",
  "WHERE",
  "JOIN",
  "LEFT JOIN",
  "INNER JOIN",
  "RIGHT JOIN",
  "FULL JOIN",
  "CROSS JOIN",
  "LEFT OUTER JOIN",
  "RIGHT OUTER JOIN",
  "FULL OUTER JOIN",
  "USING",
  "ON",
  "AS",
  "AND",
  "OR",
  "NOT",
  "NULL",
  "IS NULL",
  "IS NOT NULL",
  "IN",
  "EXISTS",
  "BETWEEN",
  "LIKE",
  "DISTINCT",
  "GROUP BY",
  "ORDER BY",
  "HAVING",
  "LIMIT",
  "OFFSET",
  "UNION",
  "UNION ALL",
  "NULLS FIRST",
  "NULLS LAST",
  "WITH",
  "CASE",
  "WHEN",
  "THEN",
  "ELSE",
  "END",
  "ASC",
  "DESC",
  "OVER",
  "PARTITION BY",
];
const expressionKeywords = [
  "CASE",
  "WHEN",
  "THEN",
  "ELSE",
  "END",
  "AND",
  "OR",
  "NOT",
  "NULL",
  "IS NULL",
  "IS NOT NULL",
  "IN",
  "BETWEEN",
  "LIKE",
];
const groupingKeywords = new Set([
  ...expressionKeywords,
  "HAVING",
  "ORDER BY",
  "LIMIT",
  "OFFSET",
  "WITH ROLLUP",
  "WITH CUBE",
  "WITH TOTALS",
]);
const sortingKeywords = new Set([
  ...expressionKeywords,
  "ASC",
  "DESC",
  "NULLS FIRST",
  "NULLS LAST",
  "LIMIT",
  "OFFSET",
  "FETCH",
  "WITH FILL",
]);
const identifier =
  '(?:[\\p{L}_$][\\p{L}\\p{N}\\p{M}_$]*|"(?:[^"]|"")+"|`(?:[^`]|``)+`)';
const qualifiedIdentifier = `${identifier}(?:\\s*\\.\\s*${identifier}){0,2}`;
const reserved = new Set(keywords.flatMap((word) => word.split(" ")));
for (const word of [
  "OUTER",
  "USING",
  "SET",
  "VALUES",
  "FETCH",
  "QUALIFY",
  "COUNT",
  "SUM",
  "AVG",
  "MIN",
  "MAX",
])
  reserved.add(word);
const clickhouseReserved = new Set([
  ...reserved,
  ...clickhouseKeywords.flatMap((keyword) => keyword.split(" ")),
]);
const reservedFor = (context: Context) =>
  context.engine === "clickhouse" ? clickhouseReserved : reserved;
const normalize = (value: string) => value.toLocaleLowerCase();
const parts = (value: string) =>
  (value.match(new RegExp(identifier, "gu")) || []).map((part) =>
    /^["`]/.test(part)
      ? part.slice(1, -1).replace(/""/g, '"').replace(/``/g, "`")
      : part,
  );
const tableParts = (table: SchemaTable, context: Context) =>
  context.engine === "jdbc" && table.schema === JDBC_DEFAULT_SCHEMA
    ? [table.name]
    : [table.catalog, table.schema, table.name].filter((part): part is string =>
        Boolean(part),
      );
const matches = (actual: string[], suffix: string[]) =>
  actual.length >= suffix.length &&
  suffix.every(
    (part, i) =>
      normalize(part) === normalize(actual[actual.length - suffix.length + i]),
  );
function quote(value: string, context: Context = {}) {
  if (context.engine === "duckdb") return duckdbIdentifier(value);
  if (context.engine === "trino") return trinoIdentifier(value);
  if (context.engine === "jdbc") return jdbcIdentifier(value, context.url);
  return /^[\p{L}_$][\p{L}\p{N}\p{M}_$]*$/u.test(value) &&
    !reservedFor(context).has(value.toUpperCase())
    ? value
    : `"${value.replace(/"/g, '""')}"`;
}

// Monaco's generic word boundaries split SQL identifiers (notably at $).
// Replace the current component, including any suffix to the right of the
// cursor, and keep a preceding schema or JOIN alias intact.
export function sqlCompletionInput(
  sql: string,
  offset: number,
  engine?: Engine,
) {
  const lineStart = sql.lastIndexOf("\n", offset - 1) + 1;
  const before = sql.slice(0, offset);
  const linePrefix = before.slice(lineStart);
  const left = linePrefix.match(/[\p{L}\p{N}\p{M}_$]*$/u)![0];
  const right = sql.slice(offset).match(/^[\p{L}\p{N}\p{M}_$]*/u)![0];
  const ordinary = {
    sql,
    before,
    prefix: left,
    start: offset - left.length,
    end: offset + right.length,
    quoted: false,
  };
  if (!/["`]/.test(linePrefix)) return ordinary;
  const scanned = tokenizeSqlContext(before, engine);
  const token = scanned.tokens.at(-1);
  if (
    scanned.inCode ||
    token?.kind !== "quoted" ||
    token.start < lineStart ||
    token.end !== offset
  )
    return ordinary;
  const delimiter = token.text[0];
  if (delimiter === "`" && engine !== "clickhouse" && engine !== "jdbc") return ordinary;
  let end = ordinary.end;
  for (
    let i = offset;
    i < sql.length && sql[i] !== "\n" && sql[i] !== "\r";
    i++
  ) {
    if (engine === "clickhouse" && sql[i] === "\\") i++;
    else if (sql[i] === delimiter) {
      if (sql[i + 1] === delimiter) i++;
      else {
        end = i + 1;
        break;
      }
    }
  }
  const prefix = token.text
    .slice(1)
    .replaceAll(delimiter + delimiter, delimiter);
  return {
    before: sql.slice(0, token.start),
    sql: sql.slice(0, token.start) + sql.slice(end),
    prefix,
    start: token.start,
    end,
    quoted: true,
  };
}

function qualifierAtCursor(beforeCursor: string) {
  const match = beforeCursor.match(
    new RegExp(
      `(${qualifiedIdentifier})\\s*\\.\\s*([\\p{L}\\p{N}\\p{M}_$]*)$`,
      "u",
    ),
  );
  return match ? parts(match[1]) : [];
}

// Preserve offsets and quoted identifiers while masking literals/comments. The
// cursor state also prevents suggestions inside an unfinished literal/comment.
function scanSql(sql: string, engine?: Engine) {
  const { tokens, clean, inCode } = tokenizeSqlContext(sql, engine);
  const chars = clean.split("");
  for (const token of tokens) {
    if (token.kind !== "string") continue;
    for (let i = token.start; i < token.end; i++)
      if (chars[i] !== "\n") chars[i] = " ";
  }
  return { code: chars.join(""), inCode };
}

function keywordSuggestion(
  keyword: string,
  codeBeforeCursor: string,
): SqlSuggestion {
  const words = keyword.split(" ");
  // Monaco replaces the current word. Strip only complete preceding words so
  // accepting JOIN after ARRAY or ARRAY J produces exactly ARRAY JOIN.
  const typed = codeBeforeCursor.match(/[\p{L}\p{N}\p{M}_$]*$/u)?.[0] || "";
  const preceding = codeBeforeCursor.slice(
    0,
    codeBeforeCursor.length - typed.length,
  );
  for (let consumed = words.length - 1; consumed > 0; consumed--) {
    const expression = new RegExp(
      `\\b${words.slice(0, consumed).join("\\s+")}\\s+$`,
      "i",
    );
    if (expression.test(preceding)) {
      const remaining = words.slice(consumed).join(" ");
      const matchesPrefix = remaining
        .toLowerCase()
        .startsWith(typed.toLowerCase());
      return {
        label: keyword,
        insertText: remaining,
        // Monaco ranks exact case matches before sortText. Match the typed
        // prefix's case while retaining SQL keyword casing on insertion.
        filterText: matchesPrefix
          ? typed + remaining.slice(typed.length)
          : remaining,
        ...(matchesPrefix ? { sortText: `0:${keyword}` } : {}),
        kind: "keyword",
      };
    }
  }
  return { label: keyword, insertText: keyword, kind: "keyword" };
}

function tablesForPath(
  path: string[],
  tables: SchemaTable[],
  context: Context,
) {
  if (!path.length) return [];
  const candidates = tables.filter((table) =>
    matches(tableParts(table, context), path),
  );
  if (context.engine === "trino" && context.catalog && path.length < 3)
    return candidates.filter(
      (table) =>
        (!table.catalog || sameTrinoCatalog(table.catalog, context.catalog)) &&
        (path.length > 1 ||
          !context.schema ||
          normalize(table.schema) === normalize(context.schema)),
    );
  const preferred = candidates.filter(
    (table) =>
      (context.engine === "jdbc" ||
        !context.catalog ||
        table.catalog === context.catalog) &&
      (!(context.schema || context.database) ||
        table.schema === (context.schema || context.database)),
  );
  return preferred.length ? preferred : candidates;
}

export function referencedSqlTables(
  sql: string,
  tables: SchemaTable[],
  context: Context = {},
) {
  const relations = sqlRelations(
    sqlStructure(sql, context.engine),
    context.engine,
  );
  return referencedTablesFromRelations(relations, tables, context);
}

function referencedTablesFromRelations(
  relations: SqlRelation[],
  tables: SchemaTable[],
  context: Context,
) {
  return [
    ...new Set(
      relations.flatMap((relation) =>
        relation.output ? [] : tablesForPath(relation.path, tables, context),
      ),
    ),
  ];
}

export function resolveRelationTables(
  relations: SqlRelation[],
  tables: SchemaTable[],
  context: Context,
  resolve: ReturnType<typeof sqlRelationResolver>,
  // Suggestions can use partial metadata. Negative diagnostics require a
  // single unambiguous source with its last page of columns loaded.
  complete?: (table: SchemaTable) => boolean,
) {
  const cache = new Map<SqlRelation, SchemaTable[]>();
  // Diagnostics cover the entire document. Scan large catalogs once even
  // when a script contains many independent queries and repeated JOINs.
  const candidates = new Map<string, SchemaTable[]>();
  if (complete) {
    for (const { path, output } of relations)
      if (!output && path.length) candidates.set(normalize(path.at(-1)!), []);
    if (candidates.size)
      for (const table of tables)
        candidates.get(normalize(table.name))?.push(table);
  }
  function load(relation: SqlRelation): SchemaTable[] {
    const cached = cache.get(relation);
    if (cached) return cached;
    if (!relation.output) {
      const byName = candidates.get(normalize(relation.path.at(-1) ?? ""));
      let physical = tablesForPath(relation.path, byName ?? tables, context);
      if (complete) {
        const [table] = physical;
        const schema = context.engine === "clickhouse"
          ? context.database || context.schema
          : context.schema || context.database;
        if (
          physical.length !== 1 ||
          !table.columns?.length ||
          !complete(table) ||
          (relation.path.length === 1 && schema &&
            (context.engine === "clickhouse"
              ? table.schema !== schema
              : normalize(table.schema) !== normalize(schema))) ||
          (context.engine === "clickhouse" &&
            !relation.path.every((part, i) =>
              part === tableParts(table, context).at(i - relation.path.length)))
        ) physical = [];
      }
      cache.set(relation, physical);
      return physical;
    }
    const { scope, columns: names, stars } = relation.output;
    const columns = new Map(names.map((name) => [name, { name, type: "" }]));
    // Publish before expanding stars so a cyclic reference cannot recurse.
    cache.set(relation, []);
    if (complete && relation.output.incomplete) return [];
    if (scope) {
      for (const qualifier of stars) {
        const sources = qualifier.length
          ? [resolve([scope], qualifier)]
          : relations.filter((source) => source.scope === scope);
        if (complete && !sources.length) return [];
        for (const source of sources) {
          const inputs = source ? load(source) : [];
          if (complete && !inputs[0]?.columns?.length) return [];
          for (const table of inputs)
            for (const column of table.columns ?? [])
              columns.set(column.name, column);
        }
      }
    }
    const result = [
      {
        schema: "",
        name: relation.path.at(-1) ?? relation.alias ?? "",
        columns: [...columns.values()],
      },
    ];
    cache.set(relation, result);
    return result;
  }
  return load;
}

function projectionSuggestions(
  analysis: ReturnType<typeof sqlCompletionContext>,
  qualifier: string[],
  context: Context,
  catalog: SqlFunctionCatalog | undefined,
  columnTables: SchemaTable[],
  query: PreparedSearchQuery | undefined,
) {
  const suggestions: RankedSuggestion[] = [];
  const excluded = new Set<string>();
  const grouping = analysis.clause === "groupBy";
  if (!grouping && analysis.clause !== "orderBy")
    return { suggestions, excluded };
  const key = (text: string) => sqlExpressionKey(text, context.engine);
  const used = new Set(
    (grouping ? analysis.groupBy : analysis.orderBy).map(key),
  );
  const unsafe = new Set(
    analysis.projections.filter(
      (projection) =>
        projection.hasWindow ||
        projection.hasSubquery ||
        projection.functionNames.some((name) =>
          context.engine === "clickhouse"
            ? isClickhouseAggregateFunction(name, catalog)
            : standardNonScalarFunction(name, context.engine, catalog),
        ),
    ),
  );
  // ClickHouse aliases can reference other SELECT aliases, including forward
  // references. A scalar wrapper around an aggregate alias is still aggregate.
  if (grouping && context.engine === "clickhouse") {
    for (let pass = 0; pass < analysis.projections.length; pass++) {
      const aliases = new Set(
        [...unsafe].flatMap((p) =>
          p.alias ? [normalize(parts(p.alias)[0])] : [],
        ),
      );
      let changed = false;
      for (const projection of analysis.projections) {
        if (unsafe.has(projection)) continue;
        const code = scanSql(projection.expression, "clickhouse").code;
        if (
          [...code.matchAll(new RegExp(identifier, "gu"))].some((match) =>
            aliases.has(normalize(parts(match[0])[0])),
          )
        ) {
          unsafe.add(projection);
          changed = true;
        }
      }
      if (!changed) break;
    }
  }
  analysis.projections.forEach((projection, index) => {
    const { expression, alias, reference } = projection;
    const keys = [key(expression), ...(alias ? [key(alias)] : [])];
    if (
      used.has(key(String(index + 1))) ||
      keys.some((value) => used.has(value))
    ) {
      keys.forEach((value) => excluded.add(value));
      if (!qualifier.length && reference)
        excluded.add(key(quote(reference.name, context)));
      return;
    }
    if (
      (grouping && unsafe.has(projection)) ||
      projection.hasSubquery ||
      /^(?:[^()]+\.)?\*$/.test(expression.trim()) ||
      /^(?:\d+(?:\.\d+)?|'(?:[^']|'')*')$/.test(expression.trim())
    )
      return;
    let insertText = expression;
    if (qualifier.length) {
      if (
        !reference ||
        reference.qualifier.length !== qualifier.length ||
        !matches(reference.qualifier, qualifier)
      )
        return;
      insertText = quote(reference.name, context);
    } else if (alias && (!grouping || context.engine === "clickhouse")) {
      // A ClickHouse alias that shadows an input column depends on the server's
      // prefer_column_name_to_alias setting; the original expression is safe.
      const shadowsInput =
        grouping &&
        columnTables.some((table) =>
          table.columns?.some(
            (column) => normalize(column.name) === normalize(parts(alias)[0]),
          ),
        );
      if (!shadowsInput) insertText = alias;
    }
    const label = insertText;
    const choices = [
      label,
      ...(alias ? [parts(alias)[0]] : []),
      ...(reference ? [reference.name] : []),
    ];
    const matched = matchSuggestion(
      {
        label,
        insertText,
        kind: "column",
        detail: "Из SELECT",
        documentation: alias ? `${expression} AS ${alias}` : expression,
        filterText: label,
        sortText: `0:select:${String(index).padStart(5, "0")}`,
      },
      choices,
      query,
    );
    if (matched) suggestions.push(matched);
  });
  for (const value of used) excluded.add(value);
  return { suggestions, excluded };
}

export function sqlSuggestions(
  sql: string,
  beforeCursor: string,
  tables: SchemaTable[],
  context: Context = {},
  catalog?: SqlFunctionCatalog,
  options: {
    schemas?: MetadataSchema[];
    prefix?: string;
    limit?: number;
    quotedIdentifier?: boolean;
  } = {},
): SqlSuggestion[] {
  const scanned = scanSql(beforeCursor, context.engine);
  if (!scanned.inCode) return [];
  const qualifier = qualifierAtCursor(scanned.code);
  const structure = sqlStructure(sql, context.engine);
  const analysis = sqlCompletionContext(
    sql,
    beforeCursor.length,
    context.engine,
    structure,
  );
  const suggestions: RankedSuggestion[] = [];
  const limit = options.limit ?? Infinity;
  const query = options.prefix ? prepareSearchQuery(options.prefix) : undefined;
  const counts = new Map<string, number>();
  const canAdd = (kind: SqlSuggestion["kind"]) =>
    (counts.get(`${kind}:0`) || 0) < limit;
  const add = (
    item: SqlSuggestion,
    choices = [item.filterText || item.label],
    path?: string,
  ) => {
    const matched = matchSuggestion(item, choices, query, path);
    if (!matched) return;
    const key = `${item.kind}:${matched.rank}`;
    if ((counts.get(key) || 0) >= limit) return;
    counts.set(key, (counts.get(key) || 0) + 1);
    suggestions.push(matched);
  };
  const scopes = sqlRelationScopes(structure.scopes, beforeCursor.length);
  const relations = sqlRelations(structure, context.engine).filter(
    (relation) =>
      analysis.clause !== "on" ||
      relation.scope !== scopes[0] ||
      relation.start < beforeCursor.length,
  );
  const resolve = sqlRelationResolver(relations, context.engine);
  const local = relations.filter((relation) => relation.scope === scopes[0]);
  const sourceClause = analysis.clause === "from" || analysis.clause === "join";
  const aliasReference =
    qualifier.length && !sourceClause ? resolve(scopes, qualifier) : undefined;
  const load = resolveRelationTables(relations, tables, context, resolve);
  const bind = (relation: SqlRelation) =>
    load(relation).map((table) => ({ table, relation }));
  const bindings: { table: SchemaTable; relation?: SqlRelation }[] =
    aliasReference
      ? bind(aliasReference)
      : qualifier.length
        ? tables
            .filter((table) => matches(tableParts(table, context), qualifier))
            .map((table) => ({ table }))
        : local.flatMap(bind);
  const columnTables = bindings.map(({ table }) => table);
  const projected = projectionSuggestions(
    analysis,
    qualifier,
    context,
    catalog,
    columnTables,
    query,
  );
  const projectionKeys = new Set(
    projected.suggestions.map(({ item }) =>
      sqlExpressionKey(item.insertText, context.engine),
    ),
  );
  const expressionClause = [
    "select",
    "where",
    "on",
    "groupBy",
    "having",
    "orderBy",
  ].includes(analysis.clause || "");
  const rowExpression = ["groupBy", "where", "on"].includes(
    analysis.clause || "",
  );
  // Aliases are already known while metadata is loading. Offer the bindings
  // visible here, respecting the same shadowing as completion after a dot.
  if (!qualifier.length && !sourceClause) {
    const seen = new Set<string>();
    for (const scope of scopes) {
      for (const relation of relations) {
        if (relation.scope !== scope) continue;
        const name = relation.alias ?? relation.path.at(-1);
        if (!name) continue;
        const key = context.engine === "clickhouse" ? name : normalize(name);
        if (seen.has(key)) continue;
        seen.add(key);
        if (relation.aliasToken)
          add(
            {
              label: name,
              insertText: relation.aliasToken.text,
              kind: "table",
              detail:
                relation.names.map((token) => token.text).join(".") ||
                "Подзапрос",
              sortText: `1:alias:${name}`,
            },
            [name],
          );
      }
    }
  }
  for (const { table, relation } of bindings) {
    // Preserve the SQL qualifier, including user quotes, for joined sources.
    // This also keeps two uses of the same physical table distinct.
    const source =
      relation?.aliasToken?.text ??
      relation?.names.map((token) => token.text).join(".");
    const qualify = !qualifier.length && local.length > 1 && source;
    for (const column of table.columns || []) {
      const inserted = quote(column.name, context);
      const insertText = qualify ? `${source}.${inserted}` : inserted;
      const columnKey =
        projected.excluded.size &&
        sqlExpressionKey(
          [...qualifier.map((part) => quote(part, context)), insertText].join(
            ".",
          ),
          context.engine,
        );
      if (
        (!projectionKeys.size ||
          !projectionKeys.has(sqlExpressionKey(insertText, context.engine))) &&
        (!columnKey || !projected.excluded.has(columnKey))
      )
        add(
          {
            label: qualify ? insertText : column.name,
            insertText,
            kind: "column",
            detail: [tableParts(table, context).join("."), column.type]
              .filter(Boolean)
              .join(" · "),
            ...(expressionClause && !qualifier.length
              ? { sortText: `1:column:${column.name}` }
              : {}),
          },
          [column.name, insertText],
        );
    }
  }
  if (!aliasReference) {
    for (const table of tables) {
      if (!canAdd("table")) break;
      const path = tableParts(table, context);
      const currentCatalog =
        context.engine === "trino" &&
        sameTrinoCatalog(table.catalog, context.catalog);
      if (
        qualifier.length === 1 &&
        context.engine === "trino" &&
        context.catalog &&
        table.catalog &&
        !currentCatalog
      )
        continue;
      if (!qualifier.length || matches(path.slice(0, -1), qualifier))
        add(
          {
            label: table.name,
            insertText: qualifier.length
              ? quote(table.name, context)
              : (currentCatalog ? path.slice(1) : path)
                  .map((part) => quote(part, context))
                  .join("."),
            kind: "table",
            detail: path.slice(0, -1).join("."),
            ...(sourceClause && !qualifier.length
              ? { sortText: `1:table:${table.name}` }
              : {}),
          },
          [table.name],
          qualifier.length ? undefined : path.join("."),
        );
    }
    const schemas = new Map<string, { insertText: string; name: string }>();
    for (const scope of options.schemas || tables) {
      if (context.engine === "jdbc" && scope.schema === JDBC_DEFAULT_SCHEMA) continue;
      const path = [scope.catalog, scope.schema].filter(
        (part): part is string => Boolean(part),
      );
      if (!qualifier.length) {
        const insertedPath =
          context.engine === "trino" &&
          sameTrinoCatalog(scope.catalog, context.catalog)
            ? [scope.schema]
            : path;
        schemas.set(insertedPath.join("."), {
          insertText: insertedPath
            .map((part) => quote(part, context))
            .join("."),
          name: scope.schema,
        });
      } else if (matches(path.slice(0, -1), qualifier))
        schemas.set(path[path.length - 1], {
          insertText: quote(path[path.length - 1], context),
          name: scope.schema,
        });
    }
    for (const [label, { insertText, name }] of schemas) {
      if (!canAdd("schema")) break;
      add(
        {
          label,
          insertText,
          kind: "schema",
          ...(sourceClause && !qualifier.length
            ? { sortText: `1:schema:${label}` }
            : {}),
        },
        [name],
        label,
      );
    }
    if (!qualifier.length && !options.quotedIdentifier) {
      const vocabulary =
        context.engine === "clickhouse"
          ? [...keywords, ...clickhouseKeywords]
          : keywords;
      for (const keyword of vocabulary) {
        if (!canAdd("keyword")) break;
        if (analysis.clause === "groupBy" && !groupingKeywords.has(keyword))
          continue;
        if (analysis.clause === "orderBy" && !sortingKeywords.has(keyword))
          continue;
        const item = keywordSuggestion(keyword, scanned.code);
        add(item, [item.filterText || item.insertText]);
      }
      const functionPrefix =
        scanned.code.match(/[\p{L}_$][\p{L}\p{N}\p{M}_$]*$/u)?.[0] || "";
      const functions =
        context.engine === "clickhouse"
          ? clickhouseFunctionSuggestions(
              functionPrefix,
              catalog,
              rowExpression,
            )
          : standardFunctionSuggestions(context.engine, catalog, rowExpression);
      for (const item of functions) {
        if (!canAdd("function")) break;
        add(item);
      }
    }
  }
  // Apply the limit after relevance so a large catalog cannot hide late exact
  // matches. Within each rank retain SELECT priority and category diversity.
  const bounded: SqlSuggestion[] = [];
  const ranks = new Set(
    [...projected.suggestions, ...suggestions].map((entry) => entry.rank),
  );
  for (const rank of [...ranks].sort((a, b) => a - b)) {
    if (bounded.length >= limit) break;
    const preferred = projected.suggestions
      .filter((entry) => entry.rank === rank)
      .slice(0, Math.max(0, limit - bounded.length))
      .map(({ item }) => item);
    bounded.push(...preferred);
    const candidates = suggestions.filter((entry) => entry.rank === rank);
    if (bounded.length + candidates.length <= limit) {
      bounded.push(...candidates.map(({ item }) => item));
      continue;
    }
    const groups = (
      ["column", "schema", "keyword", "function", "table"] as const
    ).map((kind) => candidates.filter(({ item }) => item.kind === kind));
    for (let index = 0; bounded.length < limit; index++) {
      let added = false;
      for (const group of groups) {
        if (group[index] && bounded.length < limit) {
          bounded.push(group[index].item);
          added = true;
        }
      }
      if (!added) break;
    }
  }
  return bounded;
}

// Explorer and completions use the same store; SQL only supplies foreground
// priorities. The store continues discovering all other metadata in the background.
export function createSqlMetadataLoader(metadata: MetadataStore) {
  return {
    functionCatalog: (connectionId: string) =>
      metadata.functionCatalog(connectionId),
    async tables(
      connectionId: string,
      sql: string,
      context: Context = {},
      beforeCursor = sql,
    ) {
      // JDBC metadata belongs to the selected catalog and has no catalog prefix.
      if (context.engine === "jdbc") context = { ...context, catalog: undefined };
      metadata.activate(connectionId, context);
      const { code } = scanSql(beforeCursor, context.engine);
      const qualifier = qualifierAtCursor(code);
      const scopes = new Map<string, MetadataSchema>();
      const wanted = new Map<string, SchemaTable>();
      const addScope = (scope: MetadataSchema) => {
        scopes.set(JSON.stringify([scope.catalog, scope.schema]), scope);
      };
      const addTable = (table: SchemaTable) => {
        wanted.set(JSON.stringify(tableParts(table, context)), table);
      };
      const defaultSchema = context.schema || context.database;
      if (defaultSchema)
        addScope({ catalog: context.catalog, schema: defaultSchema });
      const resolve = (path: string[]) => {
        if (path.length === 3)
          addTable({ catalog: path[0], schema: path[1], name: path[2] });
        else if (path.length === 2)
          addTable({
            catalog: context.catalog,
            schema: path[0],
            name: path[1],
          });
        else if (path.length === 1 && defaultSchema)
          addTable({
            catalog: context.catalog,
            schema: defaultSchema,
            name: path[0],
          });
      };
      const structure = sqlStructure(sql, context.engine);
      const relations = sqlRelations(structure, context.engine);
      const sqlReferences = relations.filter((relation) => !relation.output);
      const cursor = beforeCursor.length;
      for (const reference of sqlReferences) {
        const trailingDot =
          cursor > reference.end &&
          /^\s*\.\s*$/.test(beforeCursor.slice(reference.end));
        if (
          (cursor >= reference.start && cursor <= reference.end) ||
          trailingDot
        ) {
          // Prefixes such as e/ex/exi are schema-list filters, not exact table
          // requests. Otherwise slow connectors accumulate uncancellable work
          // ahead of the next useful completion as the user types.
          const scopePath = trailingDot
            ? reference.path
            : reference.path.slice(0, -1);
          if (scopePath.length === 2)
            addScope({ catalog: scopePath[0], schema: scopePath[1] });
          else if (scopePath.length === 1 && scopePath[0] !== context.catalog)
            addScope({ catalog: context.catalog, schema: scopePath[0] });
        } else resolve(reference.path);
      }
      const alias =
        qualifier.length > 0 &&
        sqlRelationResolver(relations, context.engine)(
          sqlRelationScopes(structure.scopes, cursor),
          qualifier,
        );
      const knownSchemas = metadata.getSnapshot(connectionId).schemas;
      const matchingSchemas = knownSchemas.filter((scope) =>
        matches(
          [scope.catalog, scope.schema].filter((part): part is string =>
            Boolean(part),
          ),
          qualifier,
        ),
      );
      const relationQualifier = /\b(?:FROM|JOIN)\s+[^,;]*$/i.test(code);
      if (qualifier.length && !alias) {
        if (matchingSchemas.length) {
          for (const scope of matchingSchemas) addScope(scope);
        } else if (relationQualifier && qualifier.length <= 2) {
          // A bare catalog qualifier only needs schema names, not every table.
          const isCatalog =
            qualifier.length === 1 &&
            (qualifier[0] === context.catalog ||
              knownSchemas.some((scope) => scope.catalog === qualifier[0]));
          if (!isCatalog)
            addScope(
              qualifier.length === 2
                ? { catalog: qualifier[0], schema: qualifier[1] }
                : { catalog: context.catalog, schema: qualifier[0] },
            );
        } else resolve(qualifier);
      }
      for (const table of referencedTablesFromRelations(
        relations,
        metadata.getTables(connectionId),
        context,
      ))
        addTable(table);
      for (const table of metadata.getTables(connectionId))
        if (qualifier.length && matches(tableParts(table, context), qualifier))
          addTable(table);

      // Start exact SQL targets alongside schema discovery. Neither a long schema
      // listing nor a huge first table page delays an explicitly named table.
      const requested = [...wanted.values()].map(async (table) => {
        await metadata.loadTable(connectionId, table);
        const discovered = metadata
          .getTables(connectionId)
          .find(
            (candidate) =>
              candidate.name === table.name &&
              candidate.schema === table.schema &&
              (!table.catalog || candidate.catalog === table.catalog),
          );
        if (discovered) await metadata.loadColumns(connectionId, discovered);
      });
      await Promise.allSettled([
        metadata.ensureSchemas(connectionId),
        ...[...scopes.values()].map((scope) =>
          metadata.loadTables(connectionId, scope),
        ),
        ...requested,
      ]);
      // A reference without a default schema may become resolvable from pages
      // discovered while the explicit requests above were running.
      const cached = metadata.getTables(connectionId);
      await Promise.allSettled(
        referencedTablesFromRelations(relations, cached, context)
          .filter((table) => !table.columns)
          .map((table) => metadata.loadColumns(connectionId, table)),
      );
      return metadata.getTables(connectionId);
    },
  };
}
