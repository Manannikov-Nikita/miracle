import type { FormatKey } from "../sql-format-preferences";
import { normalizeSettingsText } from "./settings-search-text";
import { formatFields, formatSections } from "./sql-format-fields";

export const sqlFormatScopes = [
  { engine: undefined, label: "Общие" },
  { engine: "clickhouse", label: "ClickHouse" },
  { engine: "trino", label: "Trino" },
  { engine: "duckdb", label: "DuckDB" },
  { engine: "jdbc", label: "JDBC" },
] as const;

const groups = formatSections.flatMap((section) =>
  section.groups.map(([title, keys]) => ({
    title: title || section.label,
    section,
    fields: keys.map((key) => {
      const [label, choices] = formatFields[key];
      const text = normalizeSettingsText(
        [section.label, title, label, ...(choices?.flat() ?? [])].join(" "),
      );
      return { key, text };
    }),
  })),
);

export function searchSqlFormatGroups(terms: readonly string[]) {
  const seen = new Set<FormatKey>();
  return groups.flatMap(({ title, section, fields }) => {
    const keys: FormatKey[] = [];
    for (const { key, text } of fields) {
      // Some rules also appear under «Основные». Keep the first matching group.
      if (seen.has(key) || !terms.every((term) => text.includes(term))) continue;
      seen.add(key);
      keys.push(key);
    }
    return keys.length ? [{ title, keys, section }] : [];
  });
}
