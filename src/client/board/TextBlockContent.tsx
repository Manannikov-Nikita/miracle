import {
  Fragment,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type SyntheticEvent,
} from "react";
import {
  BOARD_TEXT_LIMIT,
  resolveTextStyle,
  textRunStyleKeys,
  type TextStyleRun,
  type TextStyleSpec,
} from "../../shared/text-style";
import {
  applyTextRunStyle,
  isTextRunBoundary,
  textSegments,
  updateTextRuns,
  type TextRunPatch,
} from "../../shared/text-runs";
import type { BoardArtifactEdit, BoardNodeData } from "../../shared/types";
import { resolveShape } from "../../shared/shapes";
import { formatShapeText, formatTextBlock, resetBlockText } from "./text-format";
import { rgbToHex } from "../colors/color-values";
import { resolveRoleColor } from "../../shared/color-roles";
import { BoardActions } from "./board-actions";
import {
  blockFont,
  renderTextSegments,
  runAppearance,
  shapeTextInset,
  styled,
  textInsets,
  textLineLayout,
} from "./text-block-layout";
import { bodyTextStyle, useFonts } from "../font-preferences";
import {
  editorOffset,
  readTextSelection,
  restoreTextSelection,
  textSelectionRange,
  type TextEditorSelection,
} from "./text-editor-selection";
import TextSelectionToolbar, { selectionMarks } from "./TextSelectionToolbar";
import "./text-block.css";

const stopPropagation = (event: SyntheticEvent) => event.stopPropagation();
type InlineStyle = Omit<TextStyleRun, "start" | "end">;
const resetPatch: TextRunPatch = Object.fromEntries(
  textRunStyleKeys.map((key) => [key, null]),
);

function computedTextColor(editor: HTMLElement) {
  const match = getComputedStyle(editor).color.match(
    /^rgb\((\d+), (\d+), (\d+)\)$/,
  );
  return (
    match &&
    rgbToHex({ r: Number(match[1]), g: Number(match[2]), b: Number(match[3]) })
  );
}

export type TextFormatTarget = {
  data: BoardNodeData;
  selected: boolean;
  ink?: string;
};
export type TextEdit = Pick<BoardArtifactEdit, "text" | "textRuns" | "textStyle" | "shape" | "color">;

export default function TextBlockContent({
  block,
  shapeText,
  shapeShortSide,
  text,
  label = "Текст блока",
  textStyle,
  textRuns,
  editable,
  active = false,
  onChange,
  onFinishEditing,
  onHistory,
}: {
  block?: TextFormatTarget;
  shapeText?: ReturnType<typeof resolveShape>;
  shapeShortSide?: number;
  text: string;
  label?: string;
  textStyle?: TextStyleSpec;
  textRuns?: TextStyleRun[];
  editable: boolean;
  active?: boolean;
  onChange: (patch: TextEdit) => void;
  onFinishEditing?: () => void;
  onHistory?: (redo: boolean) => void;
}) {
  const fonts = useFonts();
  const fontFamily = textStyle?.fontFamily ?? fonts.text;
  const spec = resolveTextStyle({ ...textStyle, fontFamily });
  const [editing, setEditing] = useState(false);
  const isEditing = editable && (editing || active);
  const root = useRef<HTMLDivElement>(null);
  const editor = useRef<HTMLDivElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  const beforeEdit = useRef<TextEditorSelection | undefined>(undefined);
  const pendingSelection = useRef<TextEditorSelection | undefined>(undefined);
  const [selection, setSelection] = useState<TextEditorSelection>();
  const lastSelection = useRef<TextEditorSelection | undefined>(undefined);
  const segments = useMemo(
    () => textSegments(text, textRuns),
    [text, textRuns],
  );
  const { roleColors, presentation } = useContext(BoardActions);
  const layout = useMemo(() => {
    // Both the contenteditable DOM and preview use this layout. Selection
    // changes and edits still operate on the original role-valued segments.
    const painted = roleColors && segments.some(s => s.textColor?.startsWith("role:"))
      ? segments.map(s => s.textColor
          ? { ...s, textColor: resolveRoleColor(s.textColor, roleColors) }
          : s)
      : segments;
    return textLineLayout(painted, spec.fontSize);
  }, [segments, spec.fontSize, roleColors]);
  const contentStyle = {
    ...textInsets(textStyle?.padding),
    fontSize: layout.fontSize,
  };
  // CSS cannot undo a decoration painted by a parent on just one child.
  const inlineUnderline =
    spec.underline && segments.some((run) => run.underline !== undefined);

  useLayoutEffect(() => {
    if (isEditing) editor.current?.focus({ preventScroll: true });
    else {
      setEditing(false);
      setSelection(undefined);
      composing.current = false;
      pendingSelection.current = undefined;
      lastSelection.current = undefined;
      beforeEdit.current = undefined;
    }
  }, [isEditing]);

  useLayoutEffect(() => {
    const input = editor.current;
    if (!isEditing || !input || composing.current) return;
    const offsets = pendingSelection.current ??
      readTextSelection(input) ?? lastSelection.current ?? { start: text.length, end: text.length };
    lastSelection.current = offsets;
    pendingSelection.current = undefined;
    renderTextSegments(input, layout, inlineUnderline);
    if (input.ownerDocument.activeElement === input)
      restoreTextSelection(input, offsets);
  }, [isEditing, text, layout, inlineUnderline]);

  // Native selection disappears while focus is in a font or color popup.
  useLayoutEffect(() => {
    const input = editor.current;
    const highlights = input?.ownerDocument.defaultView?.CSS?.highlights;
    if (!input || !selection || !highlights || typeof Highlight !== "function") return;
    const highlight = new Highlight(textSelectionRange(input, selection));
    const name = "miracle-board-text-selection";
    highlights.set(name, highlight);
    return () => {
      if (highlights.get(name) === highlight) highlights.delete(name);
    };
  }, [selection, layout, inlineUnderline, isEditing]);

  function syncSelection() {
    const input = editor.current;
    if (
      !input ||
      composing.current ||
      input.ownerDocument.activeElement !== input
    )
      return;
    const current = readTextSelection(input);
    if (current) lastSelection.current = current;
    setSelection((previous) => {
      if (!current || current.start === current.end) return undefined;
      return previous?.start === current.start &&
        previous?.end === current.end &&
        previous?.backwards === current.backwards
        ? previous
        : current;
    });
  }

  useLayoutEffect(() => {
    const input = editor.current;
    if (!isEditing || !input) return;
    input.ownerDocument.addEventListener("selectionchange", syncSelection);
    return () =>
      input.ownerDocument.removeEventListener("selectionchange", syncSelection);
  }, [isEditing]);

  function finishEditing(focusCanvas = false) {
    setSelection(undefined);
    setEditing(false);
    onFinishEditing?.();
    if (focusCanvas)
      root.current
        ?.closest<HTMLElement>(".board-workspace")
        ?.focus({ preventScroll: true });
  }

  function focusEditor(collapse = false) {
    const input = editor.current;
    if (!input) return;
    const offsets = selection ?? lastSelection.current;
    input.focus({ preventScroll: true });
    if (offsets) {
      restoreTextSelection(
        input,
        collapse ? { start: offsets.end, end: offsets.end } : offsets,
      );
      syncSelection();
    }
  }

  function applyStyle(patch: TextRunPatch) {
    if (!editable || !selection) return;
    const nextRuns = applyTextRunStyle(
      text,
      textRuns,
      selection.start,
      selection.end,
      patch,
    );
    if (nextRuns.length || textRuns?.length)
      onChange({ textRuns: nextRuns.length ? nextRuns : undefined });
  }

  function changeText(next: string, range?: TextEditorSelection) {
    if (!editable || next === text) return;
    if (next.length > BOARD_TEXT_LIMIT) {
      const input = editor.current;
      if (input) {
        renderTextSegments(input, layout, inlineUnderline);
        if (range) restoreTextSelection(input, range);
      }
      return;
    }
    const nextRuns = updateTextRuns(text, next, textRuns, range);
    onChange({
      text: next,
      ...(textRuns?.length || nextRuns.length
        ? { textRuns: nextRuns.length ? nextRuns : undefined }
        : {}),
    });
  }

  function insertText(value: string) {
    const input = editor.current;
    if (!input || !value) return;
    const offsets = readTextSelection(input);
    if (!offsets) return;
    const normalized = value.replace(/\r\n?/g, "\n");
    const length = Math.min(
      normalized.length,
      Math.max(0, BOARD_TEXT_LIMIT - text.length + offsets.end - offsets.start),
    );
    const inserted = normalized.slice(
      0,
      isTextRunBoundary(normalized, length) ? length : length - 1,
    );
    if (!inserted) return;
    const next =
      text.slice(0, offsets.start) + inserted + text.slice(offsets.end);
    const caret = offsets.start + inserted.length;
    if (next === text) {
      restoreTextSelection(input, { start: caret, end: caret });
    } else {
      pendingSelection.current = { start: caret, end: caret };
      changeText(next, offsets);
    }
    setSelection(undefined);
  }

  function readEdit(input: HTMLElement) {
    const range = beforeEdit.current;
    beforeEdit.current = undefined;
    if (input.textContent === text) return;
    pendingSelection.current = readTextSelection(input);
    setSelection(undefined);
    changeText(input.textContent ?? "", range);
  }

  useLayoutEffect(() => {
    const input = editor.current;
    if (!isEditing || !input) return;
    const handleBeforeInput = (event: InputEvent) => {
      const kind = event.inputType;
      if (kind === "insertParagraph" || kind === "insertLineBreak") {
        event.preventDefault();
        insertText("\n");
      } else if (kind === "historyUndo" || kind === "historyRedo") {
        if (onHistory) {
          event.preventDefault();
          onHistory(kind === "historyRedo");
        }
      } else if (
        kind.startsWith("format") ||
        kind === "insertFromDrop" ||
        kind === "insertFromPaste"
      ) {
        event.preventDefault();
      } else if (!composing.current || !beforeEdit.current) {
        const range = event.getTargetRanges?.()[0];
        beforeEdit.current =
          range &&
          input.contains(range.startContainer) &&
          input.contains(range.endContainer)
            ? {
                start: editorOffset(
                  input,
                  range.startContainer,
                  range.startOffset,
                ),
                end: editorOffset(input, range.endContainer, range.endOffset),
              }
            : readTextSelection(input);
      }
    };
    input.addEventListener("beforeinput", handleBeforeInput);
    return () => input.removeEventListener("beforeinput", handleBeforeInput);
  });

  const appearance: CSSProperties = {
    inset: shapeText && shapeTextInset(shapeText),
    color: textStyle?.textColor ?? "var(--board-text)",
    ...blockFont(spec),
    backgroundColor: textStyle?.background,
    textDecoration: spec.underline && !inlineUnderline ? "underline" : "none",
    textAlign: spec.textAlign,
    justifyContent:
      spec.verticalAlign === "top"
        ? "flex-start"
        : spec.verticalAlign === "bottom"
          ? "flex-end"
          : "center",
  };
  const range = isEditing ? selection : undefined;
  const showBar = editable && (block ? (block.selected || isEditing) : !!range);
  const selectedSegments = range
    ? segments.filter(({ start, end }) => start < range.end && end > range.start)
    : showBar ? segments : [];
  const shape = block?.data.kind === "shape" ? block.data.shape ?? { type: "rectangle" as const } : undefined;
  const note = block?.data.kind === "note" ? block.data : undefined;
  const partialSelection = !!range && (range.start > 0 || range.end < text.length);
  const rawStyle = shape ?? block?.data.textStyle;
  const baseColor = range
    ? textStyle?.textColor ?? ((editor.current && computedTextColor(editor.current)) || spec.textColor)
    : shape ? resolveShape({ ...shape, textColor: undefined }, block?.ink).textColor
    : block?.ink ?? spec.textColor;
  const firstColor = selectedSegments[0]?.textColor ?? (range ? undefined : rawStyle?.textColor);
  function common<K extends keyof InlineStyle>(
    key: K,
    base: Required<InlineStyle>[K],
  ) {
    const first = selectedSegments[0]?.[key] ?? base;
    return selectedSegments.every((run) => (run[key] ?? base) === first)
      ? first
      : undefined;
  }
  const marks = {
    bold: common("bold", spec.bold),
    italic: common("italic", spec.italic),
    underline: common("underline", spec.underline),
    strikethrough: common("strikethrough", false),
  };
  const body = bodyTextStyle(fonts, shape ? "shape" : "text", presentation);
  const canReset = range ? selectedSegments.some(styled)
    : note ? !!textRuns?.length || !!note.textStyle
    : !!textRuns?.length ||
    spec.fontSize !== body.fontSize || spec.fontFamily !== body.fontFamily ||
    spec.bold || spec.italic || spec.underline || !!rawStyle?.textColor ||
    spec.textAlign !== (shape ? "center" : "left") ||
    spec.verticalAlign !== (shape ? "middle" : "top") || !!block?.data.textStyle?.background;

  function changeBlock(patch: TextStyleSpec) {
    if (!editable || !block) return;
    onChange(shape ? formatShapeText(block.data, patch) : formatTextBlock(block.data, patch));
  }
  function changeFormat(patch: TextStyleSpec & { strikethrough?: boolean }) {
    if (note && "fontSize" in patch && patch.fontSize === undefined) {
      // A fragment inherits the note size. Selecting all also releases the note's size limit.
      if (partialSelection) applyStyle({ fontSize: null });
      else changeBlock(patch);
    } else if (range) applyStyle("textColor" in patch ? { textColor: patch.textColor ?? null } : patch);
    else changeBlock(patch);
  }
  function resetStyle() {
    if (!canReset) return;
    if (range) applyStyle(resetPatch);
    else if (editable && block) onChange(resetBlockText(block.data, body));
  }

  return (
    <div
      ref={root}
      className={`board-text-content${shapeText ? " board-shape-text-area" : ""}${isEditing ? " board-text-editing" : ""}`}
      style={appearance}
      onDoubleClick={(event) => {
        if (!editable || onFinishEditing || event.button !== 0 || event.ctrlKey)
          return;
        event.stopPropagation();
        setEditing(true);
      }}
      onKeyDownCapture={(event) => {
        const target = event.target as HTMLElement;
        if (
          event.nativeEvent.isComposing ||
          composing.current ||
          event.altKey ||
          !(event.ctrlKey || event.metaKey) ||
          (target !== editor.current &&
            !(target.closest("button") && toolbar.current?.contains(target)))
        )
          return;
        const key = /^[a-z]$/i.test(event.key)
          ? `Key${event.key.toUpperCase()}`
          : event.code;
        if (
          onHistory &&
          (key === "KeyZ" || (event.ctrlKey && key === "KeyY"))
        ) {
          event.preventDefault();
          event.stopPropagation();
          onHistory(key === "KeyY" || event.shiftKey);
        } else if (showBar) {
          const shortcut =
            (event.shiftKey ? "Shift+" : "") + key.replace(/^Key/, "");
          const mark = selectionMarks.find(
            (item) => item.key === shortcut,
          )?.style;
          if ((mark && (range || mark !== "strikethrough")) || shortcut === "Backslash") {
            event.preventDefault();
            event.stopPropagation();
            if (mark) changeFormat({ [mark]: marks[mark] !== true });
            else resetStyle();
          }
        }
      }}
      onBlur={(event) => {
        // React bubbles blur from portalled controls, including the palette
        // list inside the color dialog. Radix manages focus until they close.
        if (
          !event.currentTarget.contains(event.target) &&
          !toolbar.current?.contains(event.target)
        )
          return;
        const next = event.relatedTarget;
        if (next instanceof Node) {
          if (
            event.currentTarget.contains(next) ||
            toolbar.current?.contains(next)
          )
            return;
          // Both the font list and the color dialog render in a portal.
          for (const trigger of toolbar.current?.querySelectorAll(
            "[aria-controls]",
          ) ?? []) {
            const popup = trigger.ownerDocument.getElementById(
              trigger.getAttribute("aria-controls")!,
            );
            if (popup?.contains(next)) return;
          }
        }
        finishEditing();
      }}
    >
      {isEditing ? (
        <div
          key="editor"
          ref={editor}
          className={`board-text-editor nodrag nopan nowheel nokey${shapeText ? " board-shape-editor" : ""}`}
          style={contentStyle}
          role="textbox"
          aria-label={label}
          aria-multiline="true"
          contentEditable
          onInput={(event) => {
            if (!composing.current) readEdit(event.currentTarget);
          }}
          onCompositionStart={() => {
            composing.current = true;
            setSelection(undefined);
          }}
          onCompositionEnd={(event) => {
            composing.current = false;
            readEdit(event.currentTarget);
          }}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.nativeEvent.isComposing || composing.current) return;
            if (event.key === "Escape") {
              event.preventDefault();
              finishEditing(true);
            } else if (
              event.key === "Tab" &&
              !event.shiftKey &&
              toolbar.current
            ) {
              event.preventDefault();
              toolbar.current
                .querySelector<HTMLButtonElement>("button")
                ?.focus();
            }
          }}
          onKeyUp={(event) => {
            event.stopPropagation();
            syncSelection();
          }}
          onPointerDown={stopPropagation}
          onPointerUp={(event) => {
            event.stopPropagation();
            syncSelection();
          }}
          onMouseDown={stopPropagation}
          onMouseUp={stopPropagation}
          onClick={stopPropagation}
          onDoubleClick={stopPropagation}
          onCopy={stopPropagation}
          onCut={stopPropagation}
          onPaste={(event) => {
            event.preventDefault();
            event.stopPropagation();
            insertText(event.clipboardData?.getData("text/plain") ?? "");
          }}
        />
      ) : (
        <div key="preview" className={shapeText ? "board-text-value board-shape-text" : "board-text-value"} style={contentStyle}>
          {layout.runs.map((segment) =>
            inlineUnderline || styled(segment) ? (
              <span
                style={runAppearance(segment, inlineUnderline)}
                key={segment.start}
              >
                {segment.text}
              </span>
            ) : (
              <Fragment key={segment.start}>{segment.text}</Fragment>
            ),
          )}
          {layout.trailingSize !== undefined && <br style={{ fontSize: layout.trailingSize }} />}
        </div>
      )}
      {showBar && (
        <TextSelectionToolbar
          anchor={root}
          toolbar={toolbar}
          selection={range}
          baseColor={baseColor}
          color={firstColor}
          mixedColor={selectedSegments.some(run =>
            (run.textColor ?? (range ? undefined : rawStyle?.textColor)) !== firstColor)}
          fontSize={common("fontSize", note?.textStyle?.fontSize ?? spec.fontSize)}
          fontFamily={common("fontFamily", spec.fontFamily)}
          alignment={spec}
          background={block?.data.textStyle?.background}
          note={note && {
            color: note.color,
            presentation,
            autoSize: (partialSelection || note.textStyle?.fontSize === undefined) &&
              !selectedSegments.some(run => run.fontSize !== undefined),
            onChange: color => onChange({ color }),
          }}
          shape={shape}
          shapeShortSide={shapeShortSide}
          ink={block?.ink}
          onShapeChange={(shape) => onChange({ shape })}
          marks={marks}
          canReset={canReset}
          onReset={resetStyle}
          onChange={changeFormat}
          onReturnToEditor={isEditing ? focusEditor : undefined}
          onFinish={() => finishEditing(true)}
        />
      )}
    </div>
  );
}
