import type { SyntaxNode } from "@lezer/common";
import type { Engine } from "../shared/types";
import { tokenizeSqlContext } from "./sql-completion-context";

export interface PythonSqlFragment {
  from: number;
  to: number;
  sql: string;
  formattable: boolean;
  replacements: { from: number; to: number; closed: boolean }[];
}

const sqlTarget =
  /(?:\b|_)(?:(?:sql|query)\s*=|(?:read_sql(?:_query)?|execute(?:many)?|query|sql)\s*\()\s*$/i;
const statementStarts = [
  /^SELECT\b/i,
  /^WITH\s+(?:RECURSIVE\s+)?[^\s(]+\s*(?:\([^)]*\)\s*)?AS\b/i,
  /^EXPLAIN\s+(?:ANALYZE|SELECT|WITH)\b/i,
  /^(?:INSERT\s+(?:INTO|OVERWRITE)|UPDATE\s+\S+\s+SET|DELETE\s+FROM|MERGE\s+INTO)\b/i,
  /^(?:CREATE|ALTER|DROP|TRUNCATE)\s+(?:OR|TEMP|TEMPORARY|TABLE|DATABASE|SCHEMA|VIEW|INDEX)\b/i,
  /^SHOW\s+(?:TABLES|SCHEMAS|DATABASES)\b/i,
  /^(?:VALUES\s*\(|DESCRIBE\s+\S)/i,
];

/** Share Python string boundaries and interpolation ranges across both editors. */
export function readPythonSql(
  node: SyntaxNode,
  slice: (from: number, to: number) => string,
  engine?: Engine,
) {
  if (node.name !== "String" && node.name !== "FormatString") return;
  const opener = /^[fru]{0,2}("""|''')/i.exec(
    slice(node.from, Math.min(node.from + 5, node.to)),
  );
  if (!opener) return;
  const from = node.from + opener[0].length;
  const closed =
    !node.lastChild?.type.isError && slice(node.to - 3, node.to) === opener[1];
  const to = closed ? node.to - 3 : node.to;
  if (from > to) return;

  // Keep UTF-16 offsets intact while excluding Python expressions, even
  // when they contain quotes, comments or nested strings of their own.
  const replacements = node.getChildren("FormatReplacement").map((child) => ({
    from: child.from,
    to: child.to,
    closed: child.lastChild?.name === "}",
  }));
  let sql = slice(from, to);
  if (replacements.length) {
    const chars = sql.split("");
    for (const hole of replacements)
      for (let i = hole.from - from; i < hole.to - from; i++)
        if (chars[i] !== "\n") chars[i] = " ";
    sql = chars.join("");
  }
  const { tokens, clean } = tokenizeSqlContext(sql, engine);
  const start = clean.replace(/^[\s(]+/, "").trimEnd();
  const statement = statementStarts.some((pattern) => pattern.test(start));
  // Offer completions while typing the first keyword, but don't rewrite
  // incomplete strings or prose just because the variable is called query.
  if (
    !statement &&
    !(
      start.length >= 2 &&
      start.length < 6 &&
      ["SELECT", "WITH"].some((name) => name.startsWith(start.toUpperCase()))
    ) &&
    !sqlTarget.test(slice(Math.max(0, node.from - 100), node.from))
  )
    return;
  const docstring =
    node.parent?.name === "ExpressionStatement" &&
    node.parent.parent?.name === "Body";
  const formattable =
    closed &&
    statement &&
    !docstring &&
    replacements.every((hole) => hole.closed);
  return { fragment: { from, to, sql, replacements, formattable }, tokens };
}

export function containsSqlSelection(
  fragment: PythonSqlFragment,
  { from, to }: { from: number; to: number },
) {
  return (
    from >= fragment.from &&
    to <= fragment.to &&
    !fragment.replacements.some(
      (hole) =>
        (from > hole.from && from < hole.to) ||
        (to > hole.from && to < hole.to) ||
        (!hole.closed && to === hole.to),
    )
  );
}
