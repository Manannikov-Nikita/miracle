import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import type { Board, PresentationSlide } from "../../shared/types";
import { useAnimationsEnabled } from "../appearance";
import { installTooltips } from "../tooltips";
import PresentationThumbnail from "./PresentationThumbnail";

export function openPresentationPresenter(): Window | null {
  const popup = window.open("", "_blank", "popup,width=1080,height=760");
  if (!popup) return null;
  try {
    const target = popup.document;
    target.title = "Режим ведущего";
    target.documentElement.lang = "ru";
    const base = target.createElement("base");
    base.href = document.baseURI;
    target.head.append(base);
    // The previews use the same flow, chart, and font styles as the slide show.
    for (const style of document.querySelectorAll(
      'style, link[rel="stylesheet"]',
    ))
      target.head.append(target.importNode(style, true));
    return popup;
  } catch {
    popup.close();
    return null;
  }
}

export function presentationNavigationIndex(
  event: KeyboardEvent,
  index: number,
  count: number,
) {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey)
    return;
  switch (event.key) {
    case "ArrowRight":
    case "ArrowDown":
    case "PageDown":
      return index + 1;
    case "ArrowLeft":
    case "ArrowUp":
    case "PageUp":
      return index - 1;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    case " ":
      if (
        !(event.target as Element | null)?.closest?.(
          "button, a, [data-inspectable-chart]",
        )
      )
        return index + (event.shiftKey ? -1 : 1);
  }
}

function PresenterPreview({
  board,
  slide,
  label,
}: {
  board: Board;
  slide?: PresentationSlide;
  label: string;
}) {
  return (
    <section>
      <h2>{label}</h2>
      {slide ? (
        <>
          <div className="presentation-presenter-preview">
            <PresentationThumbnail
              boardId={board.id}
              document={board.document}
              slide={slide}
              visible
            />
          </div>
          <p>{slide.title}</p>
        </>
      ) : (
        <p>Последний слайд</p>
      )}
    </section>
  );
}

export default function PresentationPresenter({
  popup,
  board,
  slides,
  index,
  go,
  close,
}: {
  popup: Window;
  board: Board;
  slides: PresentationSlide[];
  index: number;
  go(index: number): void;
  close(): void;
}) {
  const [closed, setClosed] = useState(popup.closed);
  const animations = useAnimationsEnabled();
  useEffect(() => {
    if (!closed && !popup.closed) return installTooltips(popup.document);
  }, [popup, closed]);
  useLayoutEffect(() => {
    if (!closed && !popup.closed)
      popup.document.documentElement.toggleAttribute("data-no-animations", !animations);
  }, [popup, closed, animations]);
  const lifecycle = useRef(0);
  const controls = useRef<HTMLElement>(null);
  const [started] = useState(() => Date.now());
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const generation = ++lifecycle.current;
    const onPageHide = () => setClosed(true);
    popup.addEventListener("pagehide", onPageHide);
    return () => {
      popup.removeEventListener("pagehide", onPageHide);
      // A StrictMode replay mounts this effect again before the microtask.
      queueMicrotask(() => {
        if (generation === lifecycle.current && !popup.closed) popup.close();
      });
    };
  }, [popup]);
  useEffect(() => {
    if (closed) return;
    const interval = window.setInterval(() => {
      setElapsed(Math.floor((Date.now() - started) / 1000));
    }, 1000);
    return () => window.clearInterval(interval);
  }, [closed, started]);
  useLayoutEffect(() => {
    controls.current?.focus({ preventScroll: true });
  }, []);
  if (closed || popup.closed) return null;
  const slide = slides[index];
  const time = `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, "0")}`;
  return createPortal(
    <main
      className="board-workspace presentation-presenter"
      ref={controls}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          close();
          return;
        }
        const target = presentationNavigationIndex(event, index, slides.length);
        if (target === undefined) return;
        event.preventDefault();
        go(target);
      }}
    >
      <header className="presentation-presenter-header">
        <h1>{board.name}</h1>
        <span aria-label="Длительность показа">{time}</span>
        <span role="status">
          {index + 1} / {slides.length}
        </span>
        <button
          aria-label="Предыдущий слайд"
          data-shortcut="ArrowLeft"
          disabled={index === 0}
          onClick={() => {
            if (index === 1) controls.current?.focus({ preventScroll: true });
            go(index - 1);
          }}
        >
          Назад
        </button>
        <button
          aria-label="Следующий слайд"
          data-shortcut="ArrowRight"
          disabled={index === slides.length - 1}
          onClick={() => {
            if (index === slides.length - 2)
              controls.current?.focus({ preventScroll: true });
            go(index + 1);
          }}
        >
          Далее
        </button>
        <button data-shortcut="Escape" onClick={close}>Завершить показ</button>
      </header>
      <div className="presentation-presenter-previews">
        <PresenterPreview board={board} slide={slide} label="Текущий слайд" />
        <PresenterPreview
          board={board}
          slide={slides[index + 1]}
          label="Следующий слайд"
        />
      </div>
      <section className="presentation-presenter-notes">
        <h2>Заметки ведущего</h2>
        <p>{slide.speakerNotes?.trim() || "Заметок к слайду нет."}</p>
      </section>
    </main>,
    popup.document.body,
  );
}
