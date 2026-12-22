import type { editor } from "monaco-editor/editor/editor.api.js";
import { memoryPressure, subscribeMemoryPressure } from "../memory-pressure";

type Model = Pick<editor.ITextModel,
  "isAttachedToEditor" | "canUndo" | "canRedo" | "getValue" | "dispose"
>;

export const SQL_IDLE_MS = 30_000;

/** Both columns use the same URI even when a draft moves between tabs. Keep
 * only the URI in the timer, not a model or a snapshot of the document. */
export function createSqlModelRetention(
  lookup: (path: string) => Model | null | undefined,
  currentText: (path: string) => string | undefined,
) {
  const pending = new Map<string, ReturnType<typeof setTimeout>>();
  function cancel(path: string) {
    clearTimeout(pending.get(path));
    pending.delete(path);
  }
  function release(path: string) {
    cancel(path);
    const model = lookup(path);
    // Monaco does not expose a portable undo stack. Keep it intact, including
    // the case where edits have all been undone and only redo is possible.
    if (!model || model.isAttachedToEditor() || model.canUndo() || model.canRedo()) return;
    if (model.getValue() === currentText(path)) model.dispose();
  }
  function idle(path: string, alreadyWaited = false) {
    cancel(path);
    if (!lookup(path)) return;
    // Defer even under pressure until both editors finish switching models.
    const delay = alreadyWaited || memoryPressure() ? 0 : SQL_IDLE_MS;
    pending.set(path, setTimeout(() => release(path), delay));
  }
  function listen() {
    const unsubscribe = subscribeMemoryPressure(() => {
      if (memoryPressure()) for (const path of pending.keys()) release(path);
    });
    return () => {
      unsubscribe();
      for (const path of pending.keys()) cancel(path);
    };
  }
  return { idle, cancel, listen };
}
