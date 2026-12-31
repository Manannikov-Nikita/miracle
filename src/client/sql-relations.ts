import type { Engine, SchemaTable } from "../shared/types";
import { clickhouseKeywords } from "./clickhouse-completion";
import { resolveRelationTables } from "./sql-relation-tables";
import {
  sqlProjection,
  sqlScopeClauses,
  sqlScopeListItems,
  sqlStructure,
  type SqlContextToken as Token,
  type SqlQueryScope as Scope,
} from "./sql-completion-context";

const isName = (token?: Token) =>
  token?.kind === "word" || token?.kind === "quoted";
const isWord = (token: Token | undefined, word: string) =>
  token?.kind === "word" && token.text.toUpperCase() === word;
const nameOf = (text: string) =>
  /^["`]/.test(text)
    ? text.slice(1, -1).replace(/""/g, '"').replace(/``/g, "`")
    : text;
const endsSource = new Set(
  "AS FROM JOIN INNER LEFT RIGHT FULL OUTER CROSS NATURAL ON USING SELECT WHERE GROUP HAVING ORDER LIMIT OFFSET FETCH UNION INTERSECT EXCEPT WINDOW WITH TABLESAMPLE FOR".split(
    " ",
  ),
);
const clickhouseSourceWords = new Set(
  clickhouseKeywords.flatMap((phrase) => phrase.split(" ")),
);

export interface SqlRelation {
  path: string[];
  start: number;
  end: number;
  alias?: string;
  aliasToken?: Token;
  names: Token[];
  scope: Scope;
  output?: RelationOutput;
}

type Structure = ReturnType<typeof sqlStructure>;

interface RelationOutput {
  scope?: Scope;
  columns: string[];
  references?: Map<number, string[]>;
  stars: string[][];
  incomplete?: boolean;
}

function queryOutput(
  structure: Structure,
  opening: number,
  close: number,
  scopeAt: Map<number, Scope>,
) {
  const { tokens, clean } = structure;
  let scope: Scope | undefined;
  for (let i = opening + 1; i < close; i++) {
    if (tokens[i].depth === tokens[opening].depth + 1 && scopeAt.has(i)) {
      scope = scopeAt.get(i);
      break;
    }
  }
  const output: RelationOutput = { scope, columns: [], stars: [] };
  if (!scope) return output;
  const end = sqlScopeClauses(tokens, scope)[1]?.start ?? scope.end;
  const modifier = tokens[scope.index + 1];
  const start =
    isWord(modifier, "DISTINCT") || isWord(modifier, "ALL")
      ? modifier.end
      : tokens[scope.index].end;
  for (const item of sqlScopeListItems(
    tokens.slice(scope.index, close),
    start,
    end,
    scope.depth,
    true,
  )) {
    if (
      item.at(-1)?.text === "*" &&
      item.every(
        (token, i) =>
          i === item.length - 1 ||
          (i % 2 === 0 ? isName(token) : token.text === "."),
      )
    ) {
      output.stars.push(
        item
          .filter((token) => isName(token))
          .map((token) => nameOf(token.text)),
      );
      continue;
    }
    const projection = sqlProjection(item, clean, scope.depth);
    const name = projection?.alias
      ? nameOf(projection.alias)
      : projection?.reference?.name;
    if (name && !projection?.alias && projection?.reference) {
      const { qualifier } = projection.reference;
      if (qualifier.length || name.includes(".")) {
        output.references ??= new Map();
        output.references.set(output.columns.length, [...qualifier, name]);
      }
    }
    if (name) output.columns.push(name);
    else output.incomplete = true;
  }
  return output;
}

const nameKey = (name: string, engine?: Engine) =>
  engine === "clickhouse" ? name : name.toLowerCase();

function cteOutputs(
  structure: Structure,
  closing: Map<number, number>,
  scopeAt: Map<number, Scope>,
  engine?: Engine,
) {
  const { tokens } = structure;
  const ctes = new Map<
    string,
    { start: number; end: number; output: RelationOutput }[]
  >();
  // Walking backwards gives each WITH the end of its statement or enclosing
  // parentheses without rescanning the rest of a multi-statement document.
  let statementEnd = Infinity;
  const ends = new Map<number, number>();
  for (let index = tokens.length - 1; index >= 0; index--) {
    const token = tokens[index];
    if (token.text === ";") {
      statementEnd = token.start;
      ends.clear();
    }
    if (token.text === ")") ends.set(token.depth + 1, token.start);
    if (!isWord(token, "WITH")) continue;
    const end = ends.get(token.depth) ?? statementEnd;
    let next = index + 1;
    if (isWord(tokens[next], "RECURSIVE")) next++;
    while (isName(tokens[next])) {
      const name = nameKey(nameOf(tokens[next++].text), engine);
      let columns: string[] | undefined;
      if (tokens[next]?.text === "(" && closing.has(next)) {
        const close = closing.get(next)!;
        columns = tokens
          .slice(next + 1, close)
          .filter((part) => isName(part))
          .map((part) => nameOf(part.text));
        next = close + 1;
      }
      if (!isWord(tokens[next++], "AS") || tokens[next]?.text !== "(") break;
      const close = closing.get(next);
      if (close === undefined) break;
      const output = columns
        ? { columns, stars: [] }
        : queryOutput(structure, next, close, scopeAt);
      if (!ctes.has(name)) ctes.set(name, []);
      ctes.get(name)!.push({ start: tokens[close].end, end, output });
      next = close + 1;
      if (tokens[next++]?.text !== ",") break;
    }
  }
  return ctes;
}

export function sqlRelations(
  structure: Structure,
  engine?: Engine,
  withOutputs = true,
) {
  const { tokens, scopes } = structure;
  const closing = new Map<number, number>();
  const opens: number[] = [];
  const active: Scope[] = [];
  const scopeAt = new Map(scopes.map((scope) => [scope.index, scope]));
  const indices = new Map(scopes.map((scope) => [scope, [] as number[]]));
  for (const [index, token] of tokens.entries()) {
    if (token.text === "(") opens.push(index);
    if (token.text === ")" && opens.length) closing.set(opens.pop()!, index);
    while (active.length && active.at(-1)!.end <= token.start) active.pop();
    const next = scopeAt.get(index);
    if (next) active.push(next);
    const scope = active.at(-1);
    if (scope && token.depth === scope.depth) indices.get(scope)!.push(index);
  }
  const ctes = withOutputs
    ? cteOutputs(structure, closing, scopeAt, engine)
    : undefined;
  const isSourceWord = (token: Token) =>
    token.kind === "word" &&
    (endsSource.has(token.text.toUpperCase()) ||
      (engine === "clickhouse" &&
        clickhouseSourceWords.has(token.text.toUpperCase())));
  const result: SqlRelation[] = [];
  for (const [scope, direct] of indices) {
    const clauses = sqlScopeClauses(
      direct.map((i) => tokens[i]),
      { ...scope, index: 0 },
    );
    const boundaries = new Map(
      clauses.map((clause) => [clause.start, clause.name]),
    );
    let inSources = false;
    for (const i of direct) {
      const introducer = tokens[i];
      if (boundaries.has(introducer.start)) {
        const clause = boundaries.get(introducer.start);
        inSources = clause === "from" || clause === "join";
        if (!inSources) continue;
      } else if (!inSources || introducer.text !== ",") continue;

      let next = i + 1;
      if (isWord(tokens[next], "LATERAL")) next++;
      const first = tokens[next];
      if (!first) continue;
      const names: Token[] = [];
      let output: RelationOutput | undefined;
      if (first.text === "(") {
        const close = closing.get(next);
        if (close === undefined) continue;
        if (withOutputs) output = queryOutput(structure, next, close, scopeAt);
        next = close + 1;
      } else {
        if (!isName(first) || isSourceWord(first)) continue;
        names.push(tokens[next++]);
        while (tokens[next]?.text === "." && isName(tokens[next + 1])) {
          names.push(tokens[next + 1]);
          next += 2;
        }
        if (tokens[next]?.text === "(") {
          const close = closing.get(next);
          if (close === undefined) continue;
          next = close + 1;
          output = { columns: [], stars: [] };
        } else if (names.length === 1) {
          const name = nameOf(first.text);
          output = ctes
            ?.get(nameKey(name, engine))
            ?.find(
              (cte) => cte.start <= first.start && first.start < cte.end,
            )?.output;
        }
      }
      if (isWord(tokens[next], "AS")) next++;
      const aliasToken =
        isName(tokens[next]) && !isSourceWord(tokens[next])
          ? tokens[next]
          : undefined;
      if (names.length || aliasToken)
        result.push({
          scope,
          path: names.map((token) => nameOf(token.text)),
          start: first.start,
          end: names.at(-1)?.end ?? tokens[next - 1].end,
          alias: aliasToken && nameOf(aliasToken.text),
          aliasToken,
          names,
          output,
        });
    }
  }
  return result.sort((a, b) => a.start - b.start);
}

/** Nearest query first, so a correlated reference can fall back to an outer binding. */
export function sqlRelationScopes(scopes: Scope[], cursor: number) {
  return scopes
    .filter((scope) => scope.start <= cursor && cursor <= scope.end)
    .reverse();
}

/** Index the legal suffixes once (catalog.schema.table, schema.table, table). */
export function sqlRelationResolver(relations: SqlRelation[], engine?: Engine) {
  const lookup = new Map<Scope, Map<string, SqlRelation>>();
  const key = (parts: string[]) =>
    JSON.stringify(parts.map((part) => nameKey(part, engine)));
  for (const relation of relations) {
    const scoped = lookup.get(relation.scope) ?? new Map<string, SqlRelation>();
    lookup.set(relation.scope, scoped);
    const path = relation.alias ? [relation.alias] : relation.path;
    for (let length = 1; length <= Math.min(3, path.length); length++) {
      const suffix = key(path.slice(-length));
      if (!scoped.has(suffix)) scoped.set(suffix, relation);
    }
  }
  return (scopes: Scope[], parts: string[]) => {
    const qualifier = key(parts);
    for (const scope of scopes) {
      const found = lookup.get(scope)?.get(qualifier);
      if (found) return found;
    }
  };
}

export interface SqlRelationHighlight {
  start: number;
  end: number;
  relationIndex: number;
}

export function sqlRelationHighlights(
  sql: string,
  engine?: Engine,
  metadata?: { tables: SchemaTable[]; database?: string },
): SqlRelationHighlight[] {
  const structure = sqlStructure(sql, engine);
  const { tokens, scopes } = structure;
  // Keep the inexpensive qualifier pass on large/generated scripts, as in validateSql.
  const nested =
    engine === "clickhouse" &&
    metadata?.tables.length &&
    sql.length <= 200_000 &&
    tokens.length <= 25_000 &&
    scopes.length <= 100 &&
    sql.includes(".");
  const relations = sqlRelations(structure, engine, !!nested);
  if (!relations.length) return [];
  const resolve = sqlRelationResolver(relations, engine);
  let lookup: ReturnType<typeof resolveRelationTables> | undefined;
  const relationIndex = new Map(
    relations.map((relation, index) => [relation, index]),
  );
  const active: Scope[] = [];
  const scopeAt = new Map(scopes.map((scope) => [scope.index, scope]));
  const highlights = new Map<number, SqlRelationHighlight>();
  const add = ({ start, end }: Token, relationIndex: number) =>
    highlights.set(start, { start, end, relationIndex });
  relations.forEach((relation, index) => {
    relation.names.forEach((token) => add(token, index));
    if (relation.aliasToken) add(relation.aliasToken, index);
  });
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    while (active.length && active.at(-1)!.end <= token.start) active.pop();
    const scope = scopeAt.get(i);
    if (scope) active.push(scope);
    if (
      !isName(token) ||
      highlights.has(token.start) ||
      tokens[i - 1]?.text === "."
    )
      continue;
    const names: Token[] = [];
    let next = i;
    while (isName(tokens[next]) && tokens[next + 1]?.text === ".") {
      names.push(tokens[next]);
      next += 2;
    }
    const quotedField =
      nested &&
      tokens[next]?.kind === "quoted" &&
      tokens[next].text.includes(".");
    if (!names.length && !quotedField) continue;
    const visible = [...active].reverse();
    let source: SqlRelation | undefined;
    let prefix = 0;
    for (let length = Math.min(3, names.length); length; length--) {
      const qualifier = names.slice(0, length);
      const binding = resolve(
        visible,
        qualifier.map((part) => nameOf(part.text)),
      );
      if (binding) {
        source = binding;
        prefix = length;
        const index = relationIndex.get(binding)!;
        qualifier.forEach((part) => add(part, index));
        break;
      }
    }
    if (nested && metadata && visible.length && isName(tokens[next])) {
      lookup ??= resolveRelationTables(
        relations,
        metadata.tables,
        { engine, database: metadata.database },
        resolve,
        () => true,
      );
      // When a single qualifier is also the Nested name (FROM orders AS props),
      // ClickHouse can bind props.items to the full dotted column.
      const start = names.length === 1 && !quotedField ? 0 : prefix;
      const field = [...names.slice(start), tokens[next]];
      const name = field.map((part) => nameOf(part.text)).join(".");
      const owner = lookup.nestedFields(visible[0], source).get(name)?.relation;
      if (owner) field.forEach((part) => add(part, relationIndex.get(owner)!));
    }
    if (next > i) i = next - 1;
  }
  return [...highlights.values()].sort((a, b) => a.start - b.start);
}
