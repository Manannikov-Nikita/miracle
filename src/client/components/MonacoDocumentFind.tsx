import {
  useDeferredValue,
  useEffect,
  useMemo,
  useState,
  type RefObject,
} from "react";
import type { editor as Monaco } from "monaco-editor/editor/editor.api.js";
import { DocumentFindBar } from "./DocumentFind";
import { firstVisibleMatch, initialFindText, matchOffsets } from "./document-find-matches";

function matchRange(model: Monaco.ITextModel, offsets: number[], index: number) {
  const start = model.getPositionAt(offsets[2 * index]);
  const end = model.getPositionAt(offsets[2 * index + 1]);
  return {
    startLineNumber: start.lineNumber,
    startColumn: start.column,
    endLineNumber: end.lineNumber,
    endColumn: end.column,
  };
}

function revealMatch(editor: Monaco.IStandaloneCodeEditor, offsets: number[], index: number) {
  const model = editor.getModel();
  if (!model) return;
  const range = matchRange(model, offsets, index);
  editor.setSelection(range);
  editor.revealRangeInCenterIfOutsideViewport(range);
}

// A single character can match hundreds of thousands of times. Keep all offsets
// for navigation, but only allocate Monaco decorations near the viewport.
function highlightMatches(
  editor: Monaco.IStandaloneCodeEditor,
  model: Monaco.ITextModel,
  offsets: number[],
  current: number,
) {
  const marks = editor.createDecorationsCollection();
  const count = offsets.length / 2;
  const windowed = count > 2000;
  const render = () => {
    if (editor.getModel() !== model) return;
    let first = 0, end = Infinity;
    if (windowed) {
      const visible = editor.getVisibleRanges();
      if (!visible.length) return;
      const start = model.getOffsetAt(visible[0].getStartPosition());
      end = model.getOffsetAt(visible[visible.length - 1].getEndPosition());
      first = firstVisibleMatch(offsets, start);
    }
    // getVisibleRanges includes entire lines, even for megabyte-long statements.
    // Monaco normally stops rendering a line after 10,000 characters.
    const limit = Math.min(count, first + 10_000);
    const items: Monaco.IModelDeltaDecoration[] = [];
    const mark = (i: number) => {
      items.push({
        range: matchRange(model, offsets, i),
        options: {
          inlineClassName: i === current
            ? "document-find-match document-find-current"
            : "document-find-match",
        },
      });
    };
    for (let i = first; i < limit && offsets[2 * i] < end; i++) mark(i);
    if (current >= limit && offsets[2 * current] < end) mark(current);
    marks.set(items);
  };
  render();
  const scroll = windowed && editor.onDidScrollChange(render);
  const layout = windowed && editor.onDidLayoutChange(render);
  return () => {
    if (scroll) scroll.dispose();
    if (layout) layout.dispose();
    marks.clear();
  };
}

export default function MonacoDocumentFind({
  scope,
  editor,
  field,
  onClose,
}: {
  scope: string;
  editor: Monaco.IStandaloneCodeEditor;
  field: RefObject<HTMLInputElement | null>;
  onClose: () => void;
}) {
  const [query, setQuery] = useState(() => {
    const selection = editor.getSelection();
    const selected = selection && editor.getModel()?.getValueInRange(selection);
    return initialFindText(selected);
  });
  const [text, setText] = useState(() => editor.getModel()?.getValue() ?? "");
  const [index, setIndex] = useState(0);
  const deferred = useDeferredValue(query);
  useEffect(() => {
    const refresh = () => setText(editor.getModel()?.getValue() ?? "");
    const content = editor.onDidChangeModelContent(refresh);
    const model = editor.onDidChangeModel(refresh);
    refresh();
    return () => {
      content.dispose();
      model.dispose();
    };
  }, [editor]);
  const offsets = useMemo(() => matchOffsets(text, deferred), [text, deferred]);
  const count = offsets.length / 2;
  const current = Math.min(index, count - 1);
  const pending = deferred !== query;
  useEffect(() => {
    const model = editor.getModel();
    if (!model || current < 0 || pending) return;
    // Leave an author typing in Monaco in control of their own selection.
    if (field.current?.closest('[role="search"]')?.contains(document.activeElement)) {
      revealMatch(editor, offsets, current);
    }
    return highlightMatches(editor, model, offsets, current);
  }, [editor, offsets, current, pending, field]);
  return (
    <DocumentFindBar
      scope={scope}
      field={field}
      query={query}
      pending={pending}
      current={current}
      count={count}
      onQueryChange={(value) => {
        setIndex(0);
        setQuery(value);
      }}
      onStep={(delta) => {
        if (count === 1) revealMatch(editor, offsets, current);
        else setIndex((current + delta + count) % count);
      }}
      onClose={onClose}
    />
  );
}
