import { useLayoutEffect, useRef, useState } from "react";

export default function FrameCaption({ title, rename }: {
  title: string;
  rename?: (value: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useLayoutEffect(() => {
    const field = input.current;
    if (!field) return;
    field.focus({ preventScroll: true });
    field.select();
    // Canvas gestures and toolbar buttons can prevent the normal focus change.
    const outside = (event: PointerEvent) => {
      if (event.target !== field) field.blur();
    };
    field.ownerDocument.addEventListener("pointerdown", outside, true);
    return () => field.ownerDocument.removeEventListener("pointerdown", outside, true);
  }, [editing]);

  if (!editing || !rename) return (
    <span className="board-frame-caption" data-editable={!!rename || undefined}
      title={rename ? "Дважды щёлкните, чтобы переименовать" : undefined}
      onDoubleClick={event => {
        if (!rename || event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
        event.preventDefault();
        event.stopPropagation();
        setEditing(true);
      }}>
      {title}
    </span>
  );

  return (
    <input
      ref={input}
      className="board-frame-caption nodrag nopan nowheel nokey"
      type="text"
      aria-label="Название фрейма"
      defaultValue={title}
      maxLength={500}
      onPointerDown={event => event.stopPropagation()}
      onClick={event => event.stopPropagation()}
      onDoubleClick={event => event.stopPropagation()}
      onContextMenu={event => event.stopPropagation()}
      onKeyDown={event => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
        event.preventDefault();
        const field = event.currentTarget;
        const workspace = field.closest<HTMLElement>(".board-workspace");
        if (event.key === "Escape") field.value = title;
        field.blur();
        workspace?.focus({ preventScroll: true });
      }}
      onBlur={event => {
        setEditing(false);
        const value = event.currentTarget.value;
        if (value !== title) rename(value);
      }}
    />
  );
}
