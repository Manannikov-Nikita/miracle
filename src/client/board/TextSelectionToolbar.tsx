import { TextB } from "@phosphor-icons/react";
import {
  useLayoutEffect,
  useState,
  type KeyboardEvent,
  type RefObject,
  type SyntheticEvent,
} from "react";
import { createPortal } from "react-dom";
import ColorPicker from "../colors/ColorPicker";
import { clamp } from "../colors/color-values";
import type { TextStyleRun } from "../../shared/text-style";
import {
  textSelectionRange,
  type TextEditorSelection,
} from "./text-editor-selection";

type InlineStyle = Omit<TextStyleRun, "start" | "end">;
const stop = (event: SyntheticEvent) => event.stopPropagation();
const highlightName = "miracle-board-text-selection";

export default function TextSelectionToolbar({
  editor,
  toolbar,
  selection,
  color,
  fontSize,
  bold,
  onChange,
  onReturnToEditor,
  onFinish,
}: {
  editor: HTMLElement;
  toolbar: RefObject<HTMLDivElement | null>;
  selection: TextEditorSelection;
  color: string;
  fontSize?: number;
  bold?: boolean;
  onChange: (patch: InlineStyle) => void;
  onReturnToEditor: (collapse?: boolean) => void;
  onFinish: () => void;
}) {
  const [sizeDraft, setSizeDraft] = useState(fontSize?.toString() ?? "");
  useLayoutEffect(
    () => setSizeDraft(fontSize?.toString() ?? ""),
    [fontSize, selection.start, selection.end],
  );

  useLayoutEffect(() => {
    const panel = toolbar.current;
    if (!panel) return;
    const view = editor.ownerDocument.defaultView!;
    const highlights = view.CSS?.highlights;
    const highlight =
      highlights && typeof Highlight === "function"
        ? new Highlight()
        : undefined;
    if (highlight) highlights.set(highlightName, highlight);
    const place = () => {
      const range = textSelectionRange(editor, selection);
      highlight?.clear();
      highlight?.add(range);
      const selected = range.getBoundingClientRect?.();
      const anchor =
        selected && (selected.width || selected.height)
          ? selected
          : editor.getBoundingClientRect();
      const bounds = panel.getBoundingClientRect();
      const viewport = view.visualViewport;
      const left = viewport?.offsetLeft ?? 0;
      const top = viewport?.offsetTop ?? 0;
      const right = left + (viewport?.width ?? view.innerWidth);
      const bottom = top + (viewport?.height ?? view.innerHeight);
      const margin = 8;
      const above = anchor.top - bounds.height - margin;
      panel.style.left = `${clamp((anchor.left + anchor.right - bounds.width) / 2, left + margin, Math.max(left + margin, right - bounds.width - margin))}px`;
      panel.style.top = `${clamp(above >= top + margin ? above : anchor.bottom + margin, top + margin, Math.max(top + margin, bottom - bounds.height - margin))}px`;
    };
    place();
    const flowViewport = editor.closest(".react-flow__viewport");
    const mutations = new MutationObserver(place);
    if (flowViewport)
      mutations.observe(flowViewport, {
        attributes: true,
        attributeFilter: ["style"],
      });
    mutations.observe(editor, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    const resize = new ResizeObserver(place);
    resize.observe(editor);
    view.addEventListener("resize", place);
    view.addEventListener("scroll", place, true);
    view.visualViewport?.addEventListener("resize", place);
    view.visualViewport?.addEventListener("scroll", place);
    return () => {
      if (highlight && highlights.get(highlightName) === highlight)
        highlights.delete(highlightName);
      mutations.disconnect();
      resize.disconnect();
      view.removeEventListener("resize", place);
      view.removeEventListener("scroll", place, true);
      view.visualViewport?.removeEventListener("resize", place);
      view.visualViewport?.removeEventListener("scroll", place);
    };
  }, [editor, selection, toolbar]);

  function commitSize() {
    const size = Number(sizeDraft);
    if (size >= 8 && size <= 144 && size !== fontSize)
      onChange({ fontSize: size });
    else setSizeDraft(fontSize?.toString() ?? "");
  }

  function handleKeys(event: KeyboardEvent<HTMLDivElement>) {
    event.stopPropagation();
    if (event.key === "Escape") {
      event.preventDefault();
      onFinish();
    } else if (event.key === "Tab") {
      const controls = [
        ...event.currentTarget.querySelectorAll("button,input"),
      ];
      if (
        event.shiftKey
          ? event.target === controls[0]
          : event.target === controls.at(-1)
      ) {
        event.preventDefault();
        onReturnToEditor(!event.shiftKey);
      }
    }
  }

  return createPortal(
    <div
      ref={toolbar}
      className="board-text-format nodrag nopan nowheel nokey"
      role="toolbar"
      aria-label="Форматирование выделения"
      onKeyDownCapture={(event) => {
        if (
          event.key === "Tab" &&
          event.currentTarget.contains(event.target as Node)
        )
          handleKeys(event);
      }}
      onKeyDown={handleKeys}
      onKeyUp={stop}
      onPointerDown={stop}
      onPointerUp={stop}
      onMouseDown={stop}
      onClick={stop}
      onDoubleClick={stop}
      onContextMenu={stop}
      onWheel={stop}
      onCopy={stop}
      onCut={stop}
      onPaste={stop}
    >
      <ColorPicker
        value={color}
        compact
        label="Цвет выделенного текста"
        confirmation={{ label: "Применить" }}
        onChange={(textColor) => onChange({ textColor })}
      />
      <label className="board-text-format-size">
        <input
          type="number"
          aria-label="Размер выделенного текста"
          min={8}
          max={144}
          step="any"
          placeholder="—"
          value={sizeDraft}
          onChange={(event) => setSizeDraft(event.currentTarget.value)}
          onBlur={commitSize}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              onReturnToEditor();
            }
          }}
        />
        <span aria-hidden="true">px</span>
      </label>
      <button
        type="button"
        className="board-text-format-bold"
        aria-label="Жирный шрифт выделения"
        aria-pressed={bold ?? "mixed"}
        title="Жирный шрифт выделения"
        onMouseDown={(event) => {
          if (editor.ownerDocument.activeElement === editor)
            event.preventDefault();
        }}
        onClick={() => onChange({ bold: bold !== true })}
      >
        <TextB size={16} weight="bold" aria-hidden="true" />
      </button>
    </div>,
    editor.ownerDocument.body,
  );
}
