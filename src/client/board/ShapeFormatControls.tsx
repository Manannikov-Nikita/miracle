import * as Menu from "@radix-ui/react-dropdown-menu";
import { ArrowLeft, ArrowRight, CaretDown, PaintBucket, Shapes } from "@phosphor-icons/react";
import { useRef, type RefObject } from "react";
import { resolveRoleColor, themeRoleColors } from "../../shared/color-roles";
import { contrastRatio } from "../../shared/surface-colors";
import { isRectangularShape, resolveShape, TEXT_SHAPE_OPTIONS, type ShapeSpec } from "../../shared/shapes";
import type { BoardNode } from "../../shared/types";
import { useAppearance } from "../appearance";
import ColorPicker from "../colors/ColorPicker";
import { useRoleColors } from "../colors/role-colors";
import { NumberField } from "./ShapeSettings";
import ShapeCornerMenu from "./ShapeCornerMenu";
import ShapeFieldMenu from "./ShapeFieldMenu";
import { ShapeGlyph } from "./ShapeGlyph";
import TextFormatMenu from "./TextFormatMenu";
import { commonValues, shapeWithCorner, shapeWithFill, type SelectionStyle } from "./selection-style";
import "./shape-picker.css";

const strokes = [
  { value: "solid", label: "Сплошная", dash: undefined },
  { value: "dashed", label: "Пунктирная", dash: "5 4" },
  { value: "dotted", label: "Точечная", dash: "0 5" },
] as const;

function StrokeSample({ dash, color, outline }: { dash?: string; color?: string; outline?: boolean }) {
  const hidden = color === "transparent";
  return (
    <svg width="24" height="14" aria-hidden="true" strokeLinecap="round">
      {outline && (
        <path d="M2 7H22" stroke="currentColor" strokeOpacity="0.5" strokeWidth="3.5" strokeDasharray={dash} />
      )}
      <path d="M2 7H22" stroke={hidden ? "currentColor" : color ?? "currentColor"}
        strokeOpacity={hidden ? 0.4 : 1} strokeWidth="2" strokeDasharray={dash} />
      {hidden && <path d="M7 12L17 2" stroke="#ef6674" strokeWidth="1.5" />}
    </svg>
  );
}

const arrows = [
  { field: "lineStart", label: "Стрелка в начале линии", Icon: ArrowLeft },
  { field: "lineEnd", label: "Стрелка в конце линии", Icon: ArrowRight },
] as const;

function ShapeTypeMenu({
  value, onChange, onReturnToEditor,
}: {
  value: ShapeSpec["type"] | undefined;
  onChange: (type: ShapeSpec["type"]) => void;
  onReturnToEditor?: () => void;
}) {
  const restore = useRef(false);
  const description = TEXT_SHAPE_OPTIONS.find(option => option.type === value)?.label ?? "Разные типы";
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger
        className="shape-format-type"
        aria-label="Тип фигуры"
        aria-description={description}
        title={`Тип фигуры · ${description}`}
      >
        {value ? <ShapeGlyph type={value} size={16} /> : <Shapes size={16} aria-hidden="true" />}
        <CaretDown size={10} weight="bold" aria-hidden="true" />
      </Menu.Trigger>
      <TextFormatMenu
        aria-label="Тип фигуры"
        onEscapeKeyDown={() => { restore.current = true; }}
        onCloseAutoFocus={event => {
          if (restore.current && onReturnToEditor) {
            event.preventDefault();
            onReturnToEditor();
          }
          restore.current = false;
        }}
      >
        <Menu.RadioGroup className="shape-picker-options" value={value ?? ""}>
          {TEXT_SHAPE_OPTIONS.map(({ type, label }) => (
            <Menu.RadioItem
              key={type}
              className="shape-picker-option"
              value={type}
              aria-label={label}
              title={label}
              textValue={label}
              onSelect={() => {
                restore.current = true;
                if (type !== value) onChange(type);
              }}
            >
              <ShapeGlyph type={type} size={18} />
            </Menu.RadioItem>
          ))}
        </Menu.RadioGroup>
      </TextFormatMenu>
    </Menu.Root>
  );
}

export default function ShapeFormatControls({
  shape,
  shortSide = 0,
  ink,
  toolbar,
  onChange,
  onReturnToEditor,
}: {
  shape: ShapeSpec;
  shortSide?: number;
  ink?: string;
  toolbar: RefObject<HTMLDivElement | null>;
  onChange: (value: ShapeSpec) => void;
  onReturnToEditor?: () => void;
}) {
  return (
    <ShapeControls
      items={[{ shape, shortSide, ink }]}
      toolbar={toolbar}
      onReturnToEditor={onReturnToEditor}
      change={edit => {
        if (edit.kind === "radius")
          return onChange(shapeWithCorner(shape, shortSide, edit.pixels, edit.corner));
        const { patch } = edit;
        if (patch.fill !== undefined) return onChange(shapeWithFill(shape, patch.fill, ink));
        const next = { ...shape, ...patch };
        // Switching between the two rectangle presets explicitly changes the corners.
        if (patch.type && isRectangularShape(shape.type) && isRectangularShape(patch.type)) delete next.cornerRadius;
        onChange(next);
      }}
    />
  );
}

export function GroupShapeControls({ nodes, ink, toolbar, change }: {
  nodes: BoardNode[];
  ink: (node: BoardNode) => string;
  toolbar: RefObject<HTMLDivElement | null>;
  change: (edit: SelectionStyle) => void;
}) {
  if (!nodes.length || !nodes.every(node => node.data.kind === "shape")) return null;
  return (
    <ShapeControls
      items={nodes.map(node => ({
        shape: node.data.shape ?? { type: "rectangle" as const },
        shortSide: Math.min(node.width ?? 480, node.height ?? 300),
        ink: ink(node),
      }))}
      toolbar={toolbar}
      change={change}
    />
  );
}

type ShapeEdit = Extract<SelectionStyle, { kind: "shape" | "radius" }>;

function ShapeControls({ items, toolbar, change, onReturnToEditor }: {
  items: { shape: ShapeSpec; shortSide: number; ink?: string }[];
  toolbar: RefObject<HTMLDivElement | null>;
  change: (edit: ShapeEdit) => void;
  onReturnToEditor?: () => void;
}) {
  const values = items.map(({ shape, ink }) => resolveShape(shape, ink));
  const value = commonValues(values);
  const filled = values.every(shape => shape.type !== "line");
  const rectangles = items.every(({ shape, shortSide }) => isRectangularShape(shape.type) && shortSide > 0);
  const stroke = strokes.find(item => item.value === value.strokeStyle);
  const roles = useRoleColors();
  const color = value.stroke && resolveRoleColor(value.stroke, roles);
  const surface = themeRoleColors[useAppearance()].card;
  const colorLabel = !color ? "Разные цвета" : color === "transparent" ? "Без обводки" : color.toUpperCase();
  const widthLabel = value.strokeWidth === undefined ? "Разная толщина" : `${value.strokeWidth} px`;
  const autoInk = items.every(({ shape }) => shape.type === "line" || shape.fill === "transparent")
    ? commonValues(items).ink : undefined;
  const update = (patch: Extract<SelectionStyle, { kind: "shape" }>["patch"]) => change({ kind: "shape", patch });

  return (
    <>
      {filled && <ShapeTypeMenu value={value.type} onChange={type => update({ type })} onReturnToEditor={onReturnToEditor} />}
      <ShapeFieldMenu
        triggerClassName="shape-format-stroke"
        label="Стиль обводки"
        description={`${stroke?.label ?? "Разные стили"} · ${widthLabel} · ${colorLabel}`}
        trigger={<>
          {stroke && color && value.strokeWidth !== undefined ? (
            <StrokeSample dash={stroke.dash} color={color}
              outline={color !== "transparent" && contrastRatio(color, surface) < 2} />
          ) : (
            <svg width="24" height="14" aria-hidden="true" stroke="currentColor" strokeLinecap="round">
              <path d="M2 4H22" strokeWidth="1.5" />
              <path d="M2 10H22" strokeWidth="2.5" strokeDasharray="5 4" />
            </svg>
          )}
          <CaretDown size={10} weight="bold" aria-hidden="true" />
        </>}
        onReturnToEditor={onReturnToEditor}
      >
        <ColorPicker
          beside={toolbar}
          label="Обводка"
          value={value.stroke ?? "#808080"}
          opacity={{ value: value.strokeOpacity, onChange: strokeOpacity => update({ strokeOpacity }) }}
          mixed={value.stroke === undefined}
          className={value.stroke === undefined ? "shape-color-mixed" : undefined}
          allowTransparent
          transparentLabel="Без обводки"
          defaultOption={autoInk ? {
            color: autoInk,
            label: "Авто",
            selected: items.every(({ shape }) => shape.stroke === undefined),
            onSelect: () => update({ stroke: undefined }),
          } : undefined}
          onChange={(stroke) => update({ stroke })}
        />
        <NumberField
          label="Толщина обводки"
          inlineUnit="px"
          value={value.strokeWidth}
          min={0}
          max={12}
          step={0.5}
          disabled={false}
          onChange={(strokeWidth) => update({ strokeWidth })}
        />
        {strokes.map(({ value: strokeStyle, label, dash }) => (
          <button
            key={strokeStyle}
            type="button"
            aria-label={label}
            title={label}
            aria-pressed={strokeStyle === value.strokeStyle}
            onClick={() => update({ strokeStyle })}
          >
            <StrokeSample dash={dash} />
          </button>
        ))}
      </ShapeFieldMenu>
      {filled && (
        <span className="table-format-color">
          <ColorPicker
            beside={toolbar}
            label="Заливка"
            value={value.fill ?? "#808080"}
            opacity={{ value: value.fillOpacity, onChange: fillOpacity => update({ fillOpacity }) }}
            mixed={value.fill === undefined}
            className={value.fill === undefined ? "shape-color-mixed" : undefined}
            allowTransparent
            onChange={(fill) => update({ fill })}
          />
          <PaintBucket size={16} aria-hidden="true" />
        </span>
      )}
      {rectangles && (
        <ShapeCornerMenu
          items={values.map(({ cornerRadius }, i) => ({ value: cornerRadius, shortSide: items[i].shortSide }))}
          onReturnToEditor={onReturnToEditor}
          onChange={(pixels, corner) => change({ kind: "radius", pixels, ...(corner && { corner }) })}
        />
      )}
      {value.type === "line" && arrows.map(({ field, label, Icon }) => (
        <button
          key={field}
          type="button"
          className="board-text-format-action"
          title={value[field] === undefined ? `${label} · Разные значения` : label}
          aria-label={label}
          aria-pressed={value[field] === undefined ? "mixed" : value[field] === "arrow"}
          onClick={() => update({ [field]: value[field] === "arrow" ? "none" : "arrow" })}
        >
          <Icon size={16} aria-hidden="true" />
        </button>
      ))}
    </>
  );
}
