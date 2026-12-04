/** Stable across sessions so saved queries can refer to the project-local engine. */
export const LOCAL_DUCKDB_ID = "c3108a6e-3797-40ac-9845-b02e9777a85d";

// DuckDB's reserved and type_function keywords cannot be used freely as
// schema, table and column names. Keep this in sync with duckdb_keywords().
const identifierKeywords = new Set(
  `all analyse analyze and anti any array as asc asof asymmetric at authorization
   binary both by case cast check collate collation column columns concurrently constraint
   create cross default deferrable desc describe distinct do else end except
   false fetch for foreign freeze from full generated glob group having ilike in initially
   inner intersect into is isnull join lambda lateral leading left like limit
   map natural not notnull null offset on only or order outer overlaps pivot
   pivot_longer pivot_wider placing positional primary qualify references
   returning right select semi show similar some struct summarize symmetric table
   tablesample then to trailing true try_cast tuple union unique unpivot unpack using variadic
   verbose when where window with`.split(/\s+/),
);

export function duckdbIdentifier(name: string) {
  if (
    /^[\p{L}_][\p{L}\p{M}\p{N}_$]*$/u.test(name) &&
    !identifierKeywords.has(name.toLowerCase())
  )
    return name;
  return '"' + name.replaceAll('"', '""') + '"';
}

export function localTableSql(table: { schema: string; name: string }) {
  return `SELECT * FROM ${duckdbIdentifier(table.schema)}.${duckdbIdentifier(table.name)} LIMIT 1000`;
}
