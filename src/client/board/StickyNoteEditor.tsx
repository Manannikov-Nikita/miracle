import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { TextStyleRun, TextStyleSpec } from "../../shared/types";
import { textSegments } from "../../shared/text-runs";
import { useBoardFont } from "../font-preferences";
import { maxNoteFont, notePadding, noteSide, observeNoteFit } from "./sticky-note-fit";
import { renderTextSegments, textLineLayout } from "./text-block-layout";
import { fontStack } from "./text-fonts";
import { formattedListText } from "./text-list";
import TextBlockContent, { type TextEdit, type TextFormatTarget } from "./TextBlockContent";

/** Fit unstyled text to the note while preserving explicit sizes on styled runs. */
export default function StickyNoteEditor({
  value,
  size,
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
  size?: { width: number; height: number };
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
    textAlign = "center", verticalAlign = "middle", textColor, lineHeight,
  } = textStyle ?? {};
  const [fontSize, setFontSize] = useState(limit);
  const [overflow, setOverflow] = useState(false);
  const runs = useMemo(() => {
    const formatted = formattedListText(value, textRuns);
    return textSegments(formatted.text, formatted.textRuns);
  }, [value, textRuns]);
  // Fit auto text in a fixed coordinate system. Resizing a corner then only
  // scales the rendered lines, avoiding reflow from integer font rounding.
  const sized = runs.some(run => run.fontSize !== undefined);
  const side = size ? Math.min(size.width, size.height) : noteSide;
  const autoScale = !!size && side > 0 && textStyle?.fontSize === undefined && !sized;
  const scale = autoScale ? side / noteSide : 1;
  const padding = autoScale ? notePadding : Math.min(notePadding, Math.floor(side / 10));

  useLayoutEffect(() => {
    const container = host.current;
    const mirror = measure.current;
    if (!measureText || !container || !mirror) return;
    // Plain text needs only a font-size change per probe. For mixed sizes
    // match the editor's line boxes, including breaks after a styled run.
    if (!sized) {
      renderTextSegments(mirror, { ...textLineLayout(runs, limit, { fontFamily, lineHeight }), trailingSize: undefined }, false);
      if (!value || value.endsWith("\n")) mirror.append(mirror.ownerDocument.createElement("br"));
    }
    return observeNoteFit(container, mirror, (next) => {
      setFontSize(next.fontSize);
      setOverflow(next.overflow);
    }, {
      limit, padding, autoScale,
      setSize: sized ? size => {
        const layout = textLineLayout(runs, size, { fontFamily, lineHeight });
        mirror.style.fontSize = layout.fontSize + "px";
        renderTextSegments(mirror, layout, false);
      } : undefined,
    });
  }, [value, runs, fontFamily, bold, italic, textAlign, lineHeight, limit, measureText, sized, padding, autoScale]);

  return (
    <div className="board-sticky-editor" ref={host}
      style={{
        padding,
        ...(size && scale !== 1 && {
          width: size.width / scale, height: size.height / scale, transform: `scale(${scale})`,
        }),
        alignItems: verticalAlign === "top" ? "flex-start" : verticalAlign === "bottom" ? "flex-end" : "center",
      }}
    >
      {measureText && (
        <div
          className="board-note-measure"
          ref={measure}
          style={{
            insetInline: padding,
            fontFamily: fontStack(fontFamily), fontWeight: bold ? 700 : 400,
            fontStyle: italic ? "italic" : "normal", textAlign,
            lineHeight: runs.some(run => run.lineHeight) ? 1 : lineHeight,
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
            textAlign, verticalAlign, lineHeight, textColor: textColor ?? block?.ink ?? "#211d1a",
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
