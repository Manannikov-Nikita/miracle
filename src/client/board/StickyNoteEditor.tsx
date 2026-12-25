import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { BoardArtifactEdit, TextStyleRun } from "../../shared/types";
import { textSegments } from "../../shared/text-runs";
import { useBoardFont } from "../font-preferences";
import { maxNoteFont, observeNoteFit } from "./sticky-note-fit";
import { runAppearance, styled } from "./text-block-layout";
import { fontStack } from "./text-fonts";
import TextBlockContent from "./TextBlockContent";

/** Fit unstyled text to the note while preserving explicit sizes on styled runs. */
export default function StickyNoteEditor({
  value,
  textRuns,
  ink,
  readOnly,
  onChange,
  onHistory,
  onFinishEditing,
  measureOnMount = true,
  presentation = false,
}: {
  value: string;
  textRuns?: TextStyleRun[];
  ink?: string;
  readOnly: boolean;
  onChange: (patch: Pick<BoardArtifactEdit, "text" | "textRuns">) => void;
  onHistory?: (redo: boolean) => void;
  onFinishEditing?: () => void;
  measureOnMount?: boolean;
  presentation?: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLDivElement>(null);
  const measureText = measureOnMount || !readOnly;
  const fontFamily = useBoardFont("text");
  const [fontSize, setFontSize] = useState(maxNoteFont);
  const runs = useMemo(() => textSegments(value, textRuns), [value, textRuns]);

  useLayoutEffect(() => {
    const container = host.current;
    const mirror = measure.current;
    if (!measureText || !container || !mirror) return;
    return observeNoteFit(container, mirror, (next) => setFontSize(next.fontSize));
  }, [runs, fontFamily, measureText]);

  return (
    <div className="board-sticky-editor" ref={host}>
      {measureText && (
        <div
          className="board-note-measure"
          ref={measure}
          style={{ fontFamily: fontStack(fontFamily) }}
          aria-hidden="true"
        >
          {runs.map(run => styled(run)
            ? <span key={run.start} style={runAppearance(run, false)}>{run.text}</span>
            : run.text)}
          {"\u200b"}
        </div>
      )}
      <div className="board-note-text">
        <TextBlockContent
          label="Текст заметки"
          text={value}
          textRuns={textRuns}
          textStyle={{
            fontFamily,
            fontSize,
            textAlign: "center",
            textColor: ink ?? (presentation ? undefined : "#382f16"),
          }}
          editable={!readOnly}
          active={!readOnly}
          onChange={onChange}
          onHistory={onHistory}
          onFinishEditing={onFinishEditing}
        />
      </div>
    </div>
  );
}
