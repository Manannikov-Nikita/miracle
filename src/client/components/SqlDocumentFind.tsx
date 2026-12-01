import {
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type RefObject,
} from "react";
import { CaretDown, CaretUp, MagnifyingGlass, X } from "@phosphor-icons/react";
import type { editor as Monaco } from "monaco-editor/editor/editor.api.js";
import {
  findRelevantRanges,
  prepareSearchQuery,
} from "../../shared/search-relevance";
import { IconButton } from "./UI";
import "./sql-document-find.css";

export default function SqlDocumentFind({
  editor,
  field,
  onClose,
}: {
  editor: Monaco.IStandaloneCodeEditor;
  field: RefObject<HTMLInputElement | null>;
  onClose: () => void;
}) {
  const [query, setQuery] = useState(() => {
    const selection = editor.getSelection();
    const selected = selection && editor.getModel()?.getValueInRange(selection);
    return selected && selected.length <= 200 ? selected : "";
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
  useLayoutEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, [field]);
  const offsets = useMemo(() => {
    const pairs: number[] = [];
    if (!deferred) return pairs;
    for (const { start, end } of findRelevantRanges(
      text,
      prepareSearchQuery(deferred),
    )) {
      pairs.push(start, end);
    }
    return pairs;
  }, [text, deferred]);
  const count = offsets.length / 2;
  const current = Math.min(index, count - 1);
  useEffect(() => {
    const model = editor.getModel();
    // Leave an author typing in Monaco in control of their own selection.
    if (
      !model ||
      current < 0 ||
      deferred !== query ||
      !field.current?.parentElement?.contains(document.activeElement)
    )
      return;
    const start = model.getPositionAt(offsets[2 * current]);
    const end = model.getPositionAt(offsets[2 * current + 1]);
    const range = {
      startLineNumber: start.lineNumber,
      startColumn: start.column,
      endLineNumber: end.lineNumber,
      endColumn: end.column,
    };
    editor.setSelection(range);
    editor.revealRangeInCenterIfOutsideViewport(range);
  }, [editor, offsets, current, deferred, query, field]);
  const step = (delta: number) => {
    if (count && deferred === query) {
      field.current?.focus();
      setIndex((current + delta + count) % count);
    }
  };
  const ready = deferred === query && count > 0;
  return (
    <div
      className="sql-document-find"
      role="search"
      aria-label="Поиск в SQL"
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape") {
          event.preventDefault();
          onClose();
        }
      }}
    >
      <MagnifyingGlass size={15} aria-hidden="true" />
      <input
        ref={field}
        aria-label="Найти в SQL"
        placeholder="Найти в SQL"
        spellCheck={false}
        autoComplete="off"
        maxLength={200}
        value={query}
        onChange={(event) => {
          setIndex(0);
          setQuery(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            step(event.shiftKey ? -1 : 1);
          }
        }}
      />
      <span role="status">
        {!query
          ? ""
          : deferred !== query
            ? "Поиск…"
            : count
              ? `${current + 1} из ${count}`
              : "Нет совпадений"}
      </span>
      <IconButton
        label="Предыдущее совпадение (Shift+Enter)"
        disabled={!ready}
        onClick={() => step(-1)}
      >
        <CaretUp size={15} />
      </IconButton>
      <IconButton
        label="Следующее совпадение (Enter)"
        disabled={!ready}
        onClick={() => step(1)}
      >
        <CaretDown size={15} />
      </IconButton>
      <IconButton label="Закрыть поиск в SQL (Esc)" onClick={onClose}>
        <X size={15} />
      </IconButton>
    </div>
  );
}
