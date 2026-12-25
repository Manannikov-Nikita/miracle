import { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { EditorView } from "@codemirror/view";
import type { JupyterCell } from "../../shared/jupyter";
import { sourceText } from "../../shared/notebook-cells";
import { DocumentFindBar, useDocumentFindShortcut } from "../components/DocumentFind";
import { initialFindText, matchOffsets } from "../components/document-find-matches";

type Destination = { index: number; edit: boolean; range?: { start: number; end: number } };

function selectedSource(element: Element | null) {
  if (element instanceof HTMLTextAreaElement)
    return element.value.slice(element.selectionStart, element.selectionEnd);
  const state = element instanceof HTMLElement && EditorView.findFromDOM(element)?.state;
  return state ? state.sliceDoc(state.selection.main.from, state.selection.main.to) : "";
}

// Search the drafts, including cells whose editors have not been mounted yet.
function notebookMatches(cells: JupyterCell[], query: string) {
  let count = 0;
  const matches = new Map<number, { first: number; offsets: number[] }>();
  if (query) cells.forEach((cell, index) => {
    // CodeMirror and textarea both use LF offsets.
    const text = sourceText(cell.source).replace(/\r\n?/g, "\n");
    const offsets = matchOffsets(text, query);
    if (offsets.length) {
      matches.set(index, { first: count, offsets });
      count += offsets.length / 2;
    }
  });
  return { matches, count };
}

export function useNotebookFind(
  section: RefObject<HTMLElement | null>,
  visible: boolean,
  cells: JupyterCell[],
  selected: number,
  requestFocus: (target: Destination) => void,
) {
  const field = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState<string | null>(null);
  const [index, setIndex] = useState(0);
  const wasEditing = useRef(false);
  useDocumentFindShortcut(section, visible, () => {
    if (field.current) {
      field.current.focus();
      field.current.select();
      return;
    }
    const focus = document.activeElement;
    wasEditing.current = !!focus?.matches(".cm-content, .jupyter-cell > textarea");
    const selection = wasEditing.current ? selectedSource(focus) : "";
    setIndex(0);
    setQuery(initialFindText(selection));
  });
  useEffect(() => {
    if (!visible) setQuery(null);
  }, [visible]);

  const deferred = useDeferredValue(query);
  const term = query && visible ? deferred || "" : "";
  const { matches, count } = useMemo(() => notebookMatches(cells, term), [cells, term]);
  const current = Math.min(index, count - 1);
  let cellIndex = -1;
  let offset = -1;
  for (const [i, cell] of matches) {
    if (current < cell.first + cell.offsets.length / 2) {
      cellIndex = i;
      offset = 2 * (current - cell.first);
      break;
    }
  }
  const offsets = matches.get(cellIndex)?.offsets;
  const pending = deferred !== query;
  function reveal() {
    if (!offsets || pending || !field.current?.parentElement?.contains(document.activeElement)) return;
    const row = section.current?.querySelector(`[data-cell-index="${cellIndex}"]`);
    const content = row?.querySelector<HTMLElement>(".jupyter-python-editor .cm-content");
    if (content) {
      EditorView.findFromDOM(content)?.dispatch({
        effects: EditorView.scrollIntoView(offsets[offset], { y: "center" }),
      });
    } else {
      row?.querySelector(".document-find-current")?.scrollIntoView?.({ block: "center" });
    }
  }
  useLayoutEffect(reveal, [section, cellIndex, offset, offsets, pending]);

  function close() {
    setQuery(null);
    requestFocus(offsets && !pending ? {
      index: cellIndex, edit: true, range: { start: offsets[offset], end: offsets[offset + 1] },
    } : { index: selected, edit: wasEditing.current });
  }

  const bar = visible && query !== null && (
    <DocumentFindBar
      field={field}
      scope="ноутбуке"
      query={query}
      pending={pending}
      current={current}
      count={count}
      onQueryChange={(value) => { setIndex(0); setQuery(value); }}
      onStep={(delta) => {
        if (count === 1) reveal();
        else setIndex((current + delta + count) % count);
      }}
      onClose={close}
    />
  );
  return { bar, matches, cellIndex, offset };
}

// Show the matching source while searching. Rendered Markdown may hide the
// searched characters entirely, e.g. a link destination or a formatting token.
export function NotebookSourceMatches({ text, offsets, active }: {
  text: string; offsets: number[]; active?: number;
}) {
  const source = text.replace(/\r\n?/g, "\n");
  const parts = [];
  let from = 0;
  for (let i = 0; i < offsets.length; i += 2) {
    const start = offsets[i], end = offsets[i + 1];
    parts.push(source.slice(from, start), (
      <mark key={start} className={i === active ? "document-find-match document-find-current" : "document-find-match"}>
        {source.slice(start, end)}
      </mark>
    ));
    from = end;
  }
  return <pre className="jupyter-find-source">{parts}{source.slice(from)}</pre>;
}
