import type { Engine, SqlFunction, SqlFunctionCatalog } from "../shared/types";
import type { SqlSuggestion } from "./sql-completion";

const commonScalars =
  "abs ceil coalesce concat floor greatest if least length lower nullif round sqrt substring trim upper".split(
    " ",
  );
const commonAggregates = new Set(["avg", "corr", "count", "max", "min", "sum"]);
const commonWindows = new Set(
  "dense_rank first_value lag last_value lead nth_value ntile percent_rank rank row_number".split(
    " ",
  ),
);
export const commonSqlFunctions: SqlFunction[] = [
  ...commonScalars.map((name) => ({ name, isAggregate: false })),
  ...Array.from(commonWindows, (name) => ({
    name,
    isAggregate: false,
    isWindow: true,
  })),
  ...Array.from(commonAggregates, (name) => ({ name, isAggregate: true })),
  { name: "CAST", syntax: "CAST(value AS type)", isAggregate: false },
];

const trinoAggregates = new Set([
  ...commonAggregates,
  ..."any_value arbitrary array_agg bool_and bool_or checksum count_if every geometric_mean listagg max_by min_by bitwise_and_agg bitwise_or_agg bitwise_xor_agg histogram map_agg map_union multimap_agg approx_distinct approx_most_frequent approx_percentile approx_set merge qdigest_agg tdigest_agg numeric_histogram covar_pop covar_samp kurtosis regr_intercept regr_slope skewness stddev stddev_pop stddev_samp variance var_pop var_samp reduce_agg".split(
    " ",
  ),
]);
const trinoWindows = new Set([...commonWindows, "cume_dist"]);
const duckdbAggregates = new Set([...trinoAggregates, "median"]);
const trinoSpecialForms = [
  "CAST",
  "coalesce",
  "if",
  "nullif",
  "try",
  "try_cast",
  "grouping",
];
const trinoOffline: SqlFunction[] = [
  ...commonScalars.map((name) => ({ name, isAggregate: false })),
  ..."date_add date_diff date_format date_trunc format_datetime from_iso8601_timestamp json_extract json_extract_scalar regexp_extract regexp_replace split split_part"
    .split(" ")
    .map((name) => ({ name, isAggregate: false })),
  ...Array.from(trinoAggregates, (name) => ({ name, isAggregate: true })),
  ...Array.from(trinoWindows, (name) => ({
    name,
    isAggregate: false,
    isWindow: true,
  })),
];

export const standardAggregates = (engine?: Engine) =>
  engine === "jdbc"
    ? commonAggregates
    : engine === "duckdb"
      ? duckdbAggregates
      : trinoAggregates;

export function standardNonScalarFunction(
  name: string,
  engine: Engine | undefined,
  catalog?: SqlFunctionCatalog,
) {
  const lower = name.toLowerCase();
  return (
    lower === "grouping" ||
    trinoWindows.has(lower) ||
    standardAggregates(engine).has(lower) ||
    Boolean(
      catalog?.functions.some(
        (fn) =>
          (fn.isAggregate || fn.isWindow) && fn.name.toLowerCase() === lower,
      ),
    )
  );
}

export function sqlFunctionSuggestion(
  fn: SqlFunction,
  engine?: Engine,
  fallback?: SqlFunction,
): SqlSuggestion {
  const dialect =
    engine === "clickhouse"
      ? "ClickHouse"
      : engine === "trino"
        ? "Trino"
        : engine === "duckdb"
          ? "DuckDB"
          : "SQL";
  const kind =
    fn.isWindow || fallback?.isWindow
      ? "Оконная функция"
      : fn.isAggregate
        ? "Агрегатная функция"
        : "Функция";
  return {
    label: fn.name,
    insertText: fn.name,
    kind: "function",
    detail: `${kind} ${dialect}`,
    documentation:
      [fn.syntax || fallback?.syntax, fn.description || fallback?.description]
        .filter(Boolean)
        .join("\n\n") || fn.name,
  };
}

export function standardFunctionSuggestions(
  engine: Exclude<Engine, "clickhouse"> | undefined,
  catalog: SqlFunctionCatalog | undefined,
  rowExpression: boolean,
) {
  const functions = engine
    ? (catalog?.functions ??
      (engine === "trino" ? trinoOffline : commonSqlFunctions))
    : commonSqlFunctions;
  const byName = new Map(functions.map((fn) => [fn.name.toLowerCase(), fn]));
  if (engine === "jdbc")
    for (const fn of commonSqlFunctions)
      if (!byName.has(fn.name.toLowerCase())) byName.set(fn.name.toLowerCase(), fn);
  // These are SQL expressions and do not appear in Trino's SHOW FUNCTIONS.
  if (engine === "trino")
    for (const name of trinoSpecialForms)
      if (!byName.has(name.toLowerCase()))
        byName.set(name.toLowerCase(), {
          name,
          isAggregate: name === "grouping",
        });
  return Array.from(byName.values())
    .filter(
      (fn) =>
        !rowExpression ||
        (!fn.isAggregate &&
          !fn.isWindow &&
          !trinoWindows.has(fn.name.toLowerCase())),
    )
    .map((fn) => sqlFunctionSuggestion(fn, engine));
}
