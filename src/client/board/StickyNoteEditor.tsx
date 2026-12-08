import { useLayoutEffect, useRef, useState } from "react";

import { maxNoteFont, observeNoteFit } from "./sticky-note-fit";

const placeholder = "Запишите наблюдение…";

/** Measure in layout pixels so fitting stays independent of the board's zoom. */
export default function StickyNoteEditor({
  value,
  readOnly,
  onChange,
  measureOnMount = true,
}: {
  value: string;
  readOnly: boolean;
  onChange: (value: string) => void;
  measureOnMount?: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLDivElement>(null);
  const [activated, setActivated] = useState(false);
  const measureText = measureOnMount || activated;
  const [layout, setLayout] = useState({
    fontSize: maxNoteFont,
    height: 68,
    overflow: false,
  });

  useLayoutEffect(() => {
    const container = host.current;
    const mirror = measure.current;
    if (!measureText || !container || !mirror) return;
    return observeNoteFit(container, mirror, (next) => {
      setLayout((previous) =>
        previous.fontSize === next.fontSize &&
        previous.height === next.height &&
        previous.overflow === next.overflow
          ? previous
          : next,
      );
    });
  }, [value, measureText]);

  return (
    <div className="board-sticky-editor" ref={host}>
      {measureText && <div className="board-note-measure" ref={measure} aria-hidden="true">
        {(value || placeholder) + "\u200b"}
      </div>}
      <textarea
        maxLength={200000}
        aria-label="Текст заметки"
        value={value}
        readOnly={readOnly}
        onFocus={() => { if (!measureText) setActivated(true); }}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        className="board-note-text nokey"
        style={{
          fontSize: layout.fontSize,
          height: layout.height,
          // A stale scrollbar narrows the textarea and changes wrapping after
          // fitting. Only reserve scrollbar space once the minimum size overflows.
          overflowY: layout.overflow ? "auto" : "hidden",
        }}
        onKeyDown={(event) => event.stopPropagation()}
        onKeyUp={(event) => event.stopPropagation()}
      />
    </div>
  );
}
