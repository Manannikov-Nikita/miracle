import { useEffect, useState, type ReactNode, type RefObject, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";
import { useTextFormatPosition } from "./useTextFormatPosition";
import "./format-bar.css";
import "./table-format-controls.css";

const stop = (event: SyntheticEvent) => event.stopPropagation();

export default function TextFormatBar({
  anchor, toolbar, label, onFinish, onReturnToEditor, children,
}: {
  anchor: RefObject<HTMLElement | null>;
  toolbar: RefObject<HTMLDivElement | null>;
  label: string;
  onFinish: () => void;
  onReturnToEditor?: (collapse?: boolean) => void;
  children: ReactNode;
}) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  // A new block mounts the toolbar before React attaches the parent ref.
  useEffect(() => {
    const element = anchor.current;
    if (element) setHost(element.closest<HTMLElement>(".board-canvas") ?? element.ownerDocument.body);
  }, [anchor]);
  useTextFormatPosition(anchor, toolbar, host);

  if (!host) return null;
  return createPortal(
    <div className="canvas-format-layer">
      <div
        ref={toolbar}
        className="canvas-format-bar board-text-format table-format-controls nodrag nopan nowheel nokey"
        role="toolbar"
        aria-label={label}
        onKeyDownCapture={(event) => {
          if (!event.currentTarget.contains(event.target as Node)) return;
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onFinish();
          } else if (event.key === "Tab" && onReturnToEditor) {
            const controls = event.currentTarget.querySelectorAll("button:enabled,input:enabled");
            if (event.target === controls[event.shiftKey ? 0 : controls.length - 1]) {
              event.preventDefault();
              event.stopPropagation();
              onReturnToEditor(!event.shiftKey);
            }
          }
        }}
        onKeyDown={stop}
        onKeyUp={stop}
        onPointerDown={stop}
        onPointerUp={stop}
        onMouseDown={(event) => {
          event.stopPropagation();
          // Keep the text selection while clicking controls. Popups manage their own focus.
          const target = event.target as Element;
          if (event.button !== 0 || !event.currentTarget.contains(target) || target.closest("input,label")) return;
          const active = target.ownerDocument.activeElement;
          if (anchor.current?.contains(active) || target.closest('[aria-haspopup="dialog"]') || !target.closest("button"))
            event.preventDefault();
        }}
        onClick={stop}
        onDoubleClick={stop}
        onContextMenu={stop}
        onWheel={stop}
        onCopy={stop}
        onCut={stop}
        onPaste={stop}
      >
        {children}
      </div>
    </div>,
    host,
  );
}
