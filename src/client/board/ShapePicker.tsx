import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { useRef, type PointerEvent } from "react";
import { ArrowElbowUpRight, CaretDown, Hash, Table } from "@phosphor-icons/react";
import type { CanvasTool, ShapeTool } from "./canvas-tools";
import { toolShortcutAttributes } from "./tool-shortcuts";
import { ShapeGlyph } from "./ShapeGlyph";
import { SHAPE_OPTIONS } from "../../shared/shapes";
import "./shape-picker.css";

type Tool = { type: ShapeTool | "frame" | "table"; label: string };
const tools: Tool[] = [
  ...SHAPE_OPTIONS.map(tool => tool.type === "arrow" ? { ...tool, label: "Фигурная стрелка" } : tool),
  { type: "connector", label: "Стрелка" },
  { type: "frame", label: "Фрейм" },
  { type: "table", label: "Таблица" },
];

function canvasTool(type: Tool["type"]): CanvasTool {
  return type === "frame" || type === "table" ? { kind: type } : { kind: "shape", shape: type };
}

function glyph(type: Tool["type"], size: number) {
  if (type === "connector") return <ArrowElbowUpRight size={size} aria-hidden="true" />;
  if (type === "frame") return <Hash size={size} aria-hidden="true" />;
  if (type === "table") return <Table size={size} aria-hidden="true" />;
  return <ShapeGlyph type={type} size={size} />;
}

export default function ShapePicker({
  disabled,
  selectedType,
  onSelectedTypeChange,
  onSelect,
  open,
  onOpenChange,
  dragging,
  picked,
  onPointerDown,
  suppressClick,
}: {
  disabled: boolean;
  selectedType: ShapeTool;
  onSelectedTypeChange: (type: ShapeTool) => void;
  onSelect: (tool: CanvasTool, pointer: boolean) => void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  dragging?: boolean;
  picked?: boolean;
  onPointerDown?: (event: PointerEvent, tool: CanvasTool) => void;
  suppressClick?: (event: {
    preventDefault(): void;
    stopPropagation(): void;
    detail?: number;
  }) => boolean;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const selected = tools.find(tool => tool.type === selectedType)!;
  const closeFocus = useRef<"trigger" | "canvas" | "preserve">("trigger");

  function option(tool: Tool) {
    const { type, label } = tool;
    const remember = () => {
      if (type !== "frame" && type !== "table") onSelectedTypeChange(type);
    };
    return (
      <DropdownMenu.Item
        key={type}
        className="shape-picker-option"
        data-tool={type}
        {...toolShortcutAttributes(type)}
        aria-label={label}
        aria-current={selected.type === type || undefined}
        title={label}
        textValue={label}
        onPointerDown={(event) => {
          if (event.button === 0 && event.isPrimary !== false) {
            // A drag leaves the palette before the item receives a click.
            remember();
            closeFocus.current = "preserve";
          }
          onPointerDown?.(event, canvasTool(type));
        }}
        onClick={(event) => {
          if (suppressClick?.(event)) return;
          const pointer = event.detail > 0;
          closeFocus.current = pointer ? "preserve"
            : type === "line" || type === "connector" ? "trigger" : "canvas";
          remember();
          onSelect(canvasTool(type), pointer);
        }}
      >
        {glyph(type, 18)}
      </DropdownMenu.Item>
    );
  }

  return (
    <DropdownMenu.Root modal={false} open={open} onOpenChange={onOpenChange}>
      <div className="shape-picker-buttons">
        <button
          type="button"
          className="board-tools-icon"
          disabled={disabled}
          title={selected.label}
          aria-label="Добавить фигуру"
          aria-description={selected.label}
          aria-pressed={picked}
          data-tool={selected.type}
          {...toolShortcutAttributes(selected.type)}
          onPointerDown={(event) => onPointerDown?.(event, canvasTool(selected.type))}
          onClick={(event) => {
            if (!suppressClick?.(event)) onSelect(canvasTool(selected.type), event.detail > 0);
          }}
        >
          {glyph(selected.type, 16)}
        </button>
        <DropdownMenu.Trigger
          ref={trigger}
          className="board-tools-icon shape-picker-toggle"
          disabled={disabled}
          title="Выбрать фигуру"
          aria-label="Выбрать фигуру"
        >
          <CaretDown size={10} weight="bold" aria-hidden="true" />
        </DropdownMenu.Trigger>
      </div>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          className="shape-picker-menu menu-surface nodrag nopan nowheel nokey"
          align="center"
          side="top"
          sideOffset={10}
          collisionPadding={8}
          onKeyDown={(event) => event.stopPropagation()}
          onCloseAutoFocus={(event) => {
            const focus = closeFocus.current;
            closeFocus.current = "trigger";
            if (dragging || focus !== "trigger") event.preventDefault();
            if (focus === "canvas") {
              trigger.current?.closest<HTMLElement>(".board-workspace")?.focus({ preventScroll: true });
            }
          }}
          onDragStart={(event) => event.preventDefault()}
        >
          <DropdownMenu.Group className="shape-picker-options" aria-label="Фигуры">
            {tools.map(option)}
          </DropdownMenu.Group>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
