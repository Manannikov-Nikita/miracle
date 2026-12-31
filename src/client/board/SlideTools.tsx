import { useRef } from "react";
import { useViewport } from "@xyflow/react";
import { Gradient, PaintBucket } from "@phosphor-icons/react";
import {
  PRESENTATION_GRADIENT_ANGLE,
  PRESENTATION_GRADIENT_END_COLOR,
  presentationBackground,
  presentationSize,
} from "../../shared/presentation";
import type { PresentationSlide } from "../../shared/types";
import ColorPicker from "../colors/ColorPicker";
import { NumberField } from "../components/NumberField";
import CanvasFormatBar, { FormatDivider } from "./CanvasFormatBar";
import FrameAspectMenu from "./FrameAspectMenu";
import ShapeFieldMenu from "./ShapeFieldMenu";
import { useProjectedFormatPosition } from "./useProjectedFormatPosition";
import "./slide-tools.css";

type Props = {
  slide: PresentationSlide;
  onChange: (patch: Partial<PresentationSlide>) => void;
};

function GradientMenu({ slide, onChange }: Props) {
  const menu = useRef<HTMLDivElement>(null);
  const gradient = slide.backgroundGradient;
  const angle = gradient?.angle ?? PRESENTATION_GRADIENT_ANGLE;
  const previous = useRef({ endColor: PRESENTATION_GRADIENT_END_COLOR, angle });
  return (
    <ShapeFieldMenu
      label="Градиент фона"
      description={gradient ? angle + "°" : "Выключен"}
      contentRef={menu}
      controlsClassName="slide-gradient-controls"
      trigger={gradient
        ? <span className="slide-gradient-chip" aria-hidden="true" style={{ background: presentationBackground(slide) }} />
        : <Gradient size={17} aria-hidden="true" />}
    >
      <label className="slide-gradient-toggle">
        <input type="checkbox" checked={!!gradient}
          onChange={event => {
            if (gradient) previous.current = { ...gradient, angle };
            onChange({ backgroundGradient: event.target.checked ? previous.current : null });
          }} />
        Двухцветный градиент
      </label>
      {gradient && (
        <div className="slide-gradient-settings">
          <ColorPicker beside={menu} label="Второй цвет" compactLabel="Второй цвет"
            value={gradient.endColor}
            onChange={endColor => onChange({ backgroundGradient: { ...gradient, endColor } })} />
          <NumberField label="Угол градиента" inlineUnit="°" value={angle}
            min={0} max={359} disabled={false}
            onChange={next => {
              if (Number.isInteger(next)) onChange({ backgroundGradient: { ...gradient, angle: next } });
            }} />
        </div>
      )}
    </ShapeFieldMenu>
  );
}

export default function SlideTools({ slide, onChange }: Props) {
  const { x, y, zoom } = useViewport();
  const size = presentationSize(slide);
  const { layer, bar } = useProjectedFormatPosition({
    x, y, width: size.width * zoom, height: size.height * zoom,
  }, { aboveOnly: true });
  return (
    <div ref={layer} className="canvas-format-layer slide-tools-layer">
      <CanvasFormatBar ref={bar} className="slide-tools" aria-label="Форматирование слайда">
        <FrameAspectMenu target="slide" size={size} locked={!!slide.lockAspectRatio}
          onResize={onChange} onLock={lockAspectRatio => onChange({ lockAspectRatio })} />
        <FormatDivider />
        <span className="table-format-color">
          <ColorPicker beside={bar} label="Фон слайда" value={slide.background}
            onChange={background => onChange({ background })} />
          <PaintBucket size={16} aria-hidden="true" />
        </span>
        <GradientMenu key={slide.id} slide={slide} onChange={onChange} />
      </CanvasFormatBar>
    </div>
  );
}
