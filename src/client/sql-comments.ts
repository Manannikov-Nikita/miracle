import type * as Monaco from "monaco-editor/editor/editor.api.js";
import type { Engine } from "../shared/types";
import { tokenizeSqlContext } from "./sql-completion-context";
import type { SqlCommentStyle } from "./sql-editor-preferences";

type Span = { start: number; end: number };
type Edit = Span & { text: string };

export function sqlCommentShortcut(
  event: Pick<
    KeyboardEvent,
    "ctrlKey" | "metaKey" | "altKey" | "key" | "code" | "isComposing"
  >,
  preferred: SqlCommentStyle,
): SqlCommentStyle | undefined {
  // '?' can be Shift+Slash or a different key in a non-US layout.
  if (
    event.isComposing ||
    event.metaKey === event.ctrlKey ||
    (event.code !== "Slash" && event.key !== "/" && event.key !== "?")
  )
    return;
  return event.altKey ? (preferred === "block" ? "line" : "block") : preferred;
}

function linesOf(sql: string, range: Span): Span {
  const start =
    range.start === 0 ? 0 : sql.lastIndexOf("\n", range.start - 1) + 1;
  // A selection ending in column one doesn't include the following line.
  const newline = sql.indexOf("\n", Math.max(range.start, range.end - 1));
  const end =
    newline < 0 ? sql.length : newline - Number(sql[newline - 1] === "\r");
  return { start, end };
}

function trimSpan(sql: string, { start, end }: Span): Span {
  while (start < end && /\s/.test(sql[start])) start++;
  while (start < end && /\s/.test(sql[end - 1])) end--;
  return { start, end };
}

function lineEdits(sql: string, span: Span): Edit[] {
  const starts: number[] = [];
  let pos = span.start;
  for (const line of sql.slice(span.start, span.end).split("\n")) {
    const first = line.search(/\S/);
    if (first >= 0) starts.push(pos + first);
    pos += line.length + 1;
  }
  if (!starts.length) return [{ start: span.end, end: span.end, text: "-- " }];
  const remove = starts.every((start) => sql.startsWith("--", start));
  return starts.map((start) =>
    remove
      ? { start, end: start + (sql.startsWith("-- ", start) ? 3 : 2), text: "" }
      : { start, end: start, text: "-- " },
  );
}

// Offsets use Monaco's UTF-16 coordinates. Apply only delimiter edits so
// indentation, mixed selections, line endings and undo history stay intact.
export function sqlCommentEdits(
  sql: string,
  selections: Span[],
  style: SqlCommentStyle,
  engine: Engine,
): Edit[] {
  const blocks: Span[] = [];
  if (style === "block" && sql.includes("/*"))
    tokenizeSqlContext(sql, engine, {
      onBlockComment: (start, end) => blocks.push({ start, end }),
    });

  const edits: Edit[] = [];
  let covered = -1;
  for (const selection of [...selections].sort((a, b) => a.start - b.start)) {
    const lines = linesOf(sql, selection);
    const empty = selection.start === selection.end;
    const target = trimSpan(sql, empty ? lines : selection);
    const block = blocks.find(
      (b) =>
        (b.start <= selection.start && selection.end <= b.end) ||
        (b.start === target.start && b.end === target.end),
    );
    if (block) {
      const { start, end } = block;
      if (start < covered) continue;
      covered = end;
      const left = start + (sql[start + 2] === " " ? 3 : 2);
      const right = end - (sql[end - 3] === " " ? 3 : 2);
      if (left >= right) edits.push({ start, end, text: "" });
      else
        edits.push(
          { start, end: left, text: "" },
          { start: right, end, text: "" },
        );
      continue;
    }

    // Some dialects terminate a block at the first */ even if the original
    // SQL had that sequence in a string. Use reversible line prefixes there.
    if (
      style === "line" ||
      /\/\*|\*\//.test(sql.slice(target.start, target.end))
    ) {
      if (lines.start >= covered) edits.push(...lineEdits(sql, lines));
      covered = Math.max(covered, lines.end);
      continue;
    }
    const { start, end } = target;
    if (start < covered) continue;
    covered = end;
    if (start === end) edits.push({ start, end, text: "/*  */" });
    else
      edits.push(
        { start, end: start, text: "/* " },
        { start: end, end, text: " */" },
      );
  }
  return edits;
}

export function toggleSqlComment(
  editor: Monaco.editor.IStandaloneCodeEditor,
  runtime: typeof Monaco,
  style: SqlCommentStyle,
  engine: Engine,
) {
  const model = editor.getModel();
  const selections = editor.getSelections();
  if (
    !model ||
    !selections?.length ||
    editor.getOption(runtime.editor.EditorOption.readOnly)
  )
    return;
  const ranges = selections.map((s) => ({
    start: model.getOffsetAt(s.getStartPosition()),
    end: model.getOffsetAt(s.getEndPosition()),
  }));
  const edits = sqlCommentEdits(model.getValue(), ranges, style, engine);
  if (!edits.length) return;

  // Keep the text selected (also for backwards selections) so the same
  // shortcut can immediately undo the comment. An empty cursor stays empty.
  function offset(position: number, right: boolean) {
    let result = position;
    for (const edit of edits) {
      if (edit.start > position) break;
      if (edit.start === position && edit.text === "/*  */") return result + 3;
      if (edit.start === position && !right) break;
      result += edit.text.length - (Math.min(position, edit.end) - edit.start);
    }
    return result;
  }

  editor.pushUndoStop();
  editor.executeEdits(
    "miracle.commentSql",
    edits.map(({ start, end, text }) => ({
      range: runtime.Range.fromPositions(
        model.getPositionAt(start),
        model.getPositionAt(end),
      ),
      text,
    })),
    () =>
      ranges.map(({ start, end }, i) => {
        const first = model.getPositionAt(offset(start, start === end));
        const last =
          start === end ? first : model.getPositionAt(offset(end, true));
        return selections[i].getDirection() === runtime.SelectionDirection.RTL
          ? runtime.Selection.fromPositions(last, first)
          : runtime.Selection.fromPositions(first, last);
      }),
  );
  editor.pushUndoStop();
}
