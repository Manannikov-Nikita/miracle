import type { ComponentPropsWithRef, SyntheticEvent } from "react";
import "./format-bar.css";
import "./table-format-controls.css";

const stop = (event: SyntheticEvent) => event.stopPropagation();

export default function CanvasFormatBar({ className, ...props }: ComponentPropsWithRef<"div">) {
  return (
    <div
      role="toolbar"
      className={`canvas-format-bar table-format-controls nodrag nopan nowheel nokey ${className ?? ""}`}
      onKeyDown={stop}
      onKeyUp={stop}
      onPointerDown={stop}
      onPointerUp={stop}
      onClick={stop}
      onDoubleClick={stop}
      onContextMenu={stop}
      onWheel={stop}
      onCopy={stop}
      onCut={stop}
      onPaste={stop}
      {...props}
    />
  );
}

export function FormatDivider() {
  return <span className="canvas-format-divider" aria-hidden="true" />;
}
