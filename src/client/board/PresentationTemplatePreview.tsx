import { useState } from "react";
import { CaretLeft, CaretRight } from "@phosphor-icons/react";
import type { Board } from "../../shared/types";
import PresentationThumbnail from "./PresentationThumbnail";
import "@xyflow/react/dist/style.css";
import "./board.css";
import "./presentation-slides.css";

export default function PresentationTemplatePreview({ board }: { board: Board }) {
  const [index, setIndex] = useState(0);
  const slides = board.document.slides!;
  return (
    <div className="template-preview">
      <PresentationThumbnail
        boardId={board.id}
        document={board.document}
        slide={slides[index]}
        visible
      />
      <div className="template-navigation">
        {slides.length > 1 && (
          <button
            type="button"
            disabled={!index}
            aria-label="Предыдущий слайд шаблона"
            onClick={() => setIndex(index - 1)}
          >
            <CaretLeft size={14} />
          </button>
        )}
        <span aria-live="polite">Слайд {index + 1} из {slides.length}</span>
        {slides.length > 1 && (
          <button
            type="button"
            disabled={index === slides.length - 1}
            aria-label="Следующий слайд шаблона"
            onClick={() => setIndex(index + 1)}
          >
            <CaretRight size={14} />
          </button>
        )}
      </div>
    </div>
  );
}
