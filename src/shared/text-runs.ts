import {
  textRunStyleKeys,
  textStyleRunSchema,
  type TextStyleRun,
} from "./text-style.js";
import type { BoardNodeData } from "./types.js";

export function supportsTextRuns(data: Pick<BoardNodeData, "kind" | "shape">) {
  return data.kind === "text" || data.kind === "note" ||
    (data.kind === "shape" && !!data.shape && data.shape.type !== "line");
}

type TextRange = Pick<TextStyleRun, "start" | "end">;
type TextRunStyle = Omit<TextStyleRun, keyof TextRange>;
/** null restores the block default. An explicit false overrides a true default. */
export type TextRunPatch = {
  [K in keyof TextRunStyle]?: TextRunStyle[K] | null;
};

export function isTextRunBoundary(text: string, offset: number): boolean {
  const before = text.charCodeAt(offset - 1);
  const after = text.charCodeAt(offset);
  return !(
    before >= 0xd800 &&
    before <= 0xdbff &&
    after >= 0xdc00 &&
    after <= 0xdfff
  );
}

function makeRun(
  start: number,
  end: number,
  style: TextRunPatch,
): TextStyleRun {
  const run: TextStyleRun = { start, end };
  function copy<K extends keyof TextRunStyle>(key: K) {
    const value = style[key];
    if (value != null) run[key] = value;
  }
  textRunStyleKeys.forEach(copy);
  return run;
}

function appendRun(runs: TextStyleRun[], run: TextStyleRun) {
  const { start, end } = run;
  if (start >= end || textRunStyleKeys.every((key) => run[key] === undefined))
    return;
  const previous = runs.at(-1);
  if (
    previous?.end === start &&
    textRunStyleKeys.every((key) => previous[key] === run[key])
  )
    previous.end = end;
  else runs.push(run);
}

/** Prepare old or draft data for use with this exact text. */
export function normalizeTextRuns(
  value: unknown,
  text: string,
): TextStyleRun[] {
  if (!Array.isArray(value) || !text.length) return [];
  const valid = value.flatMap((run) => {
    const parsed = textStyleRunSchema.safeParse(run);
    return parsed.success && parsed.data.start < parsed.data.end
      ? [parsed.data]
      : [];
  });
  const merged: TextStyleRun[] = [];
  for (const run of valid.sort((left, right) => left.start - right.start)) {
    let start = Math.min(run.start, text.length);
    let end = Math.min(run.end, text.length);
    if (!isTextRunBoundary(text, start)) start--;
    if (!isTextRunBoundary(text, end)) end++;
    appendRun(
      merged,
      makeRun(Math.max(start, merged.at(-1)?.end ?? 0), end, run),
    );
  }
  return merged;
}

function completeTextRuns(
  text: string,
  runs: readonly TextStyleRun[] | undefined,
) {
  const spans: TextStyleRun[] = [];
  let start = 0;
  for (const run of normalizeTextRuns(runs, text)) {
    if (start < run.start) spans.push({ start, end: run.start });
    spans.push(run);
    start = run.end;
  }
  if (start < text.length) spans.push({ start, end: text.length });
  return spans;
}

export function textSegments(text: string, runs?: readonly TextStyleRun[]) {
  const spans = completeTextRuns(text, runs);
  if (!spans.some(run => run.lineHeight !== undefined)) return spans.map((run) => ({
    ...run,
    text: text.slice(run.start, run.end),
  }));

  // A new list marker or a pasted prefix may not have an inline style.
  // Give every part of the paragraph (including its break) the same spacing.
  const parts: (TextStyleRun & { text: string })[] = [];
  let index = 0;
  for (let start = 0; start < text.length;) {
    const newline = text.indexOf("\n", start);
    const end = newline < 0 ? text.length : newline + 1;
    const first = parts.length;
    let height: TextStyleRun["lineHeight"];
    while (start < end) {
      const span = spans[index];
      const right = Math.min(end, span.end);
      height ??= span.lineHeight;
      parts.push({ ...span, start, end: right, text: text.slice(start, right) });
      start = right;
      if (right === span.end) index++;
    }
    if (height !== undefined)
      for (let i = first; i < parts.length; i++) parts[i].lineHeight = height;
  }
  return parts;
}

export function applyTextRunStyle(
  text: string,
  runs: readonly TextStyleRun[] | undefined,
  start: number,
  end: number,
  patch: TextRunPatch,
): TextStyleRun[] {
  if (!Number.isInteger(start) || !Number.isInteger(end) || start === end)
    return normalizeTextRuns(runs, text);

  const [first, last] = start < end ? [start, end] : [end, start];
  start = Math.max(0, first);
  end = Math.min(last, text.length);
  if (!isTextRunBoundary(text, start)) start--;
  if (!isTextRunBoundary(text, end)) end++;
  const result: TextStyleRun[] = [];
  for (const run of completeTextRuns(text, runs)) {
    if (run.end <= start || run.start >= end || start >= end) {
      appendRun(result, run);
      continue;
    }
    appendRun(result, makeRun(run.start, Math.min(start, run.end), run));
    appendRun(
      result,
      makeRun(Math.max(run.start, start), Math.min(run.end, end), {
        ...run,
        ...patch,
      }),
    );
    appendRun(result, makeRun(Math.max(end, run.start), run.end, run));
  }
  return result;
}

function changedTextRange(previous: string, next: string): TextRange {
  const commonLength = Math.min(previous.length, next.length);
  let start = 0;
  while (start < commonLength && previous[start] === next[start]) start++;
  if (!isTextRunBoundary(previous, start) || !isTextRunBoundary(next, start))
    start--;

  let suffix = 0;
  while (
    suffix < commonLength - start &&
    previous[previous.length - suffix - 1] === next[next.length - suffix - 1]
  )
    suffix++;
  if (
    !isTextRunBoundary(previous, previous.length - suffix) ||
    !isTextRunBoundary(next, next.length - suffix)
  )
    suffix--;
  return { start, end: previous.length - suffix };
}

/** Map persisted ranges through a single plain-text edit. */
export function updateTextRuns(
  previousText: string,
  nextText: string,
  runs: readonly TextStyleRun[] | undefined,
  editRange?: TextRange,
): TextStyleRun[] {
  const original = normalizeTextRuns(runs, previousText);
  if (!original.length || previousText === nextText) return original;

  const delta = nextText.length - previousText.length;
  // Use the editor's range when repeated characters make the diff ambiguous.
  const exactRange =
    editRange &&
    editRange.start >= 0 &&
    editRange.end <= previousText.length &&
    editRange.start <= editRange.end &&
    editRange.start <= editRange.end + delta &&
    Number.isInteger(editRange.start) &&
    Number.isInteger(editRange.end) &&
    isTextRunBoundary(previousText, editRange.start) &&
    isTextRunBoundary(previousText, editRange.end) &&
    isTextRunBoundary(nextText, editRange.start) &&
    isTextRunBoundary(nextText, editRange.end + delta) &&
    previousText.slice(0, editRange.start) ===
      nextText.slice(0, editRange.start) &&
    previousText.slice(editRange.end) === nextText.slice(editRange.end + delta);
  const { start, end } = exactRange
    ? editRange
    : changedTextRange(previousText, nextText);
  if (!exactRange && start === 0 && end === previousText.length) return [];
  const replacementEnd = end + delta;
  const inheritedAt = start === end ? start - 1 : start;
  const inherited = original.find(
    (run) => run.start <= inheritedAt && inheritedAt < run.end,
  );

  const result: TextStyleRun[] = [];
  for (const run of original) {
    appendRun(result, makeRun(run.start, Math.min(run.end, start), run));
  }
  if (inherited) {
    const inserted = makeRun(start, replacementEnd, inherited);
    // The preceding newline carries the spacing of the previous paragraph.
    if (start === end && previousText[start - 1] === "\n" && start < previousText.length)
      delete inserted.lineHeight;
    appendRun(result, inserted);
  }
  for (const run of original) {
    appendRun(
      result,
      makeRun(Math.max(run.start, end) + delta, run.end + delta, run),
    );
  }
  return result;
}
