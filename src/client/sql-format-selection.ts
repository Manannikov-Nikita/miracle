import type * as Monaco from "monaco-editor/editor/editor.api.js";

// Keep anchor and caret on the same tokens, including when wrapping changes
// line numbers. The formatter can change case, quote identifiers and add AS.
export function formattedSqlOffsets(before: string, after: string, offsets: number[]) {
  const words = /[\p{L}\p{M}\p{N}_$]+|[^\s"]/gu;
  const formatted = after.matchAll(words);
  const pending = offsets.map((offset, index) => ({ offset, index }))
    .sort((a, b) => a.offset - b.offset);
  const mapped = offsets.map(() => after.length);
  let next = 0, end = 0;
  for (const token of before.matchAll(words)) {
    let target = formatted.next().value;
    if (target?.[0].toLowerCase() === "as" && token[0].toLowerCase() !== "as")
      target = formatted.next().value;
    if (!target) break;
    const tokenEnd = token.index + token[0].length;
    // At `a,|b` follow b when the formatter wraps the list. At `a|,` stay
    // with a, even when commas are moved to the start of the next line.
    const followNext = /^[^\p{L}\p{M}\p{N}_$]$/u.test(token[0]) &&
      /^[\p{L}\p{N}_$]$/u.test(before[tokenEnd] ?? "");
    while (next < pending.length && pending[next].offset <= tokenEnd - Number(followNext)) {
      const { offset, index } = pending[next++];
      const delta = offset - token.index;
      mapped[index] = delta < 0
        ? Math.max(end, target.index + delta)
        : target.index + Math.min(delta, target[0].length);
    }
    if (next === pending.length) break;
    end = target.index + target[0].length;
  }
  return mapped;
}

export function formatSelection(
  monaco: typeof Monaco,
  model: Monaco.editor.ITextModel,
  selections: Monaco.Selection[],
  before: string,
  after: string,
): Monaco.editor.ICursorStateComputer {
  const offsets = formattedSqlOffsets(before, after, selections.flatMap((s) => [
    model.getOffsetAt(s.getSelectionStart()), model.getOffsetAt(s.getPosition()),
  ]));
  // Monaco computes final cursor state after the edit, in the same undo step.
  return () => selections.map((_, i) => monaco.Selection.fromPositions(
    model.getPositionAt(offsets[i * 2]), model.getPositionAt(offsets[i * 2 + 1]),
  ));
}
