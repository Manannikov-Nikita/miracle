import { ChangeSet, Text } from "@codemirror/state";
import { normalizeTextRuns } from "../../shared/text-runs";
import { BOARD_TEXT_LIMIT, type TextStyleRun } from "../../shared/text-style";
import type { TextEditorSelection } from "./text-editor-selection";

export type ListKind = "bullet" | "number";
type Edit = { from: number; to: number; insert: string };
const bullets = ["•", "◦", "▪"];

export function lineStart(text: string, offset: number) {
  return offset ? text.lastIndexOf("\n", offset - 1) + 1 : 0;
}

function lineEnd(text: string, offset: number) {
  const end = text.indexOf("\n", offset);
  return end < 0 ? text.length : end;
}

type ListItem = { kind: ListKind; depth: number };
type Marker = ListItem & { number: number; label: string; end: number; restart: boolean };

function listLabel(levels: number[]) {
  const depth = levels.length - 1;
  if (!levels[depth]) return bullets[depth % bullets.length];
  // A numbered list inside a bulleted item starts a new numbering chain.
  let root = depth;
  while (root > 0 && levels[root - 1]) root--;
  return root === depth ? levels[depth] + "." : levels.slice(root).join(".");
}

// Keep markers in the text so copying, search and exports work outside the
// editor. A year such as "2026. " on its own must not start a numbered list.
export function textListMarkers(text: string) {
  const markers = new Map<number, Marker>();
  const levels: number[] = [];
  for (let from = 0; from < text.length; from = lineEnd(text, from) + 1) {
    const match = /^(\t*)([•◦▪]|[1-9]\d{0,8}\.(?:[1-9]\d{0,8}(?:\.[1-9]\d{0,8})*)?)[ \u00a0]/.exec(text.slice(from));
    if (!match) {
      levels.length = 0;
      continue;
    }
    const depth = match[1].length;
    const raw = match[2];
    const dot = raw.lastIndexOf(".");
    const simple = raw.endsWith(".");
    const number = dot < 0 ? 0 : Number(simple ? raw.slice(0, -1) : raw.slice(dot + 1));
    if (number > 1 && levels[depth] !== number - 1) {
      levels.length = 0;
      continue;
    }
    // Only a second "1." among existing siblings is an explicit restart.
    // A first sibling may need a new number when a preceding item moves up.
    const restart = number === 1 && !!levels[depth];
    levels.length = depth + 1;
    levels[depth] = number;
    const label = listLabel(levels);
    // Only accept a dotted number if it matches the actual parent path.
    if (number && !simple && raw !== label) {
      levels.length = 0;
      continue;
    }
    markers.set(from, { kind: number ? "number" : "bullet", number, label, depth, restart, end: from + match[0].length });
  }
  return markers;
}

export function selectedListKind(
  text: string, { start, end }: TextEditorSelection, markers = textListMarkers(text),
) {
  const from = lineStart(text, start);
  const kind = markers.get(from)?.kind;
  if (!kind) return;
  for (let pos = lineEnd(text, from) + 1; pos < end; pos = lineEnd(text, pos) + 1) {
    if (markers.get(pos)?.kind !== kind) return;
  }
  return kind;
}

// Multi-line operations are a single undo step. Map every original span
// through the individual replacements, including runs between two markers.
function applyEdits(
  text: string, runs: TextStyleRun[] | undefined, edits: Edit[],
  selection: TextEditorSelection,
) {
  const length = edits.reduce((size, edit) => size + edit.insert.length - (edit.to - edit.from), text.length);
  if (!edits.length || length > BOARD_TEXT_LIMIT) return;
  const changes = ChangeSet.of(edits, text.length);
  const next = changes.apply(Text.of(text.split("\n"))).toString();
  const mapped = runs?.map(run => ({
    ...run, start: changes.mapPos(run.start, 1), end: changes.mapPos(run.end, -1),
  }));
  const nextRuns = normalizeTextRuns(mapped, next);
  return {
    patch: {
      text: next,
      ...(runs?.length && { textRuns: nextRuns.length ? nextRuns : undefined }),
    },
    selection: {
      ...selection,
      start: changes.mapPos(selection.start, 1),
      end: changes.mapPos(selection.end,
        selection.end > selection.start && text[selection.end - 1] === "\n" ? -1 : 1),
    },
  };
}

// Older documents store the same bullet or a single counter at every depth.
// Map style runs and the caret along with the labels, without mutating the source.
export function formatListMarkers(text: string, runs: TextStyleRun[] | undefined, selection: TextEditorSelection) {
  if (!text.includes("\t")) return;
  const edits: Edit[] = [];
  for (const [pos, { depth, end, label }] of textListMarkers(text)) {
    const from = pos + depth;
    const to = end - 1;
    if (depth && text.slice(from, to) !== label) edits.push({ from, to, insert: label });
  }
  return applyEdits(text, runs, edits, selection);
}

export function formattedListText(text: string, textRuns?: TextStyleRun[]) {
  return formatListMarkers(text, textRuns, { start: 0, end: 0 })?.patch ?? { text, textRuns };
}

// Start with the last sibling at each enclosing level. Children advance
// their own counter, leaving their parent's number intact.
function listEdits(text: string, markers: Map<number, Marker>, from: number) {
  const levels: number[] = [];
  for (let pos = from, depth = Infinity; pos > 0 && depth > 0;) {
    pos = lineStart(text, pos - 1);
    const previous = markers.get(pos);
    if (!previous) break;
    if (previous.depth < depth) {
      depth = previous.depth;
      levels[depth] = previous.number;
    }
  }

  const edits: Edit[] = [];
  function prefix({ depth, kind }: ListItem) {
    levels.length = depth + 1;
    const number = kind === "number" ? (levels[depth] ?? 0) + 1 : 0;
    levels[depth] = number;
    return "\t".repeat(depth) + listLabel(levels) + " ";
  }
  function replace(pos: number, item?: ListItem) {
    const marker = markers.get(pos);
    if (!item) levels.length = 0;
    // Keep an existing separator, including a non-breaking space, in place.
    let to = marker?.end ?? pos;
    let insert = item ? prefix(item) : "";
    if (marker && item) {
      to--;
      insert = insert.slice(0, -1);
    }
    if (text.slice(pos, to) !== insert) edits.push({ from: pos, to, insert });
  }
  // Work from the original markers, since intermediate numbers may have gaps.
  function finish(pos: number) {
    while (pos < text.length) {
      const item = markers.get(pos);
      if (!item) break;
      if (item.restart) {
        if (!item.depth) break;
        levels[item.depth] = 0;
      }
      replace(pos, item);
      pos = lineEnd(text, pos) + 1;
    }
    return edits;
  }
  return { edits, prefix, replace, finish };
}

export function indentTextList(
  text: string, runs: TextStyleRun[] | undefined, selection: TextEditorSelection,
  direction: 1 | -1, markers = textListMarkers(text),
) {
  let pos = lineStart(text, selection.start);
  const first = markers.get(pos);
  if (!first || (direction < 0 && !first.depth)) return;
  const list = listEdits(text, markers, pos);
  let parentDepth = first.depth;
  while (pos < text.length) {
    const item = markers.get(pos);
    if (!item) break;
    // Moving a parent moves its children too, each exactly once.
    if (pos > selection.start && pos >= selection.end && item.depth <= parentDepth) break;
    parentDepth = Math.min(parentDepth, item.depth);
    list.replace(pos, { ...item, depth: Math.max(0, item.depth + direction) });
    pos = lineEnd(text, pos) + 1;
  }
  return applyEdits(text, runs, list.finish(pos), selection);
}

export function toggleTextList(
  text: string, runs: TextStyleRun[] | undefined, selection: TextEditorSelection, kind: ListKind,
) {
  const markers = textListMarkers(text);
  const remove = selectedListKind(text, selection, markers) === kind;
  let from = lineStart(text, selection.start);
  const list = listEdits(text, markers, from);
  do {
    list.replace(from, remove ? undefined : { kind, depth: markers.get(from)?.depth ?? 0 });
    from = lineEnd(text, from) + 1;
  } while (from < selection.end);
  return applyEdits(text, runs, list.finish(from), selection);
}

export function editTextList(
  text: string, runs: TextStyleRun[] | undefined, selection: TextEditorSelection,
  action: "space" | "enter" | "backspace" | "delete",
) {
  const { start, end } = selection;
  const from = lineStart(text, start);
  if (action === "space") {
    if (start !== end || start - from > 2) return;
    const typed = text.slice(from, start);
    if (typed !== "-" && typed !== "*" && typed !== "1.") return;
    const edit = typed === "1."
      ? { from: start, to: start, insert: " " }
      : { from, to: start, insert: bullets[0] + " " };
    return applyEdits(text, runs, [edit], selection);
  }
  const markers = textListMarkers(text);
  const marker = markers.get(from);
  if (!marker) return;
  const after = lineEnd(text, end);
  if (action === "delete" || action === "backspace") {
    if (start !== end && start === from && text[end - 1] === "\n") {
      const list = listEdits(text, markers, from);
      list.edits.push({ from, to: end, insert: "" });
      return applyEdits(text, runs, list.finish(end), { start, end: start });
    }
    if (start !== end) return;
    if (action === "backspace" && start === marker.end) {
      if (marker.depth) return indentTextList(text, runs, selection, -1, markers);
      return toggleTextList(text, runs, selection, marker.kind);
    }
    const join = action === "delete" ? start : start - 1;
    if (text[join] !== "\n") return;
    const left = markers.get(lineStart(text, join));
    const right = markers.get(join + 1);
    if (!left || !right || left.kind !== right.kind) return;
    const list = listEdits(text, markers, join + 1);
    list.edits.push({ from: join, to: right.end, insert: "" });
    return applyEdits(text, runs, list.finish(lineEnd(text, right.end) + 1), { start, end: start });
  }
  if (start < marker.end) return;
  if (start === end && !text.slice(marker.end, after).trim()) {
    if (marker.depth) return indentTextList(text, runs, selection, -1, markers);
    const list = listEdits(text, markers, from);
    list.replace(from);
    if (after > marker.end) list.edits.push({ from: marker.end, to: after, insert: "" });
    return applyEdits(text, runs, list.finish(after + 1), selection);
  }
  const list = listEdits(text, markers, lineEnd(text, start) + 1);
  list.edits.push({ from: start, to: end, insert: "\n" + list.prefix(marker) });
  return applyEdits(text, runs, list.finish(after + 1), { start: end, end });
}
