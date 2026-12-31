import * as Menu from "@radix-ui/react-dropdown-menu";
import { ArrowLeft, ArrowRight, CaretDown, PaintBucket } from "@phosphor-icons/react";
import { useRef, type RefObject } from "react";
import { resolveRoleColor, themeRoleColors } from "../../shared/color-roles";
import { contrastRatio } from "../../shared/surface-colors";
import { isRectangularShape, resolveShape, TEXT_SHAPE_OPTIONS, type ShapeSpec } from "../../shared/shapes";
import { useAppearance } from "../appearance";
import ColorPicker from "../colors/ColorPicker";
import { useRoleColors } from "../colors/role-colors";
import { NumberField } from "./ShapeSettings";
import ShapeCornerMenu from "./ShapeCornerMenu";
import ShapeFieldMenu from "./ShapeFieldMenu";
import { ShapeGlyph } from "./ShapeGlyph";
import TextFormatMenu from "./TextFormatMenu";
import { shapeWithFill } from "./selection-style";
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
  shape, onChange, onReturnToEditor,
}: {
  shape: ShapeSpec;
  onChange: (value: ShapeSpec) => void;
  onReturnToEditor?: () => void;
}) {
  const restore = useRef(false);
  const current = TEXT_SHAPE_OPTIONS.find(option => option.type === shape.type)!;
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger
        className="shape-format-type"
        aria-label="Тип фигуры"
        aria-description={current.label}
        title={`Тип фигуры · ${current.label}`}
      >
        <ShapeGlyph type={shape.type} size={16} />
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
        <Menu.RadioGroup className="shape-picker-options" value={shape.type}>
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
                if (type === shape.type) return;
                const next = { ...shape, type };
                // Switching between the two rectangle presets explicitly changes the corners.
                if (isRectangularShape(shape.type) && isRectangularShape(type)) delete next.cornerRadius;
                onChange(next);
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
  shortSide,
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
  const value = resolveShape(shape, ink);
  const stroke = strokes.find(item => item.value === value.strokeStyle)!;
  const color = resolveRoleColor(value.stroke, useRoleColors());
  const surface = themeRoleColors[useAppearance()].card;
  const colorLabel = color === "transparent" ? "Без обводки" : color.toUpperCase();
  const line = value.type === "line";
  const update = (patch: Partial<ShapeSpec>) => onChange({ ...shape, ...patch });

  return (
    <>
      {!line && <ShapeTypeMenu shape={shape} onChange={onChange} onReturnToEditor={onReturnToEditor} />}
      <ShapeFieldMenu
        triggerClassName="shape-format-stroke"
        label="Стиль обводки"
        description={`${stroke.label} · ${value.strokeWidth} px · ${colorLabel}`}
        trigger={<>
          <StrokeSample dash={stroke.dash} color={color}
            outline={color !== "transparent" && contrastRatio(color, surface) < 2} />
          <CaretDown size={10} weight="bold" aria-hidden="true" />
        </>}
        onReturnToEditor={onReturnToEditor}
      >
        <ColorPicker
          beside={toolbar}
          label="Обводка"
          value={value.stroke}
          allowTransparent
          transparentLabel="Без обводки"
          defaultOption={ink && (line || shape.fill === "transparent") ? {
            color: ink,
            label: "Авто",
            selected: shape.stroke === undefined,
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
      {!line && (
        <span className="table-format-color">
          <ColorPicker
            beside={toolbar}
            label="Заливка"
            value={value.fill}
            allowTransparent
            onChange={(fill) => onChange(shapeWithFill(shape, fill, ink))}
          />
          <PaintBucket size={16} aria-hidden="true" />
        </span>
      )}
      {isRectangularShape(value.type) && shortSide !== undefined && shortSide > 0 && (
        <ShapeCornerMenu
          value={value.cornerRadius}
          shortSide={shortSide}
          onReturnToEditor={onReturnToEditor}
          onChange={(cornerRadius) => update({ cornerRadius })}
        />
      )}
      {line && arrows.map(({ field, label, Icon }) => (
        <button
          key={field}
          type="button"
          className="board-text-format-action"
          title={label}
          aria-label={label}
          aria-pressed={value[field] === "arrow"}
          onClick={() => update({ [field]: value[field] === "arrow" ? "none" : "arrow" })}
        >
          <Icon size={16} aria-hidden="true" />
        </button>
      ))}
    </>
  );
}
