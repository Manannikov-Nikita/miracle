import type { Engine, QuerySource, SchemaTable } from "../shared/types";
import { JDBC_DEFAULT_SCHEMA } from "../shared/jdbc";
import { sameTrinoCatalog } from "../shared/trino-identifiers";
import {
  sqlScopeListItems,
  tokenizeSqlContext,
  type SqlQueryScope,
} from "./sql-completion-context";
import type { SqlRelation, sqlRelationResolver } from "./sql-relations";

export type Context = Pick<QuerySource, "database" | "catalog" | "schema"> & {
  engine?: Engine;
  url?: string;
};

export const normalize = (value: string) => value.toLocaleLowerCase();
export const tableParts = (table: SchemaTable, context: Context) =>
  context.engine === "jdbc" && table.schema === JDBC_DEFAULT_SCHEMA
    ? [table.name]
    : [table.catalog, table.schema, table.name].filter((part): part is string =>
        Boolean(part),
      );
export const matches = (actual: string[], suffix: string[]) =>
  actual.length >= suffix.length &&
  suffix.every(
    (part, i) =>
      normalize(part) === normalize(actual[actual.length - suffix.length + i]),
  );

type Column = NonNullable<SchemaTable["columns"]>[number];

// With flatten_nested=0 system.columns returns one Nested(...) declaration.
// Keep the parent and expose its members just like the default dotted arrays.
function expandNested(table: SchemaTable): SchemaTable {
  const fields: Column[] = [];
  for (const column of table.columns ?? []) {
    if (!column.type.startsWith("Nested(")) continue;
    const { tokens, complete } = tokenizeSqlContext(column.type, "clickhouse");
    if (!complete || tokens.at(-1)?.text !== ")") continue;
    for (const item of sqlScopeListItems(
      tokens,
      tokens[1].end,
      tokens.at(-1)!.start,
      1,
      true,
    )) {
      const [key, type] = item;
      if (!type || (key.kind !== "word" && key.kind !== "quoted")) continue;
      const name =
        key.kind === "quoted"
          ? key.text.slice(1, -1).replace(/""/g, '"').replace(/``/g, "`")
          : key.text;
      fields.push({
        name: `${column.name}.${name}`,
        type: `Array(${column.type.slice(type.start, item.at(-1)!.end)})`,
      });
    }
  }
  return fields.length
    ? { ...table, columns: [...table.columns!, ...fields] }
    : table;
}

export function nestedColumn(column: Column) {
  return column.name.includes(".") && column.type.startsWith("Array(");
}

export function tablesForPath(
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
  const expanded = new Map<SchemaTable, SchemaTable>();
  type Fields = Map<string, { column: Column; relation: SqlRelation } | null>;
  const fields = new Map<SqlQueryScope | SqlRelation, Fields>();
  // Build only for scopes with a dotted column reference. An unqualified
  // member present on both sides of a JOIN has no unique owner.
  function nestedFields(scope: SqlQueryScope, owner?: SqlRelation) {
    const key = owner ?? scope;
    const cached = fields.get(key);
    if (cached) return cached;
    const members: Fields = new Map();
    fields.set(key, members);
    const sources = owner
      ? [owner]
      : relations.filter((r) => r.scope === scope);
    for (const relation of sources) {
      const inputs = load(relation);
      if (inputs.length !== 1) continue;
      for (const column of inputs[0].columns ?? []) {
        if (!nestedColumn(column)) continue;
        members.set(
          column.name,
          members.has(column.name) ? null : { column, relation },
        );
      }
    }
    return members;
  }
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
        const schema =
          context.engine === "clickhouse"
            ? context.database || context.schema
            : context.schema || context.database;
        if (
          physical.length !== 1 ||
          !table.columns?.length ||
          !complete(table) ||
          (relation.path.length === 1 &&
            schema &&
            (context.engine === "clickhouse"
              ? table.schema !== schema
              : normalize(table.schema) !== normalize(schema))) ||
          (context.engine === "clickhouse" &&
            !relation.path.every(
              (part, i) =>
                part ===
                tableParts(table, context).at(i - relation.path.length),
            ))
        )
          physical = [];
      }
      if (context.engine === "clickhouse")
        physical = physical.map((table) => {
          if (!expanded.has(table)) expanded.set(table, expandNested(table));
          return expanded.get(table)!;
        });
      cache.set(relation, physical);
      return physical;
    }
    const { scope, columns: names, stars, references } = relation.output;
    // Publish before expanding stars so a cyclic reference cannot recurse.
    cache.set(relation, []);
    if (complete && relation.output.incomplete) return [];
    const columns = new Map<string, Column>();
    for (const [i, name] of names.entries()) {
      // ClickHouse preserves the dotted column name through SELECT props.items
      // and SELECT t.props.items unless the projection supplies a new alias.
      const parts = references?.get(i);
      if (context.engine === "clickhouse" && scope && parts) {
        const width = name.includes(".") ? 1 : 2;
        const owner =
          parts.length > width
            ? resolve([scope], parts.slice(0, -width))
            : undefined;
        if (owner || parts.length === width) {
          const member = nestedFields(scope, owner).get(
            parts.slice(-width).join("."),
          );
          if (member) {
            columns.set(member.column.name, member.column);
            continue;
          }
        }
      }
      columns.set(name, { name, type: "" });
    }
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
  return { load, nestedFields };
}
