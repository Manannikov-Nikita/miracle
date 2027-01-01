import { useCallback, useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";

export type ToolDragPoint = { x: number; y: number; altKey?: boolean; shiftKey?: boolean };

type ToolDragOptions<T> = {
  onDrop: (tool: T, point: ToolDragPoint) => void;
  onMove?: (tool: T, point: ToolDragPoint, picked: boolean) => void;
  canPlace?: (point: ToolDragPoint) => boolean;
  startDrawing?: (tool: T, point: ToolDragPoint) => boolean;
  onCancelPick?: () => void;
  onStart?: (tool: T) => void;
  onEnd?: () => void;
  disabled?: boolean;
  resetKey?: string;
};

type ToolDragGesture<T> = {
  tool: T;
  mode: "pressed" | "dragging" | "picked" | "drawing";
  cleanup: () => void;
};

const DRAG_THRESHOLD = 6;
const CLICK_SUPPRESSION_MS = 350;

// The click after a stroke must not deselect a new shape, move its caret, or
// activate whatever was under a cancelled stroke.
function swallowDrawingClick() {
  const clear = () => {
    window.removeEventListener("click", swallow, true);
    window.removeEventListener("pointerdown", clear, true);
    clearTimeout(timer);
  };
  const swallow = (event: MouseEvent) => {
    if (!event.detail || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    clear();
  };
  const timer = setTimeout(clear, CLICK_SUPPRESSION_MS);
  window.addEventListener("click", swallow, true);
  window.addEventListener("pointerdown", clear, true);
}

export function useToolDrag<T>(options: ToolDragOptions<T>) {
  const callbacks = useRef(options);
  callbacks.current = options;
  const gesture = useRef<ToolDragGesture<T> | null>(null);
  const suppressed = useRef(false);
  const suppressionTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [picked, setPicked] = useState<T | null>(null);
  // Only the receiving canvas paints the preview. Moving across another pane
  // must not render the original workspace again on every pointer event.
  const [dragging, setDragging] = useState(false);

  const clearSuppressionTimer = useCallback(() => {
    if (suppressionTimer.current !== null) {
      clearTimeout(suppressionTimer.current);
      suppressionTimer.current = null;
    }
  }, []);

  const expireSuppression = useCallback(() => {
    clearSuppressionTimer();
    suppressionTimer.current = setTimeout(() => {
      suppressed.current = false;
      suppressionTimer.current = null;
    }, CLICK_SUPPRESSION_MS);
  }, [clearSuppressionTimer]);

  const finish = useCallback(
    (dropPoint?: ToolDragPoint, updatePreview = true) => {
      const current = gesture.current;
      if (!current) return;
      gesture.current = null;
      current.cleanup();
      if (updatePreview) {
        setDragging(false);
        setPicked(null);
      }
      if (current.mode === "dragging") {
        suppressed.current = true;
        clearSuppressionTimer();
        // Cancellation can happen while the pointer remains held. Keep its
        // eventual click suppressed until a new press begins.
        if (dropPoint) expireSuppression();
      }
      try {
        if (dropPoint && current.mode !== "pressed")
          callbacks.current.onDrop(current.tool, dropPoint);
      } finally {
        callbacks.current.onEnd?.();
      }
    },
    [clearSuppressionTimer, expireSuppression],
  );

  // Drag from the toolbar, or pick a tool and click or draw on the canvas.
  const track = useCallback(
    (tool: T, press?: ReactPointerEvent, initialPoint?: ToolDragPoint) => {
      if (
        callbacks.current.disabled ||
        (press && (press.button !== 0 || press.isPrimary === false))
      )
        return;
      finish();
      clearSuppressionTimer();
      suppressed.current = false;
      const origin = press && { x: press.clientX, y: press.clientY };
      let pointerId = press?.pointerId;
      const current: ToolDragGesture<T> = {
        tool,
        mode: origin ? "pressed" : "picked",
        cleanup: () => {},
      };
      if (!origin) setPicked(tool);
      let pointer: ToolDragPoint | undefined = origin;
      const previewAt = (point: ToolDragPoint) => {
        pointer = point;
        callbacks.current.onMove?.(tool, point, current.mode === "picked" || current.mode === "drawing");
      };
      const position = (event: MouseEvent) => ({
        x: event.clientX, y: event.clientY, ...(event.altKey && { altKey: true }),
        ...(event.shiftKey && { shiftKey: true }),
      });
      const move = (next: PointerEvent) => {
        if (gesture.current !== current || next.isPrimary === false ||
            (pointerId !== undefined && next.pointerId !== pointerId))
          return;
        const point = position(next);
        if (current.mode === "pressed" && origin) {
          if (
            Math.hypot(point.x - origin.x, point.y - origin.y) <
            DRAG_THRESHOLD
          )
            return;
          current.mode = "dragging";
          setDragging(true);
          suppressed.current = true;
          callbacks.current.onStart?.(tool);
          if (gesture.current !== current) return;
        }
        next.preventDefault();
        previewAt(point);
      };
      // Take the whole click before XYFlow or an underlying table can select,
      // drag or edit anything. Leave clicks on other tools and panels alone.
      const down = (next: PointerEvent) => {
        if (current.mode === "drawing") return;
        const point = position(next);
        if (next.button !== 0 || next.isPrimary === false ||
            callbacks.current.canPlace?.(point) === false) {
          finish();
          return;
        }
        next.preventDefault();
        next.stopPropagation();
        if (callbacks.current.startDrawing?.(tool, point)) {
          current.mode = "drawing";
          pointerId = next.pointerId;
          callbacks.current.onStart?.(tool);
          previewAt(point);
        }
      };
      const click = (next: MouseEvent) => {
        if (current.mode === "drawing") return;
        if (next.button !== 0 || !next.detail) {
          finish();
          return;
        }
        next.preventDefault();
        next.stopPropagation();
        finish(position(next));
      };
      const up = (next: PointerEvent) => {
        if (gesture.current !== current || next.button !== 0) return;
        if (current.mode === "picked") {
          next.stopPropagation();
          return;
        }
        if (next.pointerId !== pointerId) return;
        if (current.mode === "drawing") {
          next.preventDefault();
          next.stopPropagation();
          swallowDrawingClick();
        }
        if (current.mode === "dragging") next.preventDefault();
        finish(position(next));
      };
      const cancel = (next: PointerEvent) => {
        if (pointerId === undefined || next.pointerId === pointerId) finish();
      };
      const key = (next: KeyboardEvent) => {
        if (gesture.current !== current) return;
        if (current.mode !== "pressed" && pointer &&
            ((next.key === "Alt" && !!pointer.altKey !== next.altKey) ||
             (current.mode === "drawing" && next.key === "Shift" && !!pointer.shiftKey !== next.shiftKey)))
          previewAt({ ...pointer, altKey: next.altKey, shiftKey: next.shiftKey });
        if (next.key !== "Escape" || next.type !== "keydown") return;
        next.preventDefault();
        next.stopPropagation();
        if (current.mode === "picked") callbacks.current.onCancelPick?.();
        if (current.mode === "drawing") swallowDrawingClick();
        finish();
      };
      const blur = (next: FocusEvent) => {
        if (next.target !== next.currentTarget) return;
        if (current.mode === "picked") callbacks.current.onCancelPick?.();
        finish();
      };
      current.cleanup = () => {
        window.removeEventListener("pointerdown", down, true);
        window.removeEventListener("click", click, true);
        window.removeEventListener("pointermove", move, true);
        window.removeEventListener("pointerup", up, true);
        window.removeEventListener("pointercancel", cancel, true);
        window.removeEventListener("keydown", key, true);
        window.removeEventListener("keyup", key, true);
        window.removeEventListener("blur", blur, true);
      };
      gesture.current = current;
      if (current.mode === "picked") {
        window.addEventListener("pointerdown", down, true);
        window.addEventListener("click", click, true);
      }
      window.addEventListener("pointermove", move, true);
      window.addEventListener("pointerup", up, true);
      window.addEventListener("pointercancel", cancel, true);
      window.addEventListener("keydown", key, true);
      window.addEventListener("keyup", key, true);
      window.addEventListener("blur", blur, true);
      if (initialPoint) previewAt(initialPoint);
    },
    [clearSuppressionTimer, finish],
  );

  useEffect(() => {
    finish();
  }, [options.resetKey, finish]);
  useEffect(() => {
    if (options.disabled) finish();
  }, [options.disabled, finish]);
  useEffect(
    () => () => {
      finish(undefined, false);
      clearSuppressionTimer();
    },
    [clearSuppressionTimer, finish],
  );

  const suppressClick = useCallback(
    (event: {
      preventDefault: () => void;
      stopPropagation: () => void;
      detail?: number;
    }) => {
      // Keyboard activation must remain available even just after a drag.
      if (!suppressed.current || event.detail === 0) return false;
      event.preventDefault();
      event.stopPropagation();
      return true;
    },
    [],
  );

  const begin = useCallback((event: ReactPointerEvent, tool: T) => track(tool, event), [track]);
  const pick = useCallback((tool: T, point?: ToolDragPoint) => track(tool, undefined, point), [track]);
  // A shortcut may replace a pending tool, but never interrupt a held pointer.
  const cancelPick = useCallback(() => {
    if (gesture.current && gesture.current.mode !== "picked") return false;
    finish();
    return true;
  }, [finish]);
  return { begin, pick, cancelPick, picked, dragging, suppressClick };
}
