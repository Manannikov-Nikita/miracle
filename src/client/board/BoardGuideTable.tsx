import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Spark } from "./BoardGuideLessons";
import { nextRowAppendPhase } from "./useTableRowAppend";
import "./board-guide-table.css";

type Props = { active: boolean; onComplete: () => void };
const sample = [
  ["Месяц", "Север", "Юг"],
  ["Январь", "45", "35"],
  ["Февраль", "70", "50"],
  ["Март", "120", "60"],
];
const last = sample.length - 1;

export default function BoardGuideTable({ active, onComplete }: Props) {
  const table = useRef<HTMLTableElement>(null);
  const [cursor, setCursor] = useState({ row: last, col: 0 });
  const [preview, setPreview] = useState(false);
  const [done, setDone] = useState(false);
  const { row, col } = cursor;

  function focus(r: number, c: number) {
    table.current?.rows[r]?.cells[c]?.focus({ preventScroll: true });
  }
  useLayoutEffect(() => {
    if (!active) setPreview(false);
  }, [active]);
  useLayoutEffect(() => {
    if (done) focus(last + 1, col);
  }, [done]);

  function down(repeat: boolean) {
    if (!active || done) return;
    if (row < last) return focus(row + 1, col);
    focus(row, col);
    const phase = nextRowAppendPhase(preview ? "preview" : undefined, repeat);
    setPreview(phase === "preview");
    if (phase === "adding") {
      setDone(true);
      onComplete();
    }
  }

  function navigate(event: KeyboardEvent) {
    if (!active || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    if (!event.key.startsWith("Arrow") && !(preview && event.key === "Escape")) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "ArrowDown" && !done) return down(event.repeat);
    setPreview(false);
    if (event.key === "ArrowUp") focus(row - 1, col);
    if (event.key === "ArrowDown") focus(row + 1, col);
    if (event.key === "ArrowLeft") focus(row, col - 1);
    if (event.key === "ArrowRight") focus(row, col + 1);
  }

  const instruction = done ? "Готово! Курсор перешёл в новую строку, в тот же столбец."
    : preview ? "Пунктир показывает будущую строку. Нажмите ↓ ещё раз, чтобы добавить её."
    : "Выберите ячейку в строке «Март» и дважды нажмите ↓.";
  return (
    <>
      <p className="board-practice-instruction" role="status">{instruction}</p>
      <div className="board-practice-scene guide-table">
        <div className="guide-table-demo" onKeyDown={navigate}>
          <table ref={table} role="grid" aria-label="Выручка по месяцам" aria-readonly="true"
            onBlur={() => setPreview(false)}>
            <tbody>
              {(done ? [...sample, ["", "", ""]] : sample).map((cells, r) => (
                <tr key={r} data-hint={(r === last && !done && !preview) || undefined}
                  data-added={r > last || undefined}>
                  {cells.map((value, c) => {
                    const Cell = r === 0 ? "th" : "td";
                    const selected = row === r && col === c;
                    return (
                      <Cell key={c} tabIndex={active && selected ? 0 : -1}
                        aria-label={value ? undefined : "Пустая ячейка"}
                        onFocus={() => { setCursor({ row: r, col: c }); setPreview(false); }}
                        onClick={() => { focus(r, c); setPreview(false); }}>
                        {value}
                      </Cell>
                    );
                  })}
                </tr>
              ))}
              {preview && <tr aria-hidden="true" className="guide-table-preview"><td /><td /><td /></tr>}
            </tbody>
          </table>
          {!done ? (
            <>
              <svg className="guide-table-hint board-guide-gold" viewBox="0 0 94 78" aria-hidden="true">
                <text x="12" y="23" transform="rotate(-8 12 23)">{preview ? "ещё раз" : "сюда"}</text>
                <path d="M25 29C15 67 60 63 48 46S16 60 86 69M77 58L87 69 74 75" />
              </svg>
              <button type="button" className="guide-table-down" aria-label="Стрелка вниз" aria-keyshortcuts="ArrowDown"
                disabled={!active} onPointerDown={event => event.preventDefault()}
                onClick={() => down(false)}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4V20M5 13L12 20 19 13" /></svg>
              </button>
            </>
          ) : (
            <svg className="guide-table-success" viewBox="0 0 55 56" aria-hidden="true">
              <path className="board-guide-data" strokeWidth="3" d="M4 33L14 44Q24 29 38 21" />
              <g transform="translate(22 11) scale(.7)"><Spark /></g>
              <g transform="translate(45 37) scale(.8)"><Spark /></g>
            </svg>
          )}
        </div>
      </div>
    </>
  );
}
