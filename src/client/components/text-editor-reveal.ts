import type * as Monaco from "monaco-editor/editor/editor.api.js";
import { resolveSearchMatch, type TextSearchRevealRequest } from "../../shared/workspace-search";

export interface EditorLinkNavigation extends TextSearchRevealRequest {
  windowId: string;
  signal: AbortSignal;
  complete(requestId: string, found: boolean): void;
}

/** Read the current editor selection on demand, without sending any SQL text. */
export function selectedWholeLine(editor: Pick<Monaco.editor.ICodeEditor, "getModel" | "getSelection">) {
  const selection = editor.getSelection();
  const model = editor.getModel();
  if (!selection || !model || selection.startLineNumber !== selection.endLineNumber ||
      selection.startColumn !== 1 || selection.endColumn !== model.getLineMaxColumn(selection.startLineNumber))
    return;
  return selection.startLineNumber;
}

export function revealMonacoText(editor: Monaco.editor.ICodeEditor, request: TextSearchRevealRequest) {
  const model = editor.getModel();
  if (!model) return false;
  let selection: Monaco.IRange | undefined;
  if (request.line !== undefined) {
    const line = request.line;
    if (line >= 1 && line <= model.getLineCount())
      selection = { startLineNumber: line, startColumn: 1, endLineNumber: line, endColumn: model.getLineMaxColumn(line) };
  } else if (request.match) {
    const range = resolveSearchMatch(model.getValue(), request.match);
    if (range) {
      const start = model.getPositionAt(range.start);
      const end = model.getPositionAt(range.end);
      selection = {
        startLineNumber: start.lineNumber, startColumn: start.column,
        endLineNumber: end.lineNumber, endColumn: end.column,
      };
    }
  }
  if (selection) {
    editor.setSelection(selection);
    editor.revealRangeInCenter(selection);
  }
  editor.focus();
  return Boolean(selection) || (!request.match && request.line === undefined);
}
