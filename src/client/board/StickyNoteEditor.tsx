import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { TextStyleRun, TextStyleSpec } from "../../shared/types";
import { textSegments } from "../../shared/text-runs";
import { useBoardFont } from "../font-preferences";
import { maxNoteFont, observeNoteFit } from "./sticky-note-fit";
import { renderTextSegments, textLineLayout } from "./text-block-layout";
import { fontStack } from "./text-fonts";
import TextBlockContent, { type TextEdit, type TextFormatTarget } from "./TextBlockContent";

/** Fit unstyled text to the note while preserving explicit sizes on styled runs. */
export default function StickyNoteEditor({
  value,
  block,
  textStyle,
  textRuns,
  readOnly,
  active = false,
  onChange,
  onHistory,
  onFinishEditing,
  measureOnMount = true,
}: {
  value: string;
  block?: TextFormatTarget;
  textStyle?: TextStyleSpec;
  textRuns?: TextStyleRun[];
  readOnly: boolean;
  active?: boolean;
  onChange: (patch: TextEdit) => void;
  onHistory?: (redo: boolean) => void;
  onFinishEditing?: () => void;
  measureOnMount?: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLDivElement>(null);
  const measureText = measureOnMount || active;
  const defaultFont = useBoardFont("text");
  const {
    fontFamily = defaultFont, fontSize: limit = maxNoteFont, bold, italic, underline,
    textAlign = "center", verticalAlign = "middle", textColor,
  } = textStyle ?? {};
  const [fontSize, setFontSize] = useState(limit);
  const [overflow, setOverflow] = useState(false);
  const runs = useMemo(() => textSegments(value, textRuns), [value, textRuns]);

  useLayoutEffect(() => {
    const container = host.current;
    const mirror = measure.current;
    if (!measureText || !container || !mirror) return;
    // Plain text needs only a font-size change per probe. For mixed sizes
    // match the editor's line boxes, including breaks after a styled run.
    const sized = runs.some(run => run.fontSize !== undefined);
    if (!sized) {
      renderTextSegments(mirror, { runs, fontSize: limit, trailingSize: undefined }, false);
      if (!value || value.endsWith("\n")) mirror.append(mirror.ownerDocument.createElement("br"));
    }
    return observeNoteFit(container, mirror, (next) => {
      setFontSize(next.fontSize);
      setOverflow(next.overflow);
    }, limit, sized ? size => {
      const layout = textLineLayout(runs, size);
      mirror.style.fontSize = layout.fontSize + "px";
      renderTextSegments(mirror, layout, false);
    } : undefined);
  }, [value, runs, fontFamily, bold, italic, textAlign, limit, measureText]);

  return (
    <div className="board-sticky-editor" ref={host}
      style={{ alignItems: verticalAlign === "top" ? "flex-start" : verticalAlign === "bottom" ? "flex-end" : "center" }}
    >
      {measureText && (
        <div
          className="board-note-measure"
          ref={measure}
          style={{
            fontFamily: fontStack(fontFamily), fontWeight: bold ? 700 : 400,
            fontStyle: italic ? "italic" : "normal", textAlign,
          }}
          aria-hidden="true"
        />
      )}
      <div className="board-note-text" data-overflow={overflow || undefined}>
        <TextBlockContent
          label="Текст заметки"
          block={block}
          text={value}
          textRuns={textRuns}
          textStyle={{
            fontFamily, fontSize: Math.min(fontSize, limit), bold, italic, underline,
            textAlign, verticalAlign, textColor: textColor ?? block?.ink ?? "#382f16",
          }}
          editable={!readOnly}
          active={active}
          onChange={onChange}
          onHistory={onHistory}
          onFinishEditing={onFinishEditing}
        />
      </div>
    </div>
  );
}
