import type { Engine } from "../shared/types";
import {
  AUTO_SQL_RULER_COLUMN,
  type SqlFormatPreferences,
} from "./sql-format-preferences";
import {
  applySqlEdits,
  tokenizeFormatSql,
  type SqlEdit,
} from "./sql-format-tokens";
import { displayWidth, indentation } from "./sql-format-width";

type InList = {
  start: number;
  end: number;
  values: string[];
  breaks: Set<number>;
  leading: number;
};

// Match by IN occurrence, since quoting names and inserting AS can shift
// token indices. Only take complete values separated at the outermost depth.
function inLists(sql: string, engine: Engine) {
  const { tokens, clean, complete } = tokenizeFormatSql(sql, engine);
  const lists = new Map<number, InList>();
  if (!complete) return lists;
  let occurrence = 0;
  let list: InList | undefined;
  let depth = 0;
  let first = 0;
  for (const [i, token] of tokens.entries()) {
    if (token.text === "(" && /^IN$/i.test(tokens[i - 1]?.text)) {
      occurrence++;
      list = {
        start: token.end,
        end: token.end,
        values: [],
        breaks: new Set(),
        leading: 0,
      };
      depth = token.depth;
      first = i + 1;
      continue;
    }
    if (!list) continue;
    if (
      token.kind === "word" &&
      /^(?:SELECT|WITH|VALUES|FROM)$/i.test(token.text)
    ) {
      list = undefined;
      continue;
    }
    const close = token.text === ")" && token.depth === depth;
    if (!close && !(token.text === "," && token.depth === depth + 1)) continue;
    if (first >= i) {
      list = undefined;
      continue;
    }
    list.values.push(sql.slice(tokens[first].start, tokens[i - 1].end));
    if (close) {
      list.end = token.start;
      if (
        list.values.length > 1 &&
        sql.slice(list.start, list.end) === clean.slice(list.start, list.end)
      )
        lists.set(occurrence, list);
      list = undefined;
    } else {
      first = i + 1;
      const before = sql.slice(tokens[i - 1].end, token.start).includes("\n");
      if (before) list.leading++;
      if (before || sql.slice(token.end, tokens[first]?.start).includes("\n"))
        list.breaks.add(list.values.length);
    }
  }
  return lists;
}

export function wrapInLists(
  sql: string,
  original: string,
  engine: Engine,
  o: SqlFormatPreferences,
) {
  const mode = o.inListWrap;
  const source =
    mode === "preserve" || o.commaPosition === "auto"
      ? inLists(original, engine)
      : undefined;
  const limit = o.maxLineLength || AUTO_SQL_RULER_COLUMN;
  const max = typeof mode === "number" ? mode : mode === "chop" ? 1 : Infinity;
  const unit = o.indent === "tab" ? "\t" : " ".repeat(o.indent);
  const width = (text: string) => displayWidth(text, o.tabSize);
  const edits: SqlEdit[] = [];
  for (const [occurrence, { start, end, values }] of inLists(sql, engine)) {
    if (values.some((value) => value.includes("\n"))) continue;
    const input = source?.get(occurrence);
    // Vertical lists are also the output of the previous formatter. Repack
    // those unless preserving every break was explicitly requested.
    const preserve =
      mode === "preserve" &&
      input?.values.length === values.length &&
      (o.keepLineBreaks || input.breaks.size < values.length - 1)
        ? input.breaks
        : undefined;
    const prefix = sql.slice(sql.lastIndexOf("\n", start - 1) + 1, start);
    const newline = sql.indexOf("\n", end);
    const tail = sql.slice(end, newline === -1 ? undefined : newline);
    const multiline = o.keepLineBreaks && sql.slice(start, end).includes("\n");
    if (
      !multiline &&
      !preserve?.size &&
      values.length <= max &&
      values.length * 3 <= limit
    ) {
      const pad = o.spaceInsideParens ? " " : "";
      const text = pad + values.join(", ") + pad;
      if (width(prefix + text + tail) <= limit) {
        edits.push({ start, end, text });
        continue;
      }
    }

    const base = prefix.match(/^[ \t]*/)?.[0] ?? "";
    const indent = base + unit;
    const leading =
      o.commaPosition === "before" ||
      (o.commaPosition === "auto" &&
        input &&
        input.leading * 2 > input.breaks.size);
    const next = leading
      ? indentation(Math.max(0, width(indent) - 2), unit, o.tabSize) + ", "
      : indent;
    const lines: string[] = [];
    let line = indent,
      count = 0;
    for (const [i, value] of values.entries()) {
      const comma = leading || i === values.length - 1 ? "" : ",";
      if (
        count &&
        (count >= max ||
          preserve?.has(i) ||
          width(line + ", " + value + comma) > limit)
      ) {
        lines.push(line + (leading ? "" : ","));
        line = next;
        count = 0;
      }
      line += (count ? ", " : "") + value;
      count++;
    }
    lines.push(line);
    edits.push({ start, end, text: "\n" + lines.join("\n") + "\n" + base });
  }
  return applySqlEdits(sql, edits);
}
