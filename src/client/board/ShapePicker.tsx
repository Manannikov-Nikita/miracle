import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { useRef, type PointerEvent } from "react";
import { ArrowRight, Shapes } from "@phosphor-icons/react";
import { SHAPE_OPTIONS } from "../../shared/shapes";
import type { ShapeTool } from "./canvas-tools";
import { ShapeGlyph } from "./ShapeContent";
import "./shape-picker.css";

const tools: { type: ShapeTool; label: string }[] = [
  { type: "connector", label: "Стрелка" },
  ...SHAPE_OPTIONS.map(({ type, label }) => ({
    type,
    label: type === "arrow" ? "Фигурная стрелка" : label,
  })),
];

export default function ShapePicker({
  disabled,
  onSelect,
  open,
  onOpenChange,
  dragging,
  picked,
  onPointerDown,
  suppressClick,
}: {
  disabled: boolean;
  onSelect: (type: ShapeTool, pointer: boolean) => void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  dragging?: boolean;
  picked?: boolean;
  onPointerDown?: (event: PointerEvent, type: ShapeTool) => void;
  suppressClick?: (event: {
    preventDefault(): void;
    stopPropagation(): void;
    detail?: number;
  }) => boolean;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const focusCanvas = useRef(false);
  return (
    <DropdownMenu.Root open={open} onOpenChange={onOpenChange}>
      <DropdownMenu.Trigger
        ref={trigger}
        className="board-tools-icon"
        disabled={disabled}
        title="Добавить фигуру"
        aria-label="Добавить фигуру"
        aria-pressed={picked}
        onPointerDown={(event) => onPointerDown?.(event, "rectangle")}
        onClick={(event) => suppressClick?.(event)}
      >
        <Shapes size={18} aria-hidden="true" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          className="shape-picker-menu menu-surface nodrag nopan nowheel nokey"
          align="start"
          side="top"
          sideOffset={12}
          collisionPadding={8}
          onKeyDown={(event) => event.stopPropagation()}
          onCloseAutoFocus={(event) => {
            if (dragging || focusCanvas.current) event.preventDefault();
            if (focusCanvas.current) {
              focusCanvas.current = false;
              trigger.current?.closest<HTMLElement>(".board-workspace")?.focus({ preventScroll: true });
            }
          }}
          onDragStart={(event) => event.preventDefault()}
        >
          <div className="shape-picker-options">
            {tools.map(({ type, label }) => (
              <DropdownMenu.Item
                key={type}
                className="shape-picker-option"
                data-tool={type}
                aria-label={label}
                title={label}
                textValue={label}
                onPointerDown={(event) => onPointerDown?.(event, type)}
                onClick={(event) => {
                  if (suppressClick?.(event)) return;
                  focusCanvas.current = event.detail > 0 || (type !== "line" && type !== "connector");
                  onSelect(type, event.detail > 0);
                }}
              >
                {type === "connector" ? (
                  <><ArrowRight size={24} aria-hidden="true" />{label}</>
                ) : (
                  <ShapeGlyph type={type} size={28} />
                )}
              </DropdownMenu.Item>
            ))}
          </div>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
