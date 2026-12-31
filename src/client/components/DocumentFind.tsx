import { useEffectEvent, useLayoutEffect, type RefObject } from "react";
import { CaretDown, CaretUp, MagnifyingGlass, X } from "@phosphor-icons/react";
import { IconButton } from "./UI";
import "./document-find.css";

// Tab headers live outside the editor (sometimes in a different React portal).
// Handle the native event before Monaco, CodeMirror or the browser consumes it.
export function useDocumentFindShortcut(
  root: RefObject<HTMLElement | null>,
  enabled: boolean,
  open: () => void,
) {
  const handle = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
      event.metaKey === event.ctrlKey || event.shiftKey || event.altKey ||
      (event.code !== "KeyF" && event.key.toLowerCase() !== "f")
    ) return;
    const editor = root.current;
    if (!editor || editor.closest("[hidden], [inert]")) return;
    const target = event.target instanceof Element ? event.target : document.activeElement;
    if (!editor.contains(target)) {
      const heading = editor.closest(".pane-host")?.querySelector(".column-heading");
      if (!heading || heading.getAttribute("data-active-column") === "false" ||
          (target !== document.body && !heading.contains(target))) return;
      if (document.querySelector('[role="dialog"]:not([data-state="closed"]), [role="alertdialog"], [role="menu"][data-state="open"], [role="listbox"][data-state="open"]')) return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) open();
  });
  useLayoutEffect(() => {
    if (!enabled) return;
    window.addEventListener("keydown", handle, true);
    return () => window.removeEventListener("keydown", handle, true);
  }, [enabled]);
}

export function DocumentFindBar({
  scope, field, query, pending, current, count, onQueryChange, onStep, onClose,
}: {
  scope: string;
  field: RefObject<HTMLInputElement | null>;
  query: string;
  pending: boolean;
  current: number;
  count: number;
  onQueryChange: (value: string) => void;
  onStep: (delta: number) => void;
  onClose: () => void;
}) {
  useLayoutEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, [field]);
  const ready = !pending && count > 0;
  const status = !query ? "" : pending ? "Поиск…" : count ? `${current + 1} из ${count}` : "Нет совпадений";
  function step(delta: number) {
    field.current?.focus();
    if (ready) onStep(delta);
  }
  return (
    <div className="document-find-anchor">
      <div
        className="document-find search-field"
        role="search"
        aria-label={`Поиск в ${scope}`}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
          if (event.key === "Escape") {
            event.preventDefault();
            onClose();
          } else if (event.key === "Enter" && event.target === field.current) {
            event.preventDefault();
            step(event.shiftKey ? -1 : 1);
          }
        }}
      >
        <MagnifyingGlass
          size={14}
          aria-hidden="true"
          data-tooltip={`Найти в ${scope}`}
          data-shortcut="Mod+F"
        />
        <input
          ref={field}
          aria-label={`Найти в ${scope}`}
          placeholder="Найти"
          spellCheck={false}
          autoComplete="off"
          maxLength={200}
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
        />
        <span role="status" aria-label={status} title={status} data-empty={!!query && !pending && !count || undefined}>
          {!query ? "" : pending ? "…" : `${current + 1}/${count}`}
        </span>
        <IconButton label="Предыдущее совпадение" data-shortcut="Shift+Enter" disabled={!ready} onClick={() => step(-1)}>
          <CaretUp size={15} />
        </IconButton>
        <IconButton label="Следующее совпадение" data-shortcut="Enter" disabled={!ready} onClick={() => step(1)}>
          <CaretDown size={15} />
        </IconButton>
        <IconButton label={`Закрыть поиск в ${scope}`} data-shortcut="Escape" onClick={onClose}>
          <X size={15} />
        </IconButton>
      </div>
    </div>
  );
}
