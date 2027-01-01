import { useLayoutEffect, useRef, useState } from "react";
import type { BoardDocument, PresentationSlide } from "../../shared/types";
import {
  presentationBackground,
  presentationSize,
} from "../../shared/presentation";
import PresentationScene from "./PresentationScene";

export default function PresentationThumbnail({
  boardId,
  document,
  slide,
  visible,
}: {
  boardId: string;
  document: BoardDocument;
  slide: PresentationSlide;
  visible: boolean;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0);
  const { width, height } = presentationSize(slide);
  useLayoutEffect(() => {
    const element = frame.current;
    if (!visible || !element) return;
    const measure = () => setScale(Math.min(
      element.clientWidth / width,
      (element.clientHeight || element.offsetHeight) / height,
    ));
    measure();
    if (typeof ResizeObserver === "function") {
      const observer = new ResizeObserver(measure);
      observer.observe(element);
      return () => observer.disconnect();
    }
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [visible, width, height]);

  // The scene may contain form controls. Keep it outside the slide button.
  return (
    <div ref={frame} className="presentation-thumbnail-viewport" inert aria-hidden="true">
      <div
        className="presentation-thumbnail-frame"
        style={{ width: width * scale, height: height * scale, background: presentationBackground(slide) }}
      >
        {visible && scale > 0 && (
          <PresentationScene
            boardId={boardId}
            document={document}
            slide={slide}
            scale={scale}
          />
        )}
      </div>
    </div>
  );
}
