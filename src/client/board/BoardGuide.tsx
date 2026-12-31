import { useEffect, useRef, useState, type RefObject } from "react";
import { GuideCover, guideLessons, SampleQuery } from "./BoardGuideLessons";
import BoardGuideTable from "./BoardGuideTable";
import BoardGuideSticker from "./BoardGuideSticker";
import BoardGuideConnect from "./BoardGuideConnect";
import BoardGuideChart from "./BoardGuideChart";
import "./board-guide.css";

const exercises = [
  { title: "Таблицы", Lesson: BoardGuideTable },
  { title: "Стикеры", Lesson: BoardGuideSticker },
  { title: "Связи", Lesson: BoardGuideConnect },
  { title: "Графики", Lesson: BoardGuideChart },
];
const examplesStart = exercises.length + 1;
const sections = ["Обзор доски", ...exercises.map(item => item.title), ...guideLessons.map(lesson => lesson.title)];

function goTo(pages: HTMLElement, index: number) {
  const page = pages.children[index] as HTMLElement | undefined;
  if (!page) return;
  if (pages.contains(pages.ownerDocument.activeElement))
    pages.focus({ preventScroll: true });
  const top = page.offsetTop - Math.max(0, (pages.clientHeight - page.offsetHeight) / 2);
  pages.scrollTo({
    top,
    behavior: document.documentElement.hasAttribute("data-no-animations") ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
  });
}

function LessonTitle({ number, title, done }: { number: number; title: string; done?: boolean }) {
  return (
    <h3>
      <span aria-hidden="true">
        <svg viewBox="0 0 50 50">
          <path d="M36 5C8-1-8 32 12 44Q31 54 44 34C54 14 35 1 19 9" />
          {done && <path strokeWidth="3" d="M13 25Q18 29 22 35Q29 23 43 12" />}
        </svg>
        {done ? null : number}
      </span>
      {title}
    </h3>
  );
}

/** Keep onboarding out of the document, undo stack, and exported content. */
export default function BoardGuide({ workspace }: {
  workspace: RefObject<HTMLElement | null>;
}) {
  const pages = useRef<HTMLDivElement>(null);
  const [chapter, setChapter] = useState(0);
  const [results, setResults] = useState<Record<number, { done: boolean; attempt: number }>>({});
  const [atTop, setAtTop] = useState(true);
  const createHint = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const host = workspace.current;
    const track = pages.current;
    const canvas = track?.closest<HTMLElement>(".board-canvas");
    if (!host || !track || !canvas) return;

    // The illustrations are click-through. Route only reading gestures to
    // the guide before XYFlow can move the camera under the first drop.
    const wheel = (event: WheelEvent) => {
      if (event.defaultPrevented || !event.deltaY || event.buttons ||
          event.ctrlKey || event.metaKey || event.shiftKey || event.altKey ||
          Math.abs(event.deltaX) > Math.abs(event.deltaY) ||
          canvas.hasAttribute("data-dragging-nodes") ||
          !(event.target instanceof Element) ||
          (event.target !== canvas && !event.target.closest(".react-flow__pane, .board-guide"))) return;
      event.preventDefault();
      event.stopPropagation();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? track.clientHeight : 1;
      track.scrollTop += event.deltaY * unit;
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey ||
          canvas.hasAttribute("data-dragging-nodes") || !(event.target instanceof Element) ||
          event.target.closest("input,textarea,select,[role=slider],[role=combobox],[contenteditable=true]") ||
          (event.target !== host && !event.target.closest(".board-guide"))) return;
      if (event.key === "Home") goTo(track, 0);
      else if (event.key === "End") goTo(track, sections.length - 1);
      else if (event.key === "PageDown" || event.key === "PageUp") {
        track.scrollTop += (event.key === "PageDown" ? 1 : -1) * track.clientHeight * 0.8;
      } else return;
      event.preventDefault();
      event.stopPropagation();
    };
    canvas.addEventListener("wheel", wheel, { capture: true, passive: false });
    host.addEventListener("keydown", keydown);
    return () => {
      canvas.removeEventListener("wheel", wheel, true);
      host.removeEventListener("keydown", keydown);
    };
  }, [workspace]);

  useEffect(() => {
    const host = workspace.current;
    if (!host) return;

    // The creation button follows the last tab and can move as fonts load.
    const heading = host.closest(".pane-host")?.querySelector(".column-heading");
    const trigger = heading?.querySelector(".column-create-document");
    const tabs = heading?.querySelector(".workspace-tabs");
    const hint = createHint.current;
    if (!trigger || !tabs || !hint || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const button = trigger.getBoundingClientRect();
      const bounds = host.getBoundingClientRect();
      const x = button.left + button.width / 2 - bounds.left;
      // Leave the opposite corner clear for the minimap and its caption.
      hint.hidden = x < 0 || bounds.width - x < 610;
      hint.style.left = `${x - 10}px`;
    });
    observer.observe(tabs);
    observer.observe(host);
    return () => observer.disconnect();
  }, [workspace]);
  return (
    <div className="board-canvas-empty board-guide" role="region" aria-label="Подсказки по доске">
      <div className="board-guide-pages" tabIndex={-1} ref={pages} onScroll={({ currentTarget: track }) => {
        setAtTop(track.scrollTop < 8);
        const middle = track.scrollTop + track.clientHeight / 2;
        const next = Array.from(track.children).findIndex(page => (page as HTMLElement).offsetTop > middle);
        setChapter(next < 0 ? sections.length - 1 : Math.max(0, next - 1));
      }}>
        <section className="board-guide-overview">
          <div className="board-guide-center">
            <GuideCover />
            <h2>От данных до презентации</h2>
            <p>Начните с данных из SQL или Jupyter. Постройте график, обсудите его с агентом и соберите слайды.</p>
            <div className="board-guide-start">
              <button type="button" className="board-guide-jump" tabIndex={chapter === 0 ? 0 : -1}
                onClick={() => goTo(pages.current!, 1)}>
                Начать уроки
                <svg viewBox="0 0 20 24" aria-hidden="true"><path d="M10 3Q9 12 11 20M3 13L11 21 18 12" /></svg>
              </button>
              <button type="button" className="board-guide-skip" tabIndex={chapter === 0 ? 0 : -1}
                onClick={() => goTo(pages.current!, examplesStart)}>К примерам</button>
            </div>
          </div>
        </section>
        {exercises.map(({ title, Lesson }, index) => {
          const number = index + 1;
          const { done = false, attempt = 0 } = results[number] ?? {};
          const active = chapter === number;
          return (
            <section key={title} aria-label={title} className="board-guide-lesson board-practice nokey nodrag nopan"
              inert={!active} data-done={done || undefined} onKeyDown={event => event.stopPropagation()}>
              <LessonTitle number={number} title={title} done={done} />
              <Lesson key={attempt} active={active} onComplete={() =>
                setResults(state => ({ ...state, [number]: { done: true, attempt } }))} />
              <div className="board-practice-actions">
                <button type="button" className="board-practice-retry" onClick={() =>
                  setResults(state => ({ ...state, [number]: { done: false, attempt: attempt + 1 } }))}>
                  <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 7a7 7 0 1 1 0 6M3 2v6h6" /></svg>
                  Повторить
                </button>
                <button type="button" className="board-practice-next" onClick={() => goTo(pages.current!, number + 1)}>
                  {done ? (number === exercises.length ? "К примерам" : "Дальше") : "Пропустить"}
                  <svg viewBox="0 0 30 18" aria-hidden="true"><path d="M2 9Q13 7 27 9M20 2L28 9 20 16" /></svg>
                </button>
              </div>
            </section>
          );
        })}
        {guideLessons.map(({ title, steps }, index) => (
          <section key={title} className="board-guide-lesson">
            <LessonTitle number={index + examplesStart} title={title} />
            <ol>
              {steps.map(({ art, caption }, step) => (
                <li key={step}>
                  <svg className="board-guide-scene" viewBox="0 0 200 138" aria-hidden="true">{art}</svg>
                  <p>{caption}</p>
                  {step < steps.length - 1 && (
                    <svg className="board-guide-next" viewBox="0 0 56 26" aria-hidden="true">
                      <path strokeDasharray="4 5" d="M3 19Q26 2 51 15" />
                      <path d="M44 5L52 15L40 19" />
                    </svg>
                  )}
                </li>
              ))}
            </ol>
            {index === 0 && <SampleQuery active={chapter === examplesStart} />}
            {index === guideLessons.length - 1 && (
              <button type="button" className="board-guide-jump" tabIndex={chapter === index + examplesStart ? 0 : -1}
                onClick={() => goTo(pages.current!, 0)}>
                <svg viewBox="0 0 20 24" aria-hidden="true"><path d="M4 11L10 5 16 11M10 5V20" /></svg>
                Вернуться к обзору
              </button>
            )}
          </section>
        ))}
      </div>
      <div className="board-guide-hints" aria-hidden={!atTop}>
        <OverviewHints createHint={createHint} />
      </div>
      <nav className="board-guide-nav" aria-label="Разделы обучения">
        {sections.map((title, index) => (
          <button key={title} type="button" aria-label={title} aria-current={chapter === index ? "step" : undefined}
            data-done={results[index]?.done || undefined} title={title + (results[index]?.done ? " ✓" : "")}
            onClick={() => goTo(pages.current!, index)} />
        ))}
      </nav>
    </div>
  );
}

function OverviewHints({ createHint }: { createHint: RefObject<HTMLDivElement | null> }) {
  return (
    <>
      <div className="board-guide-create" ref={createHint} hidden>
        <svg viewBox="0 0 74 64" aria-hidden="true">
          <path d="M70 58Q18 60 10 5M3 19L10 4L21 15" />
        </svg>
        <span>Новый SQL-файл<br />или презентация</span>
      </div>
      <div className="board-guide-map">
        <span>Карта доски</span>
        <svg viewBox="0 0 89 43" aria-hidden="true">
          <path d="M3 39Q32 6 84 11M73 3L85 11L73 19" />
        </svg>
      </div>
      <div className="board-guide-zoom">
        <span>Масштаб</span>
        <svg viewBox="0 0 88 60" aria-hidden="true">
          <path d="M84 4Q43 1 36 19C29 39 61 34 48 18Q35 5 5 51M7 39L4 53L19 49" />
        </svg>
      </div>
      <div className="board-guide-tools">
        <span>Фигуры, стикеры и таблицы</span>
        <svg viewBox="0 0 58 56" aria-hidden="true">
          <path d="M5 3Q44 12 42 50M33 40L42 52L50 40" />
        </svg>
      </div>
      <div className="board-guide-chat">
        <span>Попросите агента<br />построить график</span>
        <svg viewBox="0 0 85 65" aria-hidden="true">
          <path d="M4 3C47 2 76 25 78 60M68 49L78 61L83 48" />
        </svg>
      </div>
    </>
  );
}
