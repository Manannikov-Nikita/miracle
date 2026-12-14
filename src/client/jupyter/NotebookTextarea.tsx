import {
  useEffect, useId, useLayoutEffect, useMemo, useRef, useState,
  type KeyboardEvent, type KeyboardEventHandler,
} from "react";
import { createPortal } from "react-dom";
import { Code, FileMd, FileText, Notebook, ProjectorScreen, SquaresFour } from "@phosphor-icons/react";
import { commandKey } from "./notebook-shortcuts";
import { wikiCompletion } from "../markdown-wiki";
import { filterWikiFiles, searchWikiFiles, wikiName, wikiTarget, type WikiFile, type WikiLocation } from "../wiki-files";

function fileIcon(path: string) {
  if (path.endsWith(".ipynb")) return Notebook;
  if (/\.sql$/i.test(path)) return Code;
  if (/\.(md|markdown)$/i.test(path)) return FileMd;
  if (path.endsWith(".board.json")) return SquaresFour;
  if (path.endsWith(".presentation.json")) return ProjectorScreen;
  return FileText;
}

// Textareas have no Range API. Match their wrapping and measure the insertion
// point once, then track the cell's position while the notebook scrolls.
function caretOffset(field: HTMLTextAreaElement, pos: number) {
  const doc = field.ownerDocument;
  const mirror = doc.createElement("div");
  const marker = doc.createElement("span");
  const style = getComputedStyle(field);
  Object.assign(mirror.style, {
    position: "fixed", visibility: "hidden", pointerEvents: "none", top: "0", left: "0",
    width: field.clientWidth + "px", whiteSpace: "pre-wrap", overflowWrap: "anywhere",
    padding: style.padding, font: style.font, lineHeight: style.lineHeight,
    letterSpacing: style.letterSpacing, tabSize: style.tabSize,
  });
  marker.textContent = field.value.slice(pos) || "\u200b";
  mirror.append(field.value.slice(0, pos), marker);
  doc.body.append(mirror);
  const x = marker.offsetLeft - field.scrollLeft;
  const y = marker.offsetTop - field.scrollTop;
  mirror.remove();
  return { x, y, height: parseFloat(style.lineHeight) || 19 };
}

type Matches = Awaited<ReturnType<typeof searchWikiFiles>> & { query: string; partial?: boolean };

export function NotebookTextarea({
  value, onEdit, onKeyDown, label, readOnly, location,
}: {
  value: string;
  onEdit: (value: string) => void;
  onKeyDown: KeyboardEventHandler<HTMLTextAreaElement>;
  label: string;
  readOnly: boolean;
  location?: WikiLocation;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const listId = useId();
  const [caret, setCaret] = useState<number>();
  const dismissed = useRef<number | null>(null);
  const lastInsert = useRef<{
    before: string; after: string; originalCaret: number; end: number;
  } | null>(null);
  const [highlight, setHighlight] = useState<WikiFile>();
  const [matches, setMatches] = useState<Matches>();
  const completion = useMemo(() => location && !readOnly && caret !== undefined
    ? wikiCompletion(value, caret) : undefined, [value, caret, location, readOnly]);
  const query = completion?.query;
  // A complete listing for "[[" can be narrowed immediately while typing.
  // For large trees, filter the last page until the new search finishes.
  const complete = matches?.query === "" && !matches.incomplete;
  const pending = query !== undefined && !complete && (matches?.query !== query || !!matches.partial);
  const files = useMemo(() => {
    if (!matches || query === undefined || !location) return [];
    return matches.query === query ? matches.files : filterWikiFiles(location, query, matches.files);
  }, [matches, location, query]);
  const index = Math.max(0, files.findIndex(file => file.path === highlight?.path && file.scope === highlight?.scope));
  const active = files[index];

  useLayoutEffect(() => {
    const field = ref.current;
    if (!field || globalThis.CSS?.supports?.("field-sizing", "content")) return;
    function fit() {
      if (!field) return;
      field.style.height = "auto";
      field.style.height = field.scrollHeight + "px";
    }
    fit();
    const parent = field.parentElement;
    if (!parent || typeof ResizeObserver === "undefined") return;
    let width = parent.clientWidth;
    const observer = new ResizeObserver(() => {
      if (width === parent.clientWidth) return;
      width = parent.clientWidth;
      fit();
    });
    observer.observe(parent);
    return () => observer.disconnect();
  }, [value]);

  useEffect(() => {
    if (!location || query === undefined) {
      setMatches(undefined);
      setHighlight(undefined);
      return;
    }
    if (!pending) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(() => {
      void searchWikiFiles(location, query, signal, {
        onPartial: files => setMatches({ files, query, incomplete: true, partial: true }),
      }).then(result => {
        if (signal.aborted) return;
        setMatches({ ...result, query });
      }).catch(() => {
        if (!signal.aborted) setMatches({ files: [], query, incomplete: true });
      });
    }, 140);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [location, query, pending]);

  useLayoutEffect(() => {
    const field = ref.current, list = menu.current;
    if (!field || !list || !completion) return;
    const viewport = field.closest(".jupyter-cells");
    let offset = caretOffset(field, completion.start);
    function position() {
      if (!field || !list) return;
      const bounds = field.getBoundingClientRect();
      const clip = viewport?.getBoundingClientRect();
      const top = bounds.top + offset.y;
      const bottom = top + offset.height;
      list.hidden = !!clip && (top > clip.bottom || bottom < clip.top);
      const above = window.innerHeight - bottom < 260 && top > window.innerHeight - bottom;
      const available = above ? top : window.innerHeight - bottom;
      list.style.maxHeight = Math.min(256, available - 12) + "px";
      list.style.left = Math.max(8, Math.min(bounds.left + offset.x, window.innerWidth - list.offsetWidth - 8)) + "px";
      list.style.top = (above ? top - list.offsetHeight - 5 : bottom + 5) + "px";
    }
    position();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => {
      offset = caretOffset(field, completion.start);
      position();
    });
    observer?.observe(field);
    viewport?.addEventListener("scroll", position);
    window.addEventListener("resize", position);
    return () => {
      observer?.disconnect();
      viewport?.removeEventListener("scroll", position);
      window.removeEventListener("resize", position);
    };
  }, [completion, files]);

  useLayoutEffect(() => {
    menu.current?.children[index]?.scrollIntoView?.({ block: "nearest" });
  }, [index, files]);

  function track(field: HTMLTextAreaElement) {
    if (!location || readOnly) return;
    const position = field.selectionStart === field.selectionEnd ? field.selectionStart : undefined;
    // A native select event may follow Escape without any change to the caret.
    if (position === dismissed.current) return;
    dismissed.current = null;
    if (position !== caret) setHighlight(undefined);
    setCaret(position);
  }

  function choose(file: WikiFile) {
    const field = ref.current;
    if (!field || !completion || !location || readOnly) return;
    const { start, end, alias } = completion;
    const originalCaret = field.selectionStart;
    const insert = "[[" + wikiTarget(file, location) + alias + "]]";
    setCaret(undefined);
    field.setSelectionRange(start, end);
    // Keep insertion in the native textarea undo stack where supported.
    if (!field.ownerDocument.execCommand?.("insertText", false, insert)) {
      field.setRangeText(insert, start, end, "end");
      onEdit(field.value);
    }
    lastInsert.current = { before: value, after: field.value, originalCaret, end: start + insert.length };
  }

  function handleKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing || event.defaultPrevented) return;
    const last = lastInsert.current;
    if (last && !readOnly && event.metaKey !== event.ctrlKey && !event.altKey &&
        commandKey(event.nativeEvent) === "z" &&
        value === (event.shiftKey ? last.before : last.after)) {
      event.preventDefault();
      event.stopPropagation();
      const field = event.currentTarget;
      const next = event.shiftKey ? last.after : last.before;
      const position = event.shiftKey ? last.end : last.originalCaret;
      // Some webviews do not put programmatic insertions into native history.
      field.ownerDocument.execCommand?.(event.shiftKey ? "redo" : "undo");
      if (field.value !== next) {
        field.setRangeText(next, 0, field.value.length, "end");
        onEdit(next);
      }
      field.setSelectionRange(position, position);
      setCaret(position);
      lastInsert.current = last;
      return;
    }
    if (!completion || event.altKey || event.shiftKey || event.metaKey || event.ctrlKey)
      return onKeyDown(event);
    if (event.key === "Escape") {
      dismissed.current = event.currentTarget.selectionStart;
      setCaret(undefined);
    } else if (active && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      const count = files.length;
      setHighlight(files[(index + (event.key === "ArrowDown" ? 1 : -1) + count) % count]);
    } else if (active && (event.key === "Enter" || event.key === "Tab")) choose(active);
    else return onKeyDown(event);
    event.preventDefault();
    event.stopPropagation();
  }

  return <>
    <textarea
      ref={ref}
      aria-label={label}
      aria-autocomplete={location ? "list" : undefined}
      aria-controls={completion ? listId : undefined}
      aria-activedescendant={active ? listId + "-" + index : undefined}
      placeholder={location ? "Markdown · [[ для ссылки на файл" : undefined}
      spellCheck={false}
      readOnly={readOnly}
      rows={2}
      value={value}
      onChange={event => {
        lastInsert.current = null;
        dismissed.current = null;
        setHighlight(undefined);
        track(event.currentTarget);
        onEdit(event.currentTarget.value);
      }}
      onSelect={event => track(event.currentTarget)}
      onBlur={() => setCaret(undefined)}
      onKeyDown={handleKey}
    />
    {completion && createPortal(
      <div
        ref={menu}
        id={listId}
        className="jupyter-wiki-menu"
        role="listbox"
        aria-label="Ссылка на файл"
        aria-busy={pending}
        onMouseDown={event => event.preventDefault()}
      >
        {files.map((file, i) => {
          const Icon = fileIcon(file.path);
          const name = wikiName(file.path);
          const folder = file.path.slice(0, -name.length - 1);
          return (
            <button type="button" role="option" tabIndex={-1}
              id={listId + "-" + i} key={file.scope + ":" + file.path}
              aria-selected={i === index}
              onMouseMove={() => setHighlight(file)} onClick={() => choose(file)}
            >
              <Icon size={16} aria-hidden />
              <span><strong>{name}</strong><small>{folder}</small></span>
              <small>{file.scope === "project" ? "Проект" : "Jupyter"}</small>
            </button>
          );
        })}
        {!files.length && <div role="status">{pending ? "Поиск файлов…"
          : matches?.incomplete ? "Поиск ограничен. Уточните путь." : "Файлы не найдены"}</div>}
      </div>, document.body)}
  </>;
}
