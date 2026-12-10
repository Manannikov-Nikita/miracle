import {
  Fragment,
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
  type TextStyleRun,
  type TextStyleSpec,
} from "../../shared/text-style";
import {
  applyTextRunStyle,
  isTextRunBoundary,
  textSegments,
  updateTextRuns,
} from "../../shared/text-runs";
import type { BoardArtifactEdit } from "../../shared/types";
import { rgbToHex } from "../colors/color-values";
import { fontFamilies } from "./text-fonts";
import {
  editorOffset,
  readTextSelection,
  restoreTextSelection,
  type TextEditorSelection,
} from "./text-editor-selection";
import TextSelectionToolbar from "./TextSelectionToolbar";
import "./text-block.css";

const stopPropagation = (event: SyntheticEvent) => event.stopPropagation();
type InlineStyle = Omit<TextStyleRun, "start" | "end">;

function runAppearance(run: InlineStyle): CSSProperties {
  return {
    color: run.textColor,
    fontSize: run.fontSize === undefined ? undefined : `${run.fontSize}px`,
    fontWeight: run.bold === undefined ? undefined : run.bold ? 700 : 400,
  };
}

function styled(run: InlineStyle) {
  return (
    run.textColor !== undefined ||
    run.fontSize !== undefined ||
    run.bold !== undefined
  );
}

function renderEditor(
  editor: HTMLElement,
  segments: ReturnType<typeof textSegments>,
  endsInNewline: boolean,
) {
  // The browser owns this subtree while typing and composing. React never
  // reconciles the browser's transient text nodes or element wrappers.
  const owner = editor.ownerDocument;
  const contents = owner.createDocumentFragment();
  for (const segment of segments) {
    if (styled(segment)) {
      const span = owner.createElement("span");
      span.textContent = segment.text;
      Object.assign(span.style, runAppearance(segment));
      contents.append(span);
    } else {
      contents.append(owner.createTextNode(segment.text));
    }
  }
  if (endsInNewline) contents.append(owner.createElement("br"));
  editor.replaceChildren(contents);
}

function computedTextColor(editor: HTMLElement) {
  const match = getComputedStyle(editor).color.match(
    /^rgb\((\d+), (\d+), (\d+)\)$/,
  );
  return (
    match &&
    rgbToHex({ r: Number(match[1]), g: Number(match[2]), b: Number(match[3]) })
  );
}

export default function TextBlockContent({
  text,
  textStyle,
  textRuns,
  editable,
  active = false,
  onChange,
  onFinishEditing,
  onHistory,
}: {
  text: string;
  textStyle?: TextStyleSpec;
  textRuns?: TextStyleRun[];
  editable: boolean;
  active?: boolean;
  onChange: (patch: Pick<BoardArtifactEdit, "text" | "textRuns">) => void;
  onFinishEditing?: () => void;
  onHistory?: (redo: boolean) => void;
}) {
  const spec = resolveTextStyle(textStyle);
  const [editing, setEditing] = useState(false);
  const isEditing = editable && (editing || active);
  const root = useRef<HTMLDivElement>(null);
  const editor = useRef<HTMLDivElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  const beforeEdit = useRef<TextEditorSelection | undefined>(undefined);
  const pendingSelection = useRef<TextEditorSelection | undefined>(undefined);
  const [selection, setSelection] = useState<TextEditorSelection>();
  const segments = useMemo(
    () => textSegments(text, textRuns),
    [text, textRuns],
  );

  useLayoutEffect(() => {
    if (isEditing) editor.current?.focus({ preventScroll: true });
    else {
      setEditing(false);
      setSelection(undefined);
      composing.current = false;
      pendingSelection.current = undefined;
      beforeEdit.current = undefined;
    }
  }, [isEditing]);

  useLayoutEffect(() => {
    const input = editor.current;
    if (!isEditing || !input || composing.current) return;
    const offsets = pendingSelection.current ??
      readTextSelection(input) ?? { start: text.length, end: text.length };
    pendingSelection.current = undefined;
    renderEditor(input, segments, text.endsWith("\n"));
    if (input.ownerDocument.activeElement === input)
      restoreTextSelection(input, offsets);
  }, [isEditing, text, segments]);

  function syncSelection() {
    const input = editor.current;
    if (
      !input ||
      composing.current ||
      input.ownerDocument.activeElement !== input
    )
      return;
    const current = readTextSelection(input);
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
    input.focus({ preventScroll: true });
    if (selection) {
      restoreTextSelection(
        input,
        collapse ? { start: selection.end, end: selection.end } : selection,
      );
      syncSelection();
    }
  }

  function applyStyle(patch: InlineStyle) {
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
        renderEditor(input, segments, text.endsWith("\n"));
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
    color: textStyle?.textColor ?? "var(--board-text)",
    fontSize: spec.fontSize,
    fontFamily: fontFamilies[spec.fontFamily],
    fontWeight: spec.bold ? 700 : 400,
    fontStyle: spec.italic ? "italic" : "normal",
    textDecoration: spec.underline ? "underline" : "none",
    textAlign: spec.textAlign,
    justifyContent:
      spec.verticalAlign === "top"
        ? "flex-start"
        : spec.verticalAlign === "bottom"
          ? "flex-end"
          : "center",
  };
  const selectedSegments = selection
    ? segments.filter(
        ({ start, end }) => start < selection.end && end > selection.start,
      )
    : [];
  const selectedFontSize = selectedSegments[0]?.fontSize ?? spec.fontSize;
  const selectedBold = selectedSegments[0]?.bold ?? spec.bold;
  const bold = selectedSegments.every(
    (segment) => (segment.bold ?? spec.bold) === selectedBold,
  )
    ? selectedBold
    : undefined;

  return (
    <div
      ref={root}
      className={`board-text-content${isEditing ? " board-text-editing" : ""}`}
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
          !onHistory ||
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
        if (key === "KeyZ" || (event.ctrlKey && key === "KeyY")) {
          event.preventDefault();
          event.stopPropagation();
          onHistory(key === "KeyY" || event.shiftKey);
        }
      }}
      onBlur={(event) => {
        const next = event.relatedTarget;
        const pickerId = toolbar.current
          ?.querySelector(".miracle-color-trigger")
          ?.getAttribute("aria-controls");
        const picker =
          pickerId &&
          event.currentTarget.ownerDocument.getElementById(pickerId);
        if (
          !(next instanceof Node) ||
          (!event.currentTarget.contains(next) &&
            !toolbar.current?.contains(next) &&
            !(picker && picker.contains(next)))
        )
          finishEditing();
      }}
    >
      {isEditing ? (
        <div
          key="editor"
          ref={editor}
          className="board-text-editor nodrag nopan nowheel nokey"
          role="textbox"
          aria-label="Текст блока"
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
            } else if ((event.ctrlKey || event.metaKey) && !event.altKey) {
              const key = /^[a-z]$/i.test(event.key)
                ? `Key${event.key.toUpperCase()}`
                : event.code;
              if (key === "KeyB") {
                event.preventDefault();
                if (selection) applyStyle({ bold: bold !== true });
              }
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
        <div key="preview" className="board-text-value">
          {segments.map((segment) =>
            styled(segment) ? (
              <span style={runAppearance(segment)} key={segment.start}>
                {segment.text}
              </span>
            ) : (
              <Fragment key={segment.start}>{segment.text}</Fragment>
            ),
          )}
          {text.endsWith("\n") && <br />}
        </div>
      )}
      {isEditing &&
        editor.current &&
        selection &&
        selectedSegments.length > 0 && (
          <TextSelectionToolbar
            editor={editor.current}
            toolbar={toolbar}
            selection={selection}
            color={
              selectedSegments[0].textColor ??
              textStyle?.textColor ??
              (computedTextColor(editor.current) || spec.textColor)
            }
            fontSize={
              selectedSegments.every(
                (segment) =>
                  (segment.fontSize ?? spec.fontSize) === selectedFontSize,
              )
                ? selectedFontSize
                : undefined
            }
            bold={bold}
            onChange={applyStyle}
            onReturnToEditor={focusEditor}
            onFinish={() => finishEditing(true)}
          />
        )}
    </div>
  );
}
