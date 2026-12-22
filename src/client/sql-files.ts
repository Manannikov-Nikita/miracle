export { formatSql } from "../shared/sql-format/index";

export function sqlFileName(name: string): string {
  const clean = name.trim().replace(/[\\/\u0000-\u001f]/g, "_") || "query";
  return /\.sql$/i.test(clean) ? clean : `${clean}.sql`;
}
