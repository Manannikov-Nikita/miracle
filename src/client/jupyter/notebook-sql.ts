import type {
  CompletionContext,
  CompletionResult,
} from "@codemirror/autocomplete";
import { syntaxTree } from "@codemirror/language";
import {
  Facet,
  StateField,
  type EditorState,
  type Range,
} from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";
import type { Connection } from "../../shared/types";
import type { MetadataStore } from "../metadata-store";
import { sqlCompletionInput, sqlSuggestions } from "../sql-completion";
import type { SqlContextToken } from "../sql-completion-context";
import {
  containsSqlSelection,
  readPythonSql,
  type PythonSqlFragment,
} from "../python-sql";
import { clickhouseSqlLanguage } from "../sql-highlighting";

export interface NotebookSqlSource {
  connection: Pick<
    Connection,
    "id" | "engine" | "database" | "catalog" | "schema"
  >;
  metadata: Pick<MetadataStore, "getTables" | "getSnapshot">;
}

export const notebookSqlSource = Facet.define<
  NotebookSqlSource | undefined,
  NotebookSqlSource | undefined
>({
  combine: (values) => values[0],
});

const keywords = new Set<string>([
  ...clickhouseSqlLanguage.keywords,
  ...clickhouseSqlLanguage.operators,
]);

function tokenClass(token: SqlContextToken, next?: SqlContextToken) {
  if (token.kind === "string") return "tok-string";
  if (token.kind === "number") return "tok-number";
  if (token.kind === "word") {
    if (keywords.has(token.text.toUpperCase())) return "tok-keyword";
    if (next?.text === "(") return "tok-definition";
  }
  return "tok-sql-identifier";
}

function readSql(state: EditorState) {
  const engine = state.facet(notebookSqlSource)?.connection.engine;
  const fragments: PythonSqlFragment[] = [];
  const slice = (from: number, to: number) => state.sliceDoc(from, to);
  const marks: Range<Decoration>[] = [];
  syntaxTree(state).iterate({
    enter(cursor) {
      if (cursor.name !== "String" && cursor.name !== "FormatString") return;
      const result = readPythonSql(cursor.node, slice, engine);
      if (!result) return;
      const { fragment, tokens } = result;
      const { sql, from, replacements } = fragment;
      fragments.push(fragment);

      // The SQL lexer skips whitespace and comments. Gaps containing text
      // are comments. Split them and SQL literals around f-string expressions.
      let hole = 0;
      function mark(start: number, end: number, className: string) {
        if (start >= end) return;
        const decoration = Decoration.mark({ class: className });
        let left = from + start;
        const right = from + end;
        while (hole < replacements.length && replacements[hole].from < right) {
          const item = replacements[hole++];
          if (left < item.from) marks.push(decoration.range(left, item.from));
          left = Math.max(left, item.to);
        }
        if (left < right) marks.push(decoration.range(left, right));
      }
      let previous = 0;
      for (const [index, token] of tokens.entries()) {
        if (/\S/.test(sql.slice(previous, token.start)))
          mark(previous, token.start, "tok-comment");
        mark(token.start, token.end, tokenClass(token, tokens[index + 1]));
        previous = token.end;
      }
      if (/\S/.test(sql.slice(previous)))
        mark(previous, sql.length, "tok-comment");
      return false;
    },
  });
  return { fragments, decorations: Decoration.set(marks) };
}

export const notebookSql = StateField.define({
  create: readSql,
  update(value, tr) {
    return tr.docChanged ||
      syntaxTree(tr.state) !== syntaxTree(tr.startState) ||
      tr.state.facet(notebookSqlSource) !==
        tr.startState.facet(notebookSqlSource)
      ? readSql(tr.state)
      : value;
  },
  provide: (field) =>
    EditorView.decorations.from(field, (value) => value.decorations),
});

export function sqlAtCursor({ state, pos }: CompletionContext) {
  return state
    .field(notebookSql)
    .fragments.find((fragment) =>
      containsSqlSelection(fragment, { from: pos, to: pos }),
    );
}

export function selectedSqlFragment(state: EditorState) {
  if (state.readOnly || state.selection.ranges.length !== 1) return;
  return state
    .field(notebookSql)
    .fragments.find(
      (fragment) =>
        fragment.formattable &&
        containsSqlSelection(fragment, state.selection.main),
    );
}

const kinds = {
  keyword: "keyword",
  table: "struct",
  column: "field",
  schema: "module",
  function: "function",
};

export function sqlCompletions(
  context: CompletionContext,
  fragment: PythonSqlFragment,
): CompletionResult | null {
  if (context.state.readOnly) return null;
  const source = context.state.facet(notebookSqlSource);
  const input = sqlCompletionInput(
    fragment.sql,
    context.pos - fragment.from,
    source?.connection.engine,
  );
  if (
    !context.explicit &&
    !input.prefix &&
    !input.quoted &&
    !input.before.endsWith(".")
  )
    return null;
  const from = fragment.from + input.start,
    to = fragment.from + input.end;
  if (fragment.replacements.some((hole) => hole.from < to && hole.to > from))
    return null;
  // A notebook may query an unrelated Python connection. Only reuse metadata
  // already loaded by the workspace, never send its SQL to a database.
  const suggestions = sqlSuggestions(
    input.sql,
    input.before,
    source?.metadata.getTables(source.connection.id) ?? [],
    source?.connection,
    undefined,
    {
      schemas: source?.metadata.getSnapshot(source.connection.id).schemas,
      prefix: input.prefix,
      quotedIdentifier: input.quoted,
      limit: 200,
    },
  );
  if (!suggestions.length) return null;
  return {
    from,
    to,
    filter: false,
    options: suggestions
      .sort((a, b) => (a.sortText ?? "2").localeCompare(b.sortText ?? "2"))
      .map((item) => ({
        label: item.label,
        type: kinds[item.kind],
        apply: item.insertText,
        detail: item.detail ?? "SQL",
      })),
  };
}
