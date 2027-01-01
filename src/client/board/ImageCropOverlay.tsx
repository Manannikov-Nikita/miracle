import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { normalizeRotation, type Point } from "../../shared/board-geometry";
import type { ImageCrop } from "../../shared/board-images";
import { dragImageCrop, type CropHandle } from "./image-crop-geometry";
import "./image-crop-overlay.css";

const grips = [
  ["nw", "слева сверху", 0, 0, 0],
  ["n", "сверху", 50, 0, 0],
  ["ne", "справа сверху", 100, 0, 90],
  ["e", "справа", 100, 50, 90],
  ["se", "справа снизу", 100, 100, 180],
  ["s", "снизу", 50, 100, 0],
  ["sw", "слева снизу", 0, 100, 270],
  ["w", "слева", 0, 50, 90],
] as const;

type Props = {
  src: string;
  original: ImageCrop;
  frame: ImageCrop;
  zoom: number;
  rotation: number;
  center: Point;
  onChange: (frame: ImageCrop) => void;
  onReset: () => void;
};

function rectangle({ x, y, width, height }: ImageCrop) {
  return `M${x} ${y}h${width}v${height}H${x}Z`;
}

export function ImageCropOverlay({ src, original, frame, zoom, rotation, center, onChange, onReset }: Props) {
  const drag = useRef<{
    pointerId: number;
    handle: CropHandle;
    start: ImageCrop;
    x: number;
    y: number;
  } | null>(null);
  const [naturalWidth, setNaturalWidth] = useState(0);
  const gripSize = Math.max(12, Math.min(32, frame.width * 0.48, frame.height * 0.48));
  // Grips are ordered clockwise. Keep pointer cursors and labels aligned
  // with their screen directions, while edits target the original edges.
  const turns = Math.round(normalizeRotation(rotation) / 45);

  function move(event: PointerEvent<HTMLDivElement>) {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    event.stopPropagation();
    onChange(dragImageCrop(
      original, active.start, active.handle,
      event.clientX - active.x, event.clientY - active.y, zoom, event.shiftKey, rotation,
    ));
  }

  function cancel(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointerId !== event.pointerId) return;
    event.stopPropagation();
    const { start } = drag.current;
    drag.current = null;
    onChange(start);
  }

  function control(handle: CropHandle) {
    return {
      "data-crop-handle": handle,
      onPointerDown(event: PointerEvent<HTMLButtonElement>) {
        event.preventDefault();
        event.stopPropagation();
        if (event.button !== 0 || drag.current) return;
        event.currentTarget.setPointerCapture?.(event.pointerId);
        drag.current = {
          pointerId: event.pointerId,
          handle,
          start: frame,
          x: event.clientX,
          y: event.clientY,
        };
      },
      onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
        if (drag.current || event.ctrlKey || event.metaKey || event.altKey) return;
        const dx = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
        const dy = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
        if (!dx && !dy) return;
        event.preventDefault();
        event.stopPropagation();
        const step = event.shiftKey && handle.length !== 2 ? zoom * 10 : zoom;
        onChange(dragImageCrop(original, frame, handle, dx * step, dy * step, zoom, event.shiftKey, rotation));
      },
    };
  }

  return (
    <div
      className="image-crop-overlay nodrag nopan nokey"
      role="group"
      aria-label="Область обрезки"
      style={rotation ? {
        transformOrigin: `${center.x}px ${center.y}px`,
        transform: `rotate(${rotation}deg)`,
      } : undefined}
      onPointerDown={event => event.stopPropagation()}
      onPointerMove={move}
      onPointerUp={event => {
        if (drag.current?.pointerId !== event.pointerId) return;
        move(event);
        drag.current = null;
      }}
      onPointerCancel={cancel}
      onLostPointerCapture={cancel}
      onMouseDown={event => event.stopPropagation()}
      onClick={event => event.stopPropagation()}
      onDoubleClick={event => event.stopPropagation()}
    >
      {/* Size the image in natural pixels. A deeply cropped original can
          exceed browser limits for CSS dimensions and absolute positions. */}
      <img
        src={src}
        alt=""
        draggable={false}
        onLoad={event => setNaturalWidth(event.currentTarget.naturalWidth)}
        style={{
          visibility: naturalWidth ? "visible" : "hidden",
          transform: `translate(${original.x}px, ${original.y}px) scale(${naturalWidth ? original.width / naturalWidth : 1})`,
        }}
      />
      <svg className="image-crop-mask" aria-hidden="true">
        <path fillRule="evenodd" d={`${rectangle(original)} ${rectangle(frame)}`} />
      </svg>
      <div className="image-crop-frame" style={{ left: frame.x, top: frame.y, width: frame.width, height: frame.height }}>
        <button
          {...control("move")}
          type="button"
          aria-label="Переместить область обрезки"
          aria-description="Двойной щелчок или Home сбрасывает обрезку"
          onDoubleClick={onReset}
          className="image-crop-move"
        />
        {grips.map(([handle, , x, y, angle], index) => {
          const [direction, label] = grips[(index + turns) % grips.length];
          const path = handle.length === 2 ? "M16 28V16H28" : "M8 16H24";
          return (
            <button
              key={handle}
              {...control(handle)}
              type="button"
              aria-label={`Обрезать ${label}`}
              className="image-crop-grip"
              style={{
                left: `${x}%`, top: `${y}%`, width: gripSize, height: gripSize,
                cursor: `${direction}-resize`,
              }}
            >
              <svg aria-hidden="true" viewBox="0 0 32 32" style={{ transform: `rotate(${angle}deg)` }}>
                <path d={path} stroke="white" strokeWidth="6" />
                <path d={path} stroke="currentColor" strokeWidth="4" />
              </svg>
            </button>
          );
        })}
      </div>
    </div>
  );
}
