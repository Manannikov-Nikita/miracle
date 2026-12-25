import {
  Eraser,
  TextB,
  TextItalic,
  TextStrikethrough,
  TextUnderline,
} from "@phosphor-icons/react";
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
import FontSelect from "../components/FontSelect";
import type { TextRunPatch } from "../../shared/text-runs";
import type { TextStyleRun } from "../../shared/text-style";
import {
  textSelectionRange,
  type TextEditorSelection,
} from "./text-editor-selection";

type InlineStyle = Omit<TextStyleRun, "start" | "end">;
export const selectionMarks = [
  { style: "bold", label: "Жирный шрифт выделения", Icon: TextB, key: "B" },
  { style: "italic", label: "Курсив", Icon: TextItalic, key: "I" },
  { style: "underline", label: "Подчёркнутый", Icon: TextUnderline, key: "U" },
  {
    style: "strikethrough",
    label: "Зачёркнутый",
    Icon: TextStrikethrough,
    key: "Shift+X",
  },
] as const;
const stop = (event: SyntheticEvent) => event.stopPropagation();
const highlightName = "miracle-board-text-selection";

export default function TextSelectionToolbar({
  editor,
  toolbar,
  selection,
  baseColor,
  color,
  mixedColor,
  fontSize,
  fontFamily,
  marks,
  canReset,
  onReset,
  onChange,
  onReturnToEditor,
  onFinish,
}: {
  editor: HTMLElement;
  toolbar: RefObject<HTMLDivElement | null>;
  selection: TextEditorSelection;
  baseColor: string;
  color?: string;
  mixedColor: boolean;
  fontSize?: number;
  fontFamily: InlineStyle["fontFamily"];
  marks: Pick<InlineStyle, (typeof selectionMarks)[number]["style"]>;
  canReset: boolean;
  onReset: () => void;
  onChange: (patch: TextRunPatch) => void;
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
    resize.observe(panel);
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
      onMouseDown={(event) => {
        event.stopPropagation();
        // A button press can blur the editor before click opens the dialog.
        // Keep focus until then, without affecting controls in the portal.
        const button = (event.target as Element).closest("button");
        if (
          event.button === 0 &&
          button &&
          event.currentTarget.contains(button) &&
          (editor.ownerDocument.activeElement === editor ||
            button.getAttribute("aria-haspopup") === "dialog")
        )
          event.preventDefault();
      }}
      onClick={stop}
      onDoubleClick={stop}
      onContextMenu={stop}
      onWheel={stop}
      onCopy={stop}
      onCut={stop}
      onPaste={stop}
    >
      <FontSelect
        className="board-text-format-font"
        aria-label="Шрифт выделенного текста"
        value={fontFamily ?? ""}
        placeholder="Разные"
        onValueChange={(fontFamily) => onChange({ fontFamily })}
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
      <span className="board-text-format-divider" aria-hidden="true" />
      {selectionMarks.map(({ style, label, Icon, key }) => (
        <button
          type="button"
          key={style}
          className="board-text-format-action"
          aria-label={label}
          aria-pressed={marks[style] ?? "mixed"}
          aria-keyshortcuts={`Meta+${key} Control+${key}`}
          title={`${label} (⌘/Ctrl+${key})`}
          onClick={() => onChange({ [style]: marks[style] !== true })}
        >
          <Icon
            size={16}
            weight={style === "bold" ? "bold" : "regular"}
            aria-hidden="true"
          />
        </button>
      ))}
      <span className="board-text-format-divider" aria-hidden="true" />
      <ColorPicker
        beside={toolbar}
        value={color ?? baseColor}
        mixed={mixedColor}
        label="Цвет выделенного текста"
        defaultOption={{
          color: baseColor,
          label: "Авто",
          selected: !mixedColor && color === undefined,
          onSelect: () => onChange({ textColor: null }),
        }}
        onChange={(textColor) => onChange({ textColor })}
      />
      <button
        type="button"
        className="board-text-format-action"
        aria-label="Сбросить форматирование"
        aria-disabled={!canReset}
        title="Вернуть стиль блока (⌘/Ctrl+\)"
        onClick={onReset}
      >
        <Eraser size={16} aria-hidden="true" />
      </button>
    </div>,
    editor.ownerDocument.body,
  );
}
