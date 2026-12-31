import { useEffect, useLayoutEffect, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { ArrowLeft, ArrowRight, CornersOut, X } from "@phosphor-icons/react";
import type { Board, PresentationSlide } from "../../shared/types";
import {
  PRESENTATION_GRADIENT_ANGLE,
  PRESENTATION_HEIGHT,
  PRESENTATION_WIDTH,
  presentationBackground,
} from "../../shared/presentation";
import PresentationScene from "./PresentationScene";
import PresentationPresenter, {
  presentationNavigationIndex,
} from "./PresentationPresenter";
import { fitPresentationSlide } from "./presentation-model";
import "./presentation-show.css";

export { openPresentationPresenter } from "./PresentationPresenter";

// Fullscreen requires transient activation. Call this from the start gesture,
// before saving the deck. The document root also contains the dialog portal.
export async function requestPresentationFullscreen(): Promise<boolean> {
  const root = document.documentElement;
  if (document.fullscreenElement || !root.requestFullscreen) return false;
  try {
    await root.requestFullscreen();
    return true;
  } catch {
    return false;
  }
}

export async function exitPresentationFullscreen(request: Promise<boolean>) {
  if (
    (await request) &&
    document.fullscreenElement === document.documentElement
  ) {
    await document.exitFullscreen().catch(() => {});
  }
}

function stageBackground(
  slide: PresentationSlide,
  width: number,
  height: number,
  scale: number,
) {
  const gradient = slide.backgroundGradient;
  if (!gradient) return slide.background;
  const angle = gradient.angle ?? PRESENTATION_GRADIENT_ANGLE;
  const radians = (angle * Math.PI) / 180;
  const x = Math.abs(Math.sin(radians));
  const y = Math.abs(Math.cos(radians));
  const stageLength = x * width + y * height;
  const slideLength =
    (x * PRESENTATION_WIDTH + y * PRESENTATION_HEIGHT) * scale;
  // Both gradients are centered. Align the stage's color stops with the slide.
  const half = stageLength ? 50 * Math.min(1, slideLength / stageLength) : 50;
  return `linear-gradient(${angle}deg, ${slide.background} ${50 - half}%, ${gradient.endColor} ${50 + half}%)`;
}

/** Radix captures Escape on the document before the chart receives it. A chart
 * can also be under the pointer while focus remains on a slide control. */
function dismissInspections(scene: HTMLElement | null, event?: KeyboardEvent) {
  const plots = scene?.querySelectorAll<SVGSVGElement>(
    '[data-inspectable-chart] svg[role="img"][aria-describedby]',
  );
  if (!plots?.length) return false;
  event?.preventDefault();
  for (const plot of plots) {
    if (plot === event?.target) continue;
    const escape = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    // Route this key to the hovered plot without re-entering dialog dismissal.
    escape.preventDefault();
    plot.dispatchEvent(escape);
  }
  return true;
}

export default function PresentationShow({
  board,
  initialSlideId,
  onClose,
  trigger,
  fullscreenRequest,
  presenterWindow,
}: {
  board: Board;
  initialSlideId: string;
  onClose(): void;
  trigger: HTMLElement;
  fullscreenRequest?: Promise<boolean>;
  presenterWindow?: Window;
}) {
  const [slideId, setSlideId] = useState(initialSlideId);
  const allSlides = board.document.slides ?? [];
  const slides = allSlides.filter((slide) => !slide.skipped);
  const position = allSlides.findIndex((slide) => slide.id === slideId);
  const activeSlide =
    allSlides.slice(Math.max(0, position)).find((slide) => !slide.skipped) ??
    slides.at(-1);
  const [stage, setStage] = useState<HTMLDivElement | null>(null);
  const content = useRef<HTMLDivElement>(null);
  const [{ width, height }, setStageSize] = useState({
    width: PRESENTATION_WIDTH,
    height: PRESENTATION_HEIGHT,
  });
  const { zoom: scale } = fitPresentationSlide(width, height, 0);
  const fullscreenEffect = useRef(0);
  const [manualRequest, setManualRequest] = useState<Promise<boolean>>();
  const request = manualRequest ?? fullscreenRequest;
  const [ownsFullscreen, setOwnsFullscreen] = useState(false);
  useEffect(() => {
    if (!request) return;
    const generation = ++fullscreenEffect.current;
    const root = document.documentElement;
    let disposed = false;
    const onFullscreenChange = () => {
      if (document.fullscreenElement === root) return;
      document.removeEventListener("fullscreenchange", onFullscreenChange);
      setOwnsFullscreen(false);
      // The browser may handle Escape without sending a keydown.
      if (!dismissInspections(content.current)) onClose();
    };
    void request.then((entered) => {
      if (entered && !disposed && document.fullscreenElement === root) {
        setOwnsFullscreen(true);
        document.addEventListener("fullscreenchange", onFullscreenChange);
      }
    });
    return () => {
      disposed = true;
      document.removeEventListener("fullscreenchange", onFullscreenChange);
      // The next setup will run before this callback during StrictMode replay.
      queueMicrotask(() => {
        if (generation === fullscreenEffect.current)
          void exitPresentationFullscreen(request);
      });
    };
  }, [request, onClose]);
  useLayoutEffect(() => {
    const target = stage;
    if (!target) return;
    const resize = () => {
      const width = target.clientWidth;
      const height = target.clientHeight;
      setStageSize((size) =>
        size.width === width && size.height === height
          ? size
          : { width, height },
      );
    };
    resize();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(resize);
    observer.observe(target);
    return () => observer.disconnect();
  }, [stage]);
  useEffect(() => {
    if (!activeSlide) onClose();
  }, [activeSlide, onClose]);
  if (!activeSlide) return null;
  const slide = activeSlide;
  const index = slides.indexOf(slide);
  const go = (index: number) =>
    setSlideId(slides[Math.min(slides.length - 1, Math.max(0, index))].id);

  return (
    <>
      <Dialog.Root
        open
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
      >
        <Dialog.Portal>
          <Dialog.Content
            ref={content}
            className="board-workspace presentation-show"
            aria-describedby={undefined}
            onOpenAutoFocus={(event) => {
              if (event.target instanceof HTMLElement) {
                event.preventDefault();
                event.target.focus({ preventScroll: true });
              }
            }}
            onEscapeKeyDown={(event) => {
              if (!event.defaultPrevented)
                dismissInspections(content.current, event);
            }}
            onCloseAutoFocus={(event) => {
              if (trigger.isConnected) {
                event.preventDefault();
                trigger.focus({ preventScroll: true });
              }
            }}
            onPointerDownOutside={(event) => event.preventDefault()}
            onKeyDown={(event) => {
              const target = presentationNavigationIndex(
                event,
                index,
                slides.length,
              );
              if (target === undefined) return;
              go(target);
              event.preventDefault();
              event.stopPropagation();
            }}
          >
            <Dialog.Title className="presentation-show-sr-only">
              {board.name}
            </Dialog.Title>
            <div className="presentation-show-sr-only" role="status">
              {index + 1} / {slides.length} · {slide.title}
            </div>
            <div
              className="presentation-show-stage"
              ref={setStage}
              style={{
                background: stageBackground(slide, width, height, scale),
              }}
              onClick={(event) => {
                if (
                  !event.defaultPrevented &&
                  event.target instanceof Element &&
                  !event.target.closest("[data-inspectable-chart]")
                )
                  go(index + 1);
              }}
            >
              <div
                className="presentation-show-frame"
                style={{
                  width: PRESENTATION_WIDTH * scale,
                  height: PRESENTATION_HEIGHT * scale,
                }}
              >
                <div
                  className="presentation-show-scene"
                  style={{ background: presentationBackground(slide) }}
                >
                  <PresentationScene
                    document={board.document}
                    boardId={board.id}
                    slide={slide}
                    scale={scale}
                    inspectCharts
                  />
                </div>
              </div>
            </div>
            <div
              className="presentation-show-controls"
              role="group"
              aria-label="Управление показом"
            >
              <button
                aria-label="Предыдущий слайд"
                data-shortcut="ArrowLeft"
                onClick={() => {
                  if (index === 1)
                    content.current?.focus({ preventScroll: true });
                  go(index - 1);
                }}
                disabled={index === 0}
              >
                <ArrowLeft size={17} />
              </button>
              <button
                aria-label="Следующий слайд"
                data-shortcut="ArrowRight"
                onClick={() => {
                  if (index === slides.length - 2)
                    content.current?.focus({ preventScroll: true });
                  go(index + 1);
                }}
                disabled={index === slides.length - 1}
              >
                <ArrowRight size={17} />
              </button>
              {!ownsFullscreen &&
                typeof document.documentElement.requestFullscreen ===
                  "function" && (
                  <button
                    aria-label="На весь экран"
                    onClick={() =>
                      setManualRequest(requestPresentationFullscreen())
                    }
                  >
                    <CornersOut size={17} />
                  </button>
                )}
              <button aria-label="Закрыть показ" data-shortcut="Escape" onClick={onClose}>
                <X size={17} />
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      {presenterWindow && (
        <PresentationPresenter
          popup={presenterWindow}
          board={board}
          slides={slides}
          index={index}
          go={go}
          close={onClose}
        />
      )}
    </>
  );
}
