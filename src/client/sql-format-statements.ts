import type { Engine } from "../shared/types";
import type { SqlContextToken as Token } from "./sql-completion-context";
import {
  applySqlEdits,
  tokenizeFormatSql,
  type SqlEdit,
} from "./sql-format-tokens";
import {
  AUTO_SQL_RULER_COLUMN,
  defaultSqlFormat,
  type SqlFormatPreferences,
} from "./sql-format-preferences";
import { displayWidth, indentation } from "./sql-format-width";

type Item = { start: number; end: number };
type Options = SqlFormatPreferences;

// Each edit changes only the whitespace preceding a token. Keep the formatter's
// layout for statements containing comments rather than moving a comment onto
// another column or accidentally extending a line comment over live SQL.
function statement(sql: string, tokens: Token[], o: Options) {
  const limit = o.maxLineLength || AUTO_SQL_RULER_COLUMN;
  const unit = o.indent === "tab" ? "\t" : " ".repeat(o.indent);
  const width = (s: string) => displayWidth(s, o.tabSize);
  const indent = (n: number) => indentation(n, unit, o.tabSize);
  const word = (i: number) =>
    tokens[i]?.kind === "word" ? tokens[i].text.toUpperCase() : "";
  const before = tokens.map((t, i) =>
    i ? sql.slice(tokens[i - 1].end, t.start) : "",
  );
  const end = tokens.length - Number(tokens.at(-1)?.text === ";");
  const find = (start: number, pattern: RegExp) =>
    tokens.findIndex((t, i) => i >= start && !t.depth && pattern.test(word(i)));
  const render = (start: number, stop: number) => {
    let result = "";
    for (let i = start; i < stop; i++)
      result += (i === start ? "" : before[i]) + tokens[i].text;
    return result;
  };
  function column(i: number) {
    let start = i;
    while (start && !before[start].includes("\n")) start--;
    const gap = before[start];
    return width(
      gap.slice(gap.lastIndexOf("\n") + 1) +
        render(start, i) +
        (start === i ? "" : before[i]),
    );
  }
  function list(start: number, stop: number, depth: number) {
    const result: Item[] = [];
    for (let i = start; i < stop; i++) {
      if (tokens[i].depth !== depth || tokens[i].text !== ",") continue;
      if (start === i) return [];
      result.push({ start, end: i });
      start = i + 1;
    }
    if (start < stop) result.push({ start, end: stop });
    return result;
  }
  function fitsLine(i: number) {
    let stop = i + 1;
    while (stop < tokens.length && !before[stop].includes("\n")) stop++;
    return column(i) + width(render(i, stop)) <= limit;
  }
  function place(i: number, mode: Options["insertBody"]) {
    if (mode === "default" || i <= 0 || i >= end) return;
    before[i] = " ";
    if (mode === "newLine" || !fitsLine(i)) before[i] = "\n" + unit;
  }
  function placeClosing(
    open: number,
    close: number,
    mode: Options["ddlClosing"],
  ) {
    if (mode === "sameLine") before[close] = "";
    if (mode === "newLine") {
      let first = open;
      while (first && !before[first].includes("\n")) first--;
      before[close] = "\n" + indent(column(first));
    }
    if (mode === "underOpening") before[close] = "\n" + indent(column(open));
  }

  // Align a single column of a vertical list, skipping padding when it would
  // push any row beyond the margin. Includes the original trailing punctuation.
  function align(indices: number[]) {
    const positions = indices.filter((i) => i > 0 && !before[i].includes("\n"));
    if (positions.length < 2) return;
    const columns: number[] = [];
    const suffixes: number[] = [];
    for (const [k, i] of positions.entries()) {
      let stop = i + 1;
      while (stop < tokens.length && !before[stop].includes("\n")) stop++;
      if (k + 1 < positions.length && stop > positions[k + 1]) return;
      columns.push(column(i));
      suffixes.push(width(render(i, stop)));
    }
    const max = columns.reduce((a, b) => Math.max(a, b));
    if (suffixes.some((length) => max + length > limit)) return;
    positions.forEach((i, k) => (before[i] += " ".repeat(max - columns[k])));
  }

  function wrap(
    items: Item[],
    mode: Options["ddlWrap"],
    base: string,
    parens: boolean,
    spaces = false,
  ) {
    if (mode === "default" || !items.length) return;
    const first = items[0].start;
    // DuckDB permits a trailing comma. The closing bracket follows it.
    const last = items[items.length - 1].end;
    const trailing = parens && tokens[last]?.text === ",";
    const close = trailing ? last + 1 : last;
    const inline = spaces
      ? " "
      : parens && before[first].includes("\n")
        ? ""
        : before[first];
    before[first] = inline;
    const lengths = items.map(({ start, end }) => {
      const source = render(start, end);
      return source.includes("\n") ? Infinity : width(source);
    });
    const tail = tokens[parens ? close + 1 : close]?.text;
    const suffix =
      (parens ? 1 + width(inline) : 0) +
      Number(trailing) +
      Number(tail === "," || tail === ";");
    let used = column(first);
    const fits =
      used + lengths.reduce((n, size) => n + size + 2, -2) + suffix <= limit;
    const chop = mode === "chop" || (mode === "ifLong" && !fits);
    const padding = parens ? base + unit : base;
    const next = "\n" + padding;
    if (parens) {
      before[first] = fits && !chop ? inline : next;
      before[close] = fits && !chop ? inline : "\n" + base;
      used = column(first);
    }
    for (const [k, item] of items.entries()) {
      const tail = k + 1 === items.length ? suffix : 1;
      if (k) {
        const split = chop || used + 1 + lengths[k] + tail > limit;
        before[item.start] = split ? next : " ";
        used = split ? width(padding) : used + 1;
      }
      used += lengths[k] + 1;
    }
  }

  function createTable() {
    const open = tokens.findIndex((t) => !t.depth && t.text === "(");
    const as = find(1, /^AS$/);
    if (open < 1 || (as >= 0 && as < open)) return;
    const close = tokens.findIndex((t) => !t.depth && t.text === ")");
    if (close <= open) return;
    const items = list(open + 1, close, 1);
    if (o.ddlOpening === "newLine") before[open] = "\n";
    if (o.ddlOpening === "sameLine") before[open] = " ";
    const expand =
      o.ddlAlignTypes ||
      o.ddlAlignNulls ||
      o.ddlAlignDefaults ||
      o.wrapConstraints;
    const mode = o.ddlWrap === "default" && expand ? "chop" : o.ddlWrap;
    wrap(items, mode, "", true);
    placeClosing(open, close, o.ddlClosing);
    const constraint = /^(CONSTRAINT|PRIMARY|UNIQUE|CHECK|FOREIGN|REFERENCES)$/;
    const types: number[] = [],
      defaults: number[] = [],
      nulls: number[] = [];
    for (const { start, end } of items) {
      if (constraint.test(word(start))) {
        if (o.wrapConstraints) before[start] = "\n" + unit;
        continue;
      }
      if (start + 1 < end) types.push(start + 1);
      for (let i = start + 2; i < end; i++) {
        if (tokens[i].depth !== 1) continue;
        if (word(i) === "DEFAULT") defaults.push(i);
        if (word(i) === "NULL" && word(i - 1) !== "DEFAULT")
          nulls.push(word(i - 1) === "NOT" ? i - 1 : i);
        if (
          o.wrapConstraints &&
          constraint.test(word(i)) &&
          word(i - 2) !== "CONSTRAINT"
        )
          before[i] = "\n" + unit + unit;
      }
    }
    if (o.ddlAlignTypes) align(types);
    if (o.ddlAlignNulls) align(nulls);
    if (o.ddlAlignDefaults) align(defaults);
  }

  function insert() {
    function spaceInside(open: number, close: number) {
      if (!o.insertSpaces || open + 1 === close) return;
      if (!before[open + 1].includes("\n")) before[open + 1] = " ";
      if (!before[close].includes("\n")) before[close] = " ";
    }
    const into = find(1, /^INTO$/);
    const values = find(1, /^(VALUES|SELECT|WITH)$/);
    if (into > 0) {
      if (o.wrapInto) before[into] = "\n";
      const open = tokens.findIndex((t) => !t.depth && t.text === "(");
      const close = tokens.findIndex((t) => !t.depth && t.text === ")");
      const columns =
        open > into &&
        close > open &&
        (values < 0 || close < values) &&
        !/^(SELECT|WITH|FROM|VALUES)$/.test(word(open + 1));
      if (columns) {
        if (o.insertOpening === "newLine") before[open] = "\n";
        if (o.insertOpening === "sameLine") before[open] = " ";
        spaceInside(open, close);
      }
      place(into + 1, o.insertBody);
      if (columns) {
        const base = before[into + 1].includes("\n") ? unit : "";
        if (o.insertOpening === "newLine") before[open] = "\n" + base;
        wrap(
          list(open + 1, close, 1),
          o.insertWrap,
          base,
          true,
          o.insertSpaces,
        );
        placeClosing(open, close, o.insertClosing);
        spaceInside(open, close);
      }
    }
    if (word(values) !== "VALUES") return;
    const rows: { open: number; close: number; items: Item[] }[] = [];
    for (let i = values + 1; i < end && tokens[i].text === "(";) {
      const open = i++;
      while (i < end && tokens[i].depth > 0) i++;
      if (tokens[i]?.text !== ")" || i <= open + 1) return;
      const items = list(open + 1, i, 1);
      if (!items.length) return;
      rows.push({ open, close: i, items });
      spaceInside(open, i);
      if (tokens[++i]?.text !== ",") break;
      i++;
    }
    if (!rows.length) return;
    place(values + 1, o.valuesBody);
    const base = indent(column(values + 1));
    for (const [k, { open, close, items }] of rows.entries()) {
      if (
        k &&
        (o.alignValues ||
          o.valuesBody !== "default" ||
          o.insertWrap !== "default" ||
          o.insertClosing === "newLine" ||
          o.insertClosing === "underOpening")
      )
        before[open] = "\n" + base;
      wrap(items, o.insertWrap, base, true, o.insertSpaces);
      placeClosing(open, close, o.insertClosing);
      spaceInside(open, close);
    }
    if (rows.length < 2) return;
    if (!o.collapseValues && !o.alignValues) return;
    const parts = rows.map(({ open, close }) => render(open, close + 1));
    // Leave expanded rows alone. Limiting alignment to single lines within
    // the margin also bounds the work for very wide bulk inserts.
    if (parts.some((part) => part.includes("\n") || width(base + part) > limit))
      return;
    if (
      o.collapseValues &&
      width(base + parts.join(", ")) + Number(end < tokens.length) <= limit
    ) {
      for (const row of rows.slice(1)) before[row.open] = " ";
      return;
    }
    if (
      o.alignValues &&
      rows.every((row) => row.items.length === rows[0].items.length)
    )
      for (let i = 1; i < rows[0].items.length; i++)
        align(rows.map((row) => row.items[i].start));
  }

  if (word(0) === "CREATE") {
    const kind = find(1, /^(TABLE|VIEW|FUNCTION|SCHEMA|INDEX|TYPE|DATABASE)$/);
    if (word(kind) === "TABLE") createTable();
    if (word(kind) === "VIEW") {
      const as = find(kind + 1, /^AS$/);
      if (as > 0 && o.wrapViewAs) before[as] = "\n";
      if (
        as > 0 &&
        as + 1 < end &&
        (o.indentViewQuery || o.viewBody !== "default")
      ) {
        const base = before[as + 1].includes("\n")
          ? before[as + 1].split("\n").pop()!
          : "";
        before[as + 1] = " ";
        const inline = o.viewBody === "fit" && fitsLine(as + 1);
        const padding = !inline && o.indentViewQuery ? unit : "";
        if (!inline) before[as + 1] = "\n" + padding;
        for (let i = as + 2; i < end; i++)
          if (before[i].includes("\n")) {
            const start = before[i].lastIndexOf("\n") + 1;
            const relative = before[i].startsWith(base, start)
              ? start + base.length
              : start;
            before[i] =
              before[i].slice(0, start) + padding + before[i].slice(relative);
          }
      }
    }
  } else if (word(0) === "ALTER" && o.wrapAlter) {
    const first = find(2, /^(ADD|DROP|ALTER|MODIFY|RENAME|SET|ATTACH|DETACH)$/);
    if (first >= 0)
      for (const { start } of list(first, end, 0)) before[start] = "\n" + unit;
  } else if (word(0) === "INSERT") {
    insert();
  } else if (word(0) === "UPDATE") {
    const set = find(1, /^SET$/);
    if (set > 0 && set + 1 < end) {
      const stop = find(set + 1, /^(WHERE|FROM|RETURNING|LIMIT|ORDER)$/);
      const items = list(set + 1, stop < 0 ? end : stop, 0);
      place(set + 1, o.updateBody);
      const base = indent(column(set + 1));
      const mode =
        o.updateWrap === "default" && o.alignSet ? "chop" : o.updateWrap;
      if (mode === "default" && o.updateBody !== "default")
        for (const { start } of items.slice(1))
          if (before[start].includes("\n")) before[start] = "\n" + base;
      wrap(items, mode, base, false);
      if (o.alignSet)
        align(
          items.map(({ start, end }) => {
            for (let i = start; i < end; i++)
              if (!tokens[i].depth && tokens[i].text === "=") return i;
            return -1;
          }),
        );
    }
  }
  return render(0, tokens.length);
}

export function formatSqlStatements(sql: string, engine: Engine, o: Options) {
  if (!/\b(?:create|alter|insert|update)\b/i.test(sql)) return sql;
  const enabled = new Set<string>();
  const changed = (...keys: (keyof Options)[]) =>
    keys.some((key) => o[key] !== defaultSqlFormat[key]);
  if (
    changed(
      "ddlWrap",
      "ddlOpening",
      "ddlClosing",
      "ddlAlignTypes",
      "ddlAlignDefaults",
      "ddlAlignNulls",
      "wrapConstraints",
      "wrapViewAs",
      "viewBody",
      "indentViewQuery",
    )
  )
    enabled.add("CREATE");
  if (o.wrapAlter) enabled.add("ALTER");
  if (
    changed(
      "insertWrap",
      "insertOpening",
      "insertClosing",
      "insertSpaces",
      "insertBody",
      "valuesBody",
      "wrapInto",
      "alignValues",
      "collapseValues",
    )
  )
    enabled.add("INSERT");
  if (changed("updateBody", "updateWrap", "alignSet")) enabled.add("UPDATE");
  if (!enabled.size) return sql;
  const { tokens, clean, complete } = tokenizeFormatSql(sql, engine);
  if (!complete) return sql;
  const edits: SqlEdit[] = [];
  let start = 0;
  for (const [i, token] of tokens.entries()) {
    if (i !== tokens.length - 1 && (token.depth || token.text !== ";"))
      continue;
    if (/^WITH$/i.test(tokens[start].text)) {
      while (
        start < i &&
        (tokens[start].depth ||
          !/^(?:SELECT|UPDATE|INSERT|DELETE|MERGE|FROM|VALUES)$/i.test(
            tokens[start].text,
          ))
      )
        start++;
    }
    const first = tokens[start];
    if (
      first.kind === "word" &&
      enabled.has(first.text.toUpperCase()) &&
      sql.slice(first.start, token.end) === clean.slice(first.start, token.end)
    ) {
      edits.push({
        start: first.start,
        end: token.end,
        text: statement(sql, tokens.slice(start, i + 1), o),
      });
    }
    start = i + 1;
  }
  return applySqlEdits(sql, edits);
}
