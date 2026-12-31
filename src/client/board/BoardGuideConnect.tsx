import { useEffect, useRef, useState, type PointerEvent } from "react";
import { Grid, Plot, Pointer, Spark } from "./BoardGuideLessons";
import "./board-guide-connect.css";

type Props = { active: boolean; onComplete: () => void };
type Point = { x: number; y: number; over: boolean };

export default function BoardGuideConnect({ active, onComplete }: Props) {
  const field = useRef<HTMLDivElement>(null);
  const table = useRef<HTMLButtonElement>(null);
  const plot = useRef<HTMLButtonElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);
  const ignoreClick = useRef(false);
  const [armed, setArmed] = useState(false);
  const [tip, setTip] = useState<Point>();
  const [connected, setConnected] = useState(false);

  function cancel() {
    const pointer = drag.current;
    drag.current = null;
    if (pointer && table.current?.hasPointerCapture?.(pointer.id))
      table.current.releasePointerCapture(pointer.id);
    setTip(undefined);
    setArmed(false);
  }
  useEffect(() => {
    if (!active) cancel();
  }, [active]);

  function complete() {
    if (!active || connected) return;
    cancel();
    setConnected(true);
    onComplete();
  }

  function start(event: PointerEvent<HTMLButtonElement>) {
    if (!active || connected || drag.current || event.button !== 0 || !event.isPrimary) return;
    ignoreClick.current = false;
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }

  function move(event: PointerEvent<HTMLButtonElement>, end: boolean) {
    const pointer = drag.current;
    if (!active || !pointer || pointer.id !== event.pointerId) return;
    const { clientX: x, clientY: y } = event;
    if (Math.hypot(x - pointer.x, y - pointer.y) >= 4) pointer.moved = true;
    if (!pointer.moved) {
      if (end) drag.current = null; // A tap uses the same click action as the keyboard.
      return;
    }
    const target = plot.current!.getBoundingClientRect();
    const over = x >= target.left - 14 && x <= target.right && y >= target.top && y <= target.bottom;
    if (end) {
      // The captured pointer can still dispatch a click on the source after a drop.
      ignoreClick.current = true;
      if (over) complete();
      else cancel();
      return;
    }
    const box = field.current!.getBoundingClientRect();
    if (box.width && box.height) setTip({
      x: (x - box.left) * 500 / box.width,
      y: (y - box.top) * 200 / box.height,
      over,
    });
  }

  const ready = connected || tip?.over;
  const instruction = connected ? "Готово! Стрелка останется с блоками, если их передвинуть."
    : tip?.over ? "Отпустите на графике."
    : tip ? "Подведите стрелку к графику."
    : armed ? "Теперь выберите график."
    : "Потяните точку от таблицы к графику или нажмите на блоки по очереди.";
  return (
    <>
      <p className="board-practice-instruction" role="status">{instruction}</p>
      <div className="board-practice-scene board-guide-connect">
        <div ref={field} className="guide-connect-field"
          data-connected={connected || undefined} data-over={tip?.over || undefined}
          onKeyDown={event => {
            if (event.key !== "Escape" || !(armed || drag.current)) return;
            event.preventDefault();
            event.stopPropagation();
            cancel();
            table.current?.focus({ preventScroll: true });
          }}>
          <svg className="guide-connect-line" viewBox="0 0 500 200" preserveAspectRatio="none" aria-hidden="true">
            {ready ? (
              <path className="guide-connect-done" d="M160 100Q243 98 334 100M322 93L335 100 322 107" />
            ) : tip ? (
              <g>
                <path d={`M160 100C215 100 ${tip.x - 55} ${tip.y} ${tip.x} ${tip.y}`} />
                <circle cx={tip.x} cy={tip.y} r="4" fill="currentColor" />
              </g>
            ) : (
              <g>
                <path d="M176 100Q243 64 322 99" strokeDasharray="4 7" opacity=".65" />
                <path d="M315 88L324 100 310 102" />
              </g>
            )}
          </svg>
          {!tip && !armed && !connected && (
            <svg className="guide-connect-hint" viewBox="0 0 110 67" aria-hidden="true">
              <text x="34" y="21" transform="rotate(-6 34 21)">отсюда</text>
              <path d="M72 26Q19 27 9 61M5 48L8 62 19 54" />
            </svg>
          )}
          <button type="button" className="guide-connect-block guide-connect-source" ref={table}
            tabIndex={active && !connected ? 0 : -1} aria-label="Начать связь от таблицы"
            aria-pressed={armed || !!tip} aria-disabled={connected}
            onPointerDown={start} onPointerMove={event => move(event, false)}
            onPointerUp={event => move(event, true)}
            onLostPointerCapture={event => { if (drag.current?.id === event.pointerId) cancel(); }}
            onPointerCancel={event => { if (drag.current?.id === event.pointerId) cancel(); }}
            onClick={event => {
              if (!active || connected || (ignoreClick.current && event.detail)) return;
              setArmed(!armed);
            }}>
            <svg viewBox="0 0 126 88" aria-hidden="true"><Grid /></svg>
            <span className="guide-connect-port" aria-hidden="true" />
            <span className="guide-connect-caption">Таблица</span>
          </button>
          <button type="button" className="guide-connect-block guide-connect-target" ref={plot}
            tabIndex={active && armed ? 0 : -1} aria-label="Завершить связь на графике"
            aria-disabled={!armed} onClick={() => { if (armed) complete(); }}>
            <svg viewBox="0 0 103 83" aria-hidden="true"><Plot /></svg>
            {!connected && <span className="guide-connect-port" aria-hidden="true" />}
            <span className="guide-connect-caption">График</span>
          </button>
          {!tip && !armed && !connected && (
            <svg className="guide-connect-pointer" viewBox="-2 -2 32 35" aria-hidden="true"><Pointer /></svg>
          )}
          {connected && (
            <svg className="guide-connect-stars" viewBox="0 0 64 54" aria-hidden="true">
              <g transform="translate(24 25) scale(1.35)"><Spark /></g>
              <g transform="translate(48 12) scale(.7)"><Spark /></g>
              <path className="board-guide-gold" d="M40 43l9-7M41 49l13-1" />
            </svg>
          )}
        </div>
      </div>
    </>
  );
}
