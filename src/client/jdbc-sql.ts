import { JDBC_DEFAULT_SCHEMA } from "../shared/jdbc";
import type { Connection, QuerySource, SchemaTable } from "../shared/types";

export function jdbcIdentifier(name: string, url = "") {
  const delimiter = /^jdbc:(?:mysql|mariadb|hive2?|impala):/i.test(url)
    ? "`"
    : '"';
  return (
    delimiter + name.replaceAll(delimiter, delimiter + delimiter) + delimiter
  );
}

export function jdbcTablePreview(
  connection: Pick<Connection, "id" | "url" | "catalog" | "schema">,
  table: SchemaTable,
): QuerySource {
  const { id, url, catalog, schema } = connection;
  const path =
    table.schema === JDBC_DEFAULT_SCHEMA
      ? [table.name]
      : [table.schema, table.name];
  const name = path.map((part) => jdbcIdentifier(part, url)).join(".");
  const top = /^jdbc:(?:jtds:)?sqlserver:/i.test(url);
  const fetchFirst = /^jdbc:(?:oracle|db2|derby):/i.test(url);
  const limit = top
    ? ""
    : fetchFirst
      ? "\nFETCH FIRST 100 ROWS ONLY"
      : "\nLIMIT 100";
  return {
    connectionId: id,
    sql: `SELECT ${top ? "TOP 100 " : ""}*\nFROM ${name}${limit};`,
    // The SQL already identifies the schema. Some drivers lack setSchema().
    catalog,
    schema,
  };
}
