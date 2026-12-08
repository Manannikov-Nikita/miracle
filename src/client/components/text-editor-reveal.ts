import type * as Monaco from "monaco-editor/editor/editor.api.js";
import { resolveSearchMatch, type TextSearchRevealRequest } from "../../shared/workspace-search";

export interface EditorLinkNavigation extends TextSearchRevealRequest {
  windowId: string;
  signal: AbortSignal;
  complete(requestId: string, found: boolean): void;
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
