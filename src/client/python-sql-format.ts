import { pythonLanguage } from "@codemirror/lang-python";
import type { SyntaxNode } from "@lezer/common";
import type { Engine } from "../shared/types";
import {
  containsSqlSelection,
  readPythonSql,
  type PythonSqlFragment,
} from "./python-sql";
import { formatSql } from "./sql-files";
import { tokenizeSqlContext } from "./sql-completion-context";
import type { SqlFormatPreferences } from "./sql-format-preferences";

function fragmentAt(source: string, pos: number, engine: Engine) {
  const tree = pythonLanguage.parser.parse(source);
  for (
    let node: SyntaxNode | null = tree.resolve(pos);
    node;
    node = node.parent
  ) {
    if (node.name === "String" || node.name === "FormatString")
      return readPythonSql(node, (a, b) => source.slice(a, b), engine)
        ?.fragment;
  }
}

// str.format fields and driver bindings are ordinary text to the Python
// parser. Look for them only at SQL token boundaries outside comments,
// quoted names and literals. fragment.sql already masks f-string expressions.
function pythonBindings(fragment: PythonSqlFragment, engine: Engine) {
  const { sql, from } = fragment;
  const holes: { from: number; to: number }[] = [...fragment.replacements];
  if (!/[{%:?@$]/.test(sql)) return holes;
  // A format spec can itself reference a width or precision field.
  const field =
    /(?<!\{)\{[\p{L}\p{N}_]*(?:\.[\p{L}\p{N}_]+|\[[^\]\r\n]+\])*(?:![rsa])?(?::(?:[^{}\r\n]|\{[^{}\r\n]*\})*)?\}(?!\})/uy;
  const binding =
    /%(?:%|(?:\([\p{L}\p{N}_.-]+\))?[-+#]*\d*(?:\.\d+)?[diouxXeEfFgGcrsa]\b)|(?<!:)[@:$][\p{L}\p{N}_]+|\?\d+/uy;
  let end = 0;
  for (const token of tokenizeSqlContext(sql, engine).tokens) {
    if (token.start < end || token.kind === "quoted" || token.kind === "string")
      continue;
    const pattern = token.text === "{" ? field : binding;
    pattern.lastIndex = token.start;
    if (!pattern.test(sql)) continue;
    end = pattern.lastIndex;
    holes.push({ from: from + token.start, to: from + end });
  }
  return holes.sort((a, b) => a.from - b.from);
}

// SQL already treats {{name}} as one opaque parameter in every dialect.
// Shield Python expressions before formatting, including the rest of a
// compound identifier such as sales_{year} so no space can split it.
function protectExpressions(
  source: string,
  fragment: PythonSqlFragment,
  engine: Engine,
) {
  const { from, to } = fragment;
  let prefix = "_p";
  while (source.includes("{{" + prefix)) prefix += "_";
  const ranges: { start: number; end: number }[] = [];
  for (const hole of pythonBindings(fragment, engine)) {
    let start = hole.from,
      end = hole.to;
    while (start > from && /[\p{L}\p{N}_]/u.test(source[start - 1])) start--;
    while (end < to && /[\p{L}\p{N}_]/u.test(source[end])) end++;
    const previous = ranges.at(-1);
    if (previous && start <= previous.end)
      previous.end = Math.max(previous.end, end);
    else ranges.push({ start, end });
  }
  let sql = "",
    offset = from;
  for (const [i, { start, end }] of ranges.entries()) {
    sql += source.slice(offset, start) + "{{" + prefix + i + "}}";
    offset = end;
  }
  sql += source.slice(offset, to);
  return {
    sql,
    restore(text: string) {
      if (!ranges.length) return text;
      let next = 0;
      const restored = text.replace(
        new RegExp("{{" + prefix + "(\\d+)}}", "g"),
        (_, id) => {
          const range = ranges[next++];
          if (!range || Number(id) !== next - 1)
            throw new Error("Не удалось сохранить порядок выражений Python.");
          return source.slice(range.start, range.end);
        },
      );
      if (next !== ranges.length)
        throw new Error("Не удалось сохранить выражения Python.");
      return restored;
    },
  };
}

function indentSql(sql: string, engine: Engine, indent: string, eol: string) {
  // An extra indent inside a multiline SQL literal would change its value.
  const { tokens } = tokenizeSqlContext(sql, engine);
  let token = 0;
  return sql.replace(/\r?\n/g, (newline, pos) => {
    while (token < tokens.length && tokens[token].end <= pos) token++;
    if (tokens[token]?.start < pos || sql[pos + newline.length] === "\n")
      return eol;
    return eol + indent;
  });
}

/** Reuse the notebook's parsed fragment. Monaco only parses Python on demand. */
export function formatPythonSql(
  source: string,
  selection: { from: number; to: number },
  engine: Engine,
  preferences: Partial<SqlFormatPreferences>,
  parsed?: PythonSqlFragment,
) {
  if (preferences.disabled) return;
  const fragment = parsed ?? fragmentAt(source, selection.from, engine);
  if (!fragment?.formattable || !containsSqlSelection(fragment, selection))
    return;
  const { sql, restore } = protectExpressions(source, fragment, engine);
  const prefix = sql.match(/^\s*/)![0];
  const suffix = sql.match(/\s*$/)![0];
  const from = fragment.from + prefix.length;
  const to = fragment.to - suffix.length;
  const before = source.slice(from, to);
  const line = source.slice(source.lastIndexOf("\n", from - 1) + 1, from);
  // When SELECT starts on the opening line, its column also includes the
  // Python expression and quotes. Keep tabs at their original tab stops.
  const indent = line.replace(/[^\t ]/g, " ");
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const formatted = formatSql(sql.trim(), engine, preferences);
  const quote = source[fragment.to];
  if (!formatted.trim() || formatted.includes(quote.repeat(3)))
    throw new Error("Не удалось сохранить границы строки Python.");
  let insert = restore(indentSql(formatted, engine, indent, eol));
  // A quoted SQL identifier may otherwise merge with the closing delimiter.
  if (!suffix && insert.endsWith(quote)) insert += " ";
  if (insert === before) return;

  // Keep the caret on the same word when only case and whitespace change.
  function mapPosition(pos: number) {
    if (pos <= from) return pos;
    if (pos >= to) return pos + insert.length - before.length;
    let remaining = before.slice(0, pos - from).replace(/\s/g, "").length;
    let i = 0;
    while (i < insert.length && remaining) {
      if (!/\s/.test(insert[i])) remaining--;
      i++;
    }
    if (/\s/.test(before[pos - from - 1]))
      while (i < insert.length && /\s/.test(insert[i])) i++;
    return from + i;
  }
  return {
    from,
    to,
    insert,
    anchor: mapPosition(selection.from),
    head: mapPosition(selection.to),
  };
}
