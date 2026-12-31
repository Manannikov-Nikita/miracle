import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { Plot, Pointer, Spark } from "./BoardGuideLessons";
import { preserveResizeAspect } from "./resize-aspect";
import "./board-guide-sticker.css";

const initialSide = 56;
const initialText = "Март";
type Drag = { id: number; x: number; y: number; side: number; scale: number };

// The same corner calculation as the canvas, in percent of the target square.
function resize(drag: Drag, event: PointerEvent) {
  const start = { x: 0, y: 0, width: drag.side, height: drag.side };
  const raw = {
    ...start,
    width: drag.side + (event.clientX - drag.x) * drag.scale,
    height: drag.side + (event.clientY - drag.y) * drag.scale,
  };
  const { width } = preserveResizeAspect(raw, start, { bottom: true, right: true },
    { width: initialSide, height: initialSide }, "movement");
  return Math.min(100, width);
}

export default function BoardGuideSticker({ active, onComplete }: {
  active: boolean;
  onComplete: () => void;
}) {
  const target = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [side, setSide] = useState(initialSide);
  const [dragging, setDragging] = useState(false);
  const [resized, setResized] = useState(false);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(initialText);
  const [done, setDone] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const note = useRef<HTMLButtonElement>(null);
  const focusNote = useRef(false);

  function stopDrag() {
    if (drag.current) setSide(drag.current.side);
    drag.current = null;
    setDragging(false);
  }
  useEffect(() => {
    if (!active) {
      stopDrag();
      setEditing(false);
    }
  }, [active]);
  useLayoutEffect(() => {
    if (!active) return;
    if (editing) {
      input.current?.focus({ preventScroll: true });
      input.current?.select();
    } else if (focusNote.current) {
      focusNote.current = false;
      note.current?.focus({ preventScroll: true });
    }
  }, [active, editing, resized]);

  function finishResize(value: number, keyboard = false) {
    setSide(value >= 92 ? 100 : Math.max(initialSide, value));
    if (value >= 92) {
      focusNote.current = keyboard;
      setResized(true);
    }
  }
  function edited(value: string) {
    if (!active || done || !value.trim() || value.trim() === initialText) return;
    setDone(true);
    onComplete();
  }
  const font = Math.max(10, Math.min(27, 90 / Math.sqrt(Math.max(1, text.length))));
  return (
    <>
      <p className="board-practice-instruction" role="status">
        {done ? "Готово! Вы изменили размер и текст стикера."
          : !resized ? <>Потяните <b>правый нижний угол</b> стикера до пунктирной рамки.</>
          : editing ? <>Замените «Март» своим выводом, например «Продажи выросли».</>
          : <>Теперь <b>нажмите на стикер</b> и измените текст.</>}
      </p>
      <div className="board-practice-scene board-sticker-practice">
        <div ref={target} className="practice-sticker-target">
          <svg className="practice-sticker-plot" viewBox="0 0 154 136" aria-hidden="true">
            <g transform="translate(9 29) rotate(-3 50 40)"><Plot /></g>
            <text x="12" y="21">Продажи</text>
            <path d="M96 32Q113 9 145 22M139 13L147 22L135 26" />
            <path opacity=".36" d="M20 119Q70 115 99 118" />
          </svg>
          {!resized && (
            <svg className="practice-sticker-outline board-guide-chart" viewBox="0 0 100 100" aria-hidden="true">
              <rect x=".5" y=".5" width="99" height="99" strokeWidth="1.5" vectorEffect="non-scaling-stroke" strokeDasharray="5 6" />
              <path opacity={Math.max(0, (86 - side) / 30)} strokeWidth="1.2" d="M65 62Q78 69 91 91M83 89L92 92L91 83" />
            </svg>
          )}
          <div className="practice-sticker-paper board-guide-gold"
            style={{ width: side + "%", "--sticker-font": font + "cqi" } as CSSProperties}
            data-selected={(!editing && !done) || undefined}>
            <svg viewBox="0 0 100 100" aria-hidden="true" strokeWidth="1.1">
              <path fill="currentColor" fillOpacity=".16" d="M1 2L98 1 98 80 80 98 2 99Z" />
              <path fill="currentColor" fillOpacity=".19" d="M80 98L79 80 98 80Z" />
            </svg>
            {!resized ? <span>{text}</span> : editing ? (
              <textarea ref={input} aria-label="Текст стикера" rows={Math.min(5, text.split("\n").length)}
                value={text} placeholder="Ваш вывод" maxLength={70} spellCheck={false}
                onChange={event => {
                  setText(event.target.value);
                  if (!(event.nativeEvent as InputEvent).isComposing) edited(event.target.value);
                }}
                onCompositionEnd={event => edited(event.currentTarget.value)}
                onBlur={() => setEditing(false)}
                onKeyDown={event => {
                  event.stopPropagation();
                  if (event.key === "Escape" && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    focusNote.current = true;
                    setEditing(false);
                  }
                }} />
            ) : (
              <button ref={note} type="button" className="practice-sticker-open" aria-label="Изменить текст стикера"
                onClick={() => { if (active) setEditing(true); }}>{text || "Ваш вывод"}</button>
            )}
            {!resized && (
              <div role="slider" aria-label="Размер стикера" aria-description="Перетащите угол или нажимайте стрелку вправо."
                aria-valuemin={initialSide} aria-valuemax={100} aria-valuenow={Math.round(side)}
                aria-valuetext={Math.round(side) + "%"} tabIndex={active ? 0 : -1}
                className="practice-sticker-handle"
                onPointerDown={event => {
                  const width = target.current?.getBoundingClientRect().width;
                  if (!active || drag.current || !width || event.button !== 0) return;
                  event.preventDefault();
                  event.stopPropagation();
                  event.currentTarget.setPointerCapture(event.pointerId);
                  drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, side, scale: 100 / width };
                  setDragging(true);
                }}
                onPointerMove={event => {
                  if (active && drag.current?.id === event.pointerId) setSide(resize(drag.current, event));
                }}
                onPointerUp={event => {
                  if (!active || drag.current?.id !== event.pointerId) return;
                  finishResize(resize(drag.current, event));
                  drag.current = null;
                  setDragging(false);
                }}
                onLostPointerCapture={event => { if (drag.current?.id === event.pointerId) stopDrag(); }}
                onPointerCancel={event => { if (drag.current?.id === event.pointerId) stopDrag(); }}
                onKeyDown={event => {
                  if (!active || dragging) return;
                  const value = { ArrowRight: side + 10, ArrowUp: side + 10, ArrowLeft: side - 10,
                    ArrowDown: side - 10, Home: initialSide, End: 100 }[event.key];
                  if (value === undefined) return;
                  event.preventDefault();
                  event.stopPropagation();
                  finishResize(value, true);
                }} />
            )}
          </div>
          {!dragging && !editing && !done && (
            <svg className="practice-sticker-cursor" aria-hidden="true" viewBox="-4 -4 36 41"
              style={{ left: (resized ? 72 : side) + "%", top: (resized ? 59 : side) + "%" }}>
              <Pointer />
            </svg>
          )}
          {done && (
            <svg className="practice-sticker-sparks" aria-hidden="true" viewBox="0 0 65 64">
              <g transform="translate(19 22)"><Spark /></g>
              <g transform="translate(43 39) scale(.65)"><Spark /></g>
              <path className="board-guide-data" d="M8 55L13 60L28 43" />
            </svg>
          )}
        </div>
      </div>
    </>
  );
}
