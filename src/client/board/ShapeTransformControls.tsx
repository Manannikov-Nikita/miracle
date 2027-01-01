import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import type { ResizeRectangle } from "./resize-aspect";
import type { ResizeSides } from "./resize-snapping";
import type { ShapeSpec } from "../../shared/shapes";
import {
  normalizeRotation,
  pointerRotation,
  rotatedResize,
  snapCornerRotation,
} from "./shape-rotation";
import "./ShapeTransformControls.css";

export type ShapeTransformPatch = {
  rotation?: number;
  rectangle?: ResizeRectangle;
  sides?: ResizeSides;
  lineDirection?: ShapeSpec["lineDirection"];
};

type Props = {
  rotation: number;
  ellipse?: boolean;
  kind?: "shape" | "text" | "image";
  minimum?: number;
  zoom: number;
  rectangle: ResizeRectangle;
  onStart: () => boolean;
  onChange: (patch: ShapeTransformPatch) => void;
  onEnd: (cancelled: boolean) => void;
};

const resizeHandles: {
  position: string;
  label: string;
  sides: ResizeSides;
  angle: number;
}[] = [
  {
    position: "top-left",
    label: "Изменить размер слева сверху",
    sides: { left: true, top: true },
    angle: 45,
  },
  {
    position: "top",
    label: "Изменить размер сверху",
    sides: { top: true },
    angle: 90,
  },
  {
    position: "top-right",
    label: "Изменить размер справа сверху",
    sides: { right: true, top: true },
    angle: 135,
  },
  {
    position: "right",
    label: "Изменить размер справа",
    sides: { right: true },
    angle: 0,
  },
  {
    position: "bottom-right",
    label: "Изменить размер справа снизу",
    sides: { right: true, bottom: true },
    angle: 45,
  },
  {
    position: "bottom",
    label: "Изменить размер снизу",
    sides: { bottom: true },
    angle: 90,
  },
  {
    position: "bottom-left",
    label: "Изменить размер слева снизу",
    sides: { left: true, bottom: true },
    angle: 135,
  },
  {
    position: "left",
    label: "Изменить размер слева",
    sides: { left: true },
    angle: 0,
  },
];

// The arrow and its L-shaped hit area both start at the lower left.
const rotationCorners = [
  { position: "bottom-left", left: 0, top: "100%", turn: 0 },
  { position: "top-left", left: 0, top: 0, turn: 90 },
  { position: "top-right", left: "100%", top: 0, turn: 180 },
  { position: "bottom-right", left: "100%", top: "100%", turn: -90 },
];

const turnArrow = "M3 8 7 3l4 5H8.5a8 8 0 0 0 7.5 7.5V13l5 4-5 4v-2.5A11 11 0 0 1 5.5 8Z";

// A native cursor stays under the pointer outside the hit area during capture.
function rotationCursor(angle: number) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24"><path transform="rotate(${angle} 12 12)" d="${turnArrow}" fill="#151515" stroke="white" stroke-width="1.2" stroke-linejoin="round"/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 11 11, grab`;
}

export default function ShapeTransformControls({
  rotation,
  ellipse,
  kind = "shape",
  minimum = 40,
  zoom,
  rectangle,
  onStart,
  onChange,
  onEnd,
}: Props) {
  const activeEnd = useRef<((cancelled: boolean) => void) | null>(null);
  const [rotating, setRotating] = useState(false);
  const degrees = Math.round(normalizeRotation(rotation)) % 360;
  const angle = degrees > 180 ? degrees - 360 : degrees;
  useEffect(() => () => activeEnd.current?.(true), []);

  function begin(event: PointerEvent<HTMLButtonElement>, sides?: ResizeSides) {
    event.stopPropagation();
    event.preventDefault();
    if (event.button !== 0 || activeEnd.current) return;
    const target = event.currentTarget;
    const article = target.closest(".board-artifact");
    if (!article || !onStart()) return;
    if (!sides) setRotating(true);
    const bounds = article.getBoundingClientRect();
    const center = {
      x: bounds.left + bounds.width / 2,
      y: bounds.top + bounds.height / 2,
    };
    const startPointer = { x: event.clientX, y: event.clientY };
    const initialAngle = pointerRotation(center, startPointer);
    const initialRotation = rotation;
    const initialRectangle = { ...rectangle };
    const scale = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
    const pointerId = event.pointerId;
    const change = onChange;
    const end = onEnd;
    let latestPointer = startPointer;
    let ended = false;

    function update(shift: boolean) {
      if (ended) return;
      if (sides) {
        change({
          sides,
          rectangle: rotatedResize(
            initialRectangle,
            initialRotation,
            sides,
            {
              x: (latestPointer.x - startPointer.x) / scale,
              y: (latestPointer.y - startPointer.y) / scale,
            },
            minimum,
            kind === "image" ? !shift && "movement" : shift && ellipse ? "circle" : shift,
          ),
        });
      } else if (
        Math.hypot(latestPointer.x - center.x, latestPointer.y - center.y) >= 1
      ) {
        change({
          rotation: snapCornerRotation(
            initialRotation +
              pointerRotation(center, latestPointer) -
              initialAngle,
            shift,
          ),
        });
      }
    }
    function move(next: globalThis.PointerEvent) {
      if (next.pointerId !== pointerId) return;
      next.preventDefault();
      next.stopPropagation();
      latestPointer = { x: next.clientX, y: next.clientY };
      update(next.shiftKey);
    }
    function finish(cancelled: boolean) {
      if (ended) return;
      ended = true;
      activeEnd.current = null;
      if (!sides) setRotating(false);
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", cancel, true);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("keyup", key, true);
      window.removeEventListener("blur", blur, true);
      target.removeEventListener("lostpointercapture", lostCapture);
      if (target.hasPointerCapture?.(pointerId))
        target.releasePointerCapture(pointerId);
      end(cancelled);
    }
    function up(next: globalThis.PointerEvent) {
      if (next.pointerId !== pointerId) return;
      next.preventDefault();
      next.stopPropagation();
      finish(false);
    }
    function cancel(next: globalThis.PointerEvent) {
      if (next.pointerId !== pointerId) return;
      next.stopPropagation();
      finish(true);
    }
    function key(next: globalThis.KeyboardEvent) {
      if (next.key === "Escape" && next.type === "keydown") {
        next.preventDefault();
        next.stopPropagation();
        finish(true);
      } else if (next.key === "Shift") {
        next.preventDefault();
        next.stopPropagation();
        update(next.type === "keydown");
      }
    }
    function blur() {
      finish(true);
    }
    function lostCapture() {
      finish(true);
    }
    activeEnd.current = finish;
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", cancel, true);
    window.addEventListener("keydown", key, true);
    window.addEventListener("keyup", key, true);
    window.addEventListener("blur", blur, true);
    target.addEventListener("lostpointercapture", lostCapture);
    try {
      target.setPointerCapture?.(pointerId);
    } catch {
      /* Global listeners also cover pointers without capture. */
    }
  }

  function rotateByKeyboard(event: KeyboardEvent<HTMLButtonElement>) {
    const direction =
      event.key === "ArrowRight" || event.key === "ArrowUp"
        ? 1
        : event.key === "ArrowLeft" || event.key === "ArrowDown"
          ? -1
          : 0;
    if (!direction && event.key !== "Home") return;
    event.preventDefault();
    event.stopPropagation();
    if (activeEnd.current || !onStart()) return;
    const current = normalizeRotation(rotation);
    const next =
      event.key === "Home"
        ? 0
        : event.shiftKey
          ? (direction > 0
              ? Math.floor(current / 15) + 1
              : Math.ceil(current / 15) - 1) * 15
          : current + direction;
    onChange({ rotation: normalizeRotation(next) });
    onEnd(false);
  }

  return (
    <div
      className="shape-transform-controls nodrag nopan nokey"
      data-rotating={rotating || undefined}
    >
      {normalizeRotation(rotation) !== 0 && (
        <>
          <div className="shape-transform-frame" aria-hidden="true" />
          {resizeHandles.map((handle) => (
            <button
              key={handle.position}
              type="button"
              className={`shape-transform-resize shape-transform-resize-${handle.position} nodrag nopan nokey`}
              aria-label={handle.label}
              tabIndex={-1}
              style={{
                cursor: [
                  "ew-resize",
                  "nwse-resize",
                  "ns-resize",
                  "nesw-resize",
                ][
                  Math.round(normalizeRotation(rotation + handle.angle) / 45) %
                    4
                ],
              }}
              onPointerDown={(event) => begin(event, handle.sides)}
              onClick={(event) => event.stopPropagation()}
            />
          ))}
        </>
      )}
      {rotationCorners.map(({ position, left, top, turn }) => (
        <button
          key={position}
          type="button"
          className={`${kind}-rotation-handle nodrag nopan nokey`}
          data-corner={position}
          tabIndex={position === "bottom-left" ? 0 : -1}
          style={{
            left,
            top,
            "--corner-turn": `${turn}deg`,
            cursor: rotationCursor(angle + turn),
          } as CSSProperties}
          aria-label={kind === "image" ? "Повернуть изображение" : kind === "text" ? "Повернуть текст" : "Повернуть фигуру"}
          aria-description="Перетащите для поворота. Shift — шаг 15°. Стрелки — шаг 1°, Home — сброс."
          data-tooltip=""
          title=""
          onPointerDown={(event) => begin(event)}
          onKeyDown={rotateByKeyboard}
          onClick={(event) => event.stopPropagation()}
        >
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor">
            <path d={turnArrow} />
          </svg>
        </button>
      ))}
      {rotating && (
        <span
          className="shape-rotation-angle"
          aria-hidden="true"
          style={{ transform: `translate(-50%, -50%) rotate(${-rotation}deg)` }}
        >
          {angle}°
        </span>
      )}
    </div>
  );
}
