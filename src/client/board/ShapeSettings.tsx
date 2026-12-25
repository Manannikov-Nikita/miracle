import { useEffect, useState, type ReactNode } from "react";
import {
  AlignBottom,
  AlignCenterHorizontal,
  AlignTop,
  ArrowElbowRight,
  FrameCorners,
  TextAlignCenter,
  TextAlignLeft,
  TextAlignRight,
} from "@phosphor-icons/react";
import { resolveShape, type ShapeSpec } from "../../shared/shapes";
import { paddingSides, type BoardPadding } from "../../shared/board-padding";
import { Select } from "../components/Select";
import ColorPicker from "../colors/ColorPicker";
import { useRoleColors } from "../colors/role-colors";
import { resolveRoleColor } from "../../shared/color-roles";
import type { DefaultColor } from "../colors/ColorSwatches";
import FontSelect from "../components/FontSelect";
import { useBoardFont } from "../font-preferences";
import { shapeWithFill, type TextValues } from "./selection-style";
import "./shape-settings.css";

const validColor = (value: string) => /^#[0-9a-f]{6}$/i.test(value);

export function ColorField({
  label,
  value,
  disabled,
  allowTransparent = false,
  transparentLabel,
  defaultOption,
  showHex = true,
  onChange,
}: {
  label: string;
  value: string | undefined;
  disabled: boolean;
  allowTransparent?: boolean;
  transparentLabel?: string;
  defaultOption?: DefaultColor;
  showHex?: boolean;
  onChange: (value: string) => void;
}) {
  const transparent = value === "transparent";
  const roles = useRoleColors();
  const current = transparent || !value ? "" : resolveRoleColor(value, roles);
  const [draft, setDraft] = useState(current);
  useEffect(() => setDraft(current), [current]);
  const picker = (
    <ColorPicker
      label={`Цвет · ${label}`}
      value={value ?? "#808080"}
      mixed={value === undefined}
      className={value === undefined ? "shape-color-mixed" : undefined}
      disabled={disabled}
      allowTransparent={allowTransparent}
      transparentLabel={transparentLabel}
      defaultOption={defaultOption}
      compactLabel={showHex ? undefined : label}
      onChange={onChange}
    />
  );
  if (!showHex) return picker;
  return (
    <div className="shape-color-field" role="group" aria-label={label}>
      <div className="shape-color-row">
        <span>{label}</span>
        {picker}
        <input
          className="shape-color-hex"
          aria-label={`HEX · ${label}`}
          aria-invalid={
            (!validColor(draft) && !((transparent || value === undefined) && draft === "")) || undefined
          }
          value={draft}
          placeholder={value === undefined ? "Разные" : transparent ? "Нет" : "#000000"}
          maxLength={7}
          spellCheck={false}
          disabled={disabled}
          onChange={(event) => {
            const next = event.target.value;
            setDraft(next);
            if (validColor(next)) onChange(next.toLowerCase());
          }}
          onBlur={() => setDraft(current)}
          onKeyDown={(event) => {
            if (event.key === "Escape" || event.key === "Enter") {
              event.preventDefault();
              setDraft(current);
              event.currentTarget.blur();
            }
          }}
        />
      </div>
    </div>
  );
}

export function NumberField({
  label,
  ariaLabel = label,
  inlineUnit,
  icon,
  value,
  min,
  max,
  step = 1,
  disabled,
  onChange,
}: {
  label: string;
  ariaLabel?: string;
  inlineUnit?: string;
  icon?: ReactNode;
  value: number | undefined;
  min: number;
  max: number;
  step?: number;
  disabled: boolean;
  onChange: (value: number) => void;
}) {
  const current = value === undefined ? "" : String(value);
  const [draft, setDraft] = useState(current);
  useEffect(() => setDraft(current), [current]);
  const number = Number(draft);
  const valid =
    (value === undefined && draft === "") ||
    draft.trim() !== "" &&
    Number.isFinite(number) &&
    number >= min &&
    number <= max;
  return (
    <label
      className={inlineUnit ? "board-number-with-unit" : undefined}
      title={inlineUnit || icon ? label : undefined}
    >
      {icon}
      {!inlineUnit && !icon && label}
      <input
        type="number"
        aria-label={ariaLabel}
        aria-invalid={!valid || undefined}
        min={min}
        max={max}
        step={step}
        value={draft}
        placeholder={value === undefined ? "—" : undefined}
        disabled={disabled}
        onChange={(event) => {
          const next = event.target.value;
          setDraft(next);
          const number = Number(next);
          if (
            next.trim() !== "" &&
            Number.isFinite(number) &&
            number >= min &&
            number <= max
          )
            onChange(number);
        }}
        onBlur={() => setDraft(current)}
        onKeyDown={(event) => {
          if (event.key === "Escape" || event.key === "Enter") {
            event.preventDefault();
            setDraft(current);
            event.currentTarget.blur();
          }
        }}
      />
      {inlineUnit && <span aria-hidden="true">{inlineUnit}</span>}
    </label>
  );
}

export function SurfacePaddingField({
  value,
  disabled,
  icon,
  max = 64,
  label = "Отступ подложки",
  ariaLabel = "Отступ, пикс.",
  resolveSides = paddingSides,
  onChange,
}: {
  value: BoardPadding;
  disabled: boolean;
  icon?: ReactNode;
  max?: number;
  label?: string;
  ariaLabel?: string;
  resolveSides?: typeof paddingSides;
  onChange: (padding: BoardPadding) => void;
}) {
  const [expanded, setExpanded] = useState<boolean>();
  const separate = expanded ?? typeof value !== "number";
  const sides = separate ? resolveSides(value) : paddingSides(value);
  const mixed = Object.values(sides).some(size => size !== sides.left);
  // Collapsing unequal sides does not overwrite them. Only an explicit edit
  // of the shared field replaces all four values.
  return (
    <>
      {!separate && (
        <NumberField
          label={mixed ? "Разные отступы. Введите значение для всех сторон" : label}
          ariaLabel={ariaLabel}
          icon={icon}
          inlineUnit="px"
          min={0}
          max={max}
          value={mixed ? undefined : sides.left}
          disabled={disabled}
          onChange={(padding) => onChange(Math.round(padding))}
        />
      )}
      <button
        type="button"
        className="board-padding-toggle"
        aria-label="Отступы по сторонам"
        aria-pressed={separate}
        title={separate ? "Общий отступ" : "Отступы по сторонам"}
        disabled={disabled}
        onClick={() => setExpanded(!separate)}
      >
        <FrameCorners size={16} aria-hidden="true" />
      </button>
      {separate && (
        <div className="board-padding-sides" role="group" aria-label="Отступы, пикс.">
          {([
            ["left", "слева", "M4.5 5v6"],
            ["right", "справа", "M11.5 5v6"],
            ["top", "сверху", "M5 4.5h6"],
            ["bottom", "снизу", "M5 11.5h6"],
          ] as const).map(([side, name, path]) => (
            <NumberField
              key={side}
              label={`Отступ ${name}, пикс.`}
              icon={
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true">
                  <rect x="1.5" y="1.5" width="13" height="13" rx="2" opacity=".65" />
                  <path d={path} strokeWidth="2.5" strokeLinecap="round" />
                </svg>
              }
              min={0}
              max={max}
              value={sides[side]}
              disabled={disabled}
              onChange={(size) => onChange({ ...sides, [side]: Math.round(size) })}
            />
          ))}
        </div>
      )}
    </>
  );
}

function Toggle({
  label,
  active,
  disabled,
  children,
  onClick,
}: {
  label: string;
  active: boolean | "mixed";
  disabled: boolean;
  children: ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

export function TextSettings({
  value,
  disabled,
  update,
  showColor = true,
  defaultColor,
  legend = "Оформление текста",
  showEmphasis = true,
  showHorizontal = true,
  showVertical = true,
}: {
  value: TextValues;
  disabled: boolean;
  update: (patch: TextValues) => void;
  showColor?: boolean;
  defaultColor?: DefaultColor;
  legend?: string;
  showEmphasis?: boolean;
  showHorizontal?: boolean;
  showVertical?: boolean;
}) {
  return (
    <fieldset className="shape-settings-section">
      <legend>{legend}</legend>
      <div className="shape-settings-grid">
        <label>
          Шрифт
          <FontSelect
            aria-label="Шрифт"
            value={value.fontFamily ?? ""}
            placeholder="Разные"
            disabled={disabled}
            onValueChange={(fontFamily) => update({ fontFamily })}
          />
        </label>
        <NumberField
          label="Размер текста"
          value={value.fontSize}
          min={8}
          max={144}
          disabled={disabled}
          onChange={(fontSize) => update({ fontSize })}
        />
      </div>
      {showEmphasis && <div
        className="shape-settings-segments"
        role="group"
        aria-label="Начертание текста"
      >
        <Toggle
          label="Жирный"
          active={value.bold ?? "mixed"}
          disabled={disabled}
          onClick={() => update({ bold: !value.bold })}
        >
          <b>Ж</b>
        </Toggle>
        <Toggle
          label="Курсив"
          active={value.italic ?? "mixed"}
          disabled={disabled}
          onClick={() => update({ italic: !value.italic })}
        >
          <i>К</i>
        </Toggle>
        <Toggle
          label="Подчёркнутый"
          active={value.underline ?? "mixed"}
          disabled={disabled}
          onClick={() => update({ underline: !value.underline })}
        >
          <u>Ч</u>
        </Toggle>
      </div>}
      {showColor && (
        <ColorField
          label="Текст"
          value={value.textColor}
          defaultOption={defaultColor}
          disabled={disabled}
          onChange={(textColor) => update({ textColor })}
        />
      )}
      {(showHorizontal || showVertical) && <div className="shape-settings-grid shape-settings-alignment">
        {showHorizontal && <div
          className="shape-settings-segments"
          role="group"
          aria-label="Выравнивание текста по горизонтали"
        >
          <Toggle
            label="Текст по левому краю"
            active={value.textAlign === "left"}
            disabled={disabled}
            onClick={() => update({ textAlign: "left" })}
          >
            <TextAlignLeft size={16} aria-hidden="true" />
          </Toggle>
          <Toggle
            label="Текст по центру"
            active={value.textAlign === "center"}
            disabled={disabled}
            onClick={() => update({ textAlign: "center" })}
          >
            <TextAlignCenter size={16} aria-hidden="true" />
          </Toggle>
          <Toggle
            label="Текст по правому краю"
            active={value.textAlign === "right"}
            disabled={disabled}
            onClick={() => update({ textAlign: "right" })}
          >
            <TextAlignRight size={16} aria-hidden="true" />
          </Toggle>
        </div>}
        {showVertical && <div
          className="shape-settings-segments"
          role="group"
          aria-label="Выравнивание текста по вертикали"
        >
          <Toggle
            label="Текст сверху"
            active={value.verticalAlign === "top"}
            disabled={disabled}
            onClick={() => update({ verticalAlign: "top" })}
          >
            <AlignTop size={16} aria-hidden="true" />
          </Toggle>
          <Toggle
            label="Текст посередине"
            active={value.verticalAlign === "middle"}
            disabled={disabled}
            onClick={() => update({ verticalAlign: "middle" })}
          >
            <AlignCenterHorizontal size={16} aria-hidden="true" />
          </Toggle>
          <Toggle
            label="Текст снизу"
            active={value.verticalAlign === "bottom"}
            disabled={disabled}
            onClick={() => update({ verticalAlign: "bottom" })}
          >
            <AlignBottom size={16} aria-hidden="true" />
          </Toggle>
        </div>}
      </div>}
    </fieldset>
  );
}

type ShapeAppearance = Pick<ShapeSpec, "strokeStyle" | "strokeWidth" | "opacity" | "cornerRadius">;

export function ShapeAppearanceFields({ value, disabled, update, rounded }: {
  value: ShapeAppearance;
  disabled: boolean;
  update: (patch: ShapeAppearance) => void;
  rounded: boolean;
}) {
  return (
    <div className="shape-settings-grid">
      <label>
        Стиль обводки
        <Select
          aria-label="Стиль обводки"
          value={value.strokeStyle ?? ""}
          placeholder="Разные"
          disabled={disabled}
          options={[
            { value: "solid", label: "Сплошная" },
            { value: "dashed", label: "Пунктирная" },
            { value: "dotted", label: "Точечная" },
          ]}
          onValueChange={(strokeStyle) =>
            update({ strokeStyle: strokeStyle as ShapeSpec["strokeStyle"] })
          }
        />
      </label>
      <NumberField
        label="Толщина обводки"
        value={value.strokeWidth}
        min={0}
        max={12}
        step={0.5}
        disabled={disabled}
        onChange={(strokeWidth) => update({ strokeWidth })}
      />
      <NumberField
        label="Непрозрачность, %"
        value={value.opacity === undefined ? undefined : Number((value.opacity * 100).toFixed(6))}
        min={0}
        max={100}
        step={0.1}
        disabled={disabled}
        onChange={(opacity) => update({ opacity: opacity / 100 })}
      />
      {rounded && (
        <NumberField
          label="Скругление, %"
          value={value.cornerRadius}
          min={0}
          max={50}
          disabled={disabled}
          onChange={(cornerRadius) => update({ cornerRadius })}
        />
      )}
    </div>
  );
}

export default function ShapeSettings({
  shape,
  ink,
  disabled,
  onChange,
  onConvert,
}: {
  shape: ShapeSpec;
  ink?: string;
  disabled: boolean;
  onChange: (shape: ShapeSpec) => void;
  onConvert?: () => void;
}) {
  const fontFamily = useBoardFont("shape", shape.fontFamily);
  const value = resolveShape({ ...shape, fontFamily }, ink);
  const isLine = value.type === "line";
  const update = (patch: Partial<ShapeSpec>) => {
    if (!disabled) onChange({ ...shape, ...patch });
  };
  // Only lines and unfilled shapes inherit the ink of the canvas or slide.
  const defaultInk = (field: "stroke" | "textColor") =>
    ink && (isLine || shape.fill === "transparent")
      ? {
          color: ink,
          label: "Авто",
          selected: shape[field] === undefined,
          onSelect: () => update({ [field]: undefined }),
        }
      : undefined;
  return (
    <div
      className="shape-settings shape-inspector nokey"
      onKeyDown={(event) => event.stopPropagation()}
      onKeyUp={(event) => event.stopPropagation()}
      onCopy={(event) => event.stopPropagation()}
      onCut={(event) => event.stopPropagation()}
      onPaste={(event) => event.stopPropagation()}
    >
      {onConvert && (isLine || value.type === "arrow") && (
        <div className="shape-convert-connector">
          <button type="button" disabled={disabled} onClick={onConvert}>
            <ArrowElbowRight size={17} aria-hidden="true" />
            Превратить в связь
          </button>
          <small>
            Заменит фигуру линией с изгибом, подписью и привязкой к блокам.
          </small>
        </div>
      )}
      {isLine && (
        <fieldset className="shape-settings-section">
          <legend>Линия</legend>
          <div className="shape-settings-grid">
            {(["lineStart", "lineEnd"] as const).map((end) => (
              <label key={end}>
                {end === "lineStart" ? "Начало линии" : "Конец линии"}
                <Select
                  aria-label={
                    end === "lineStart" ? "Начало линии" : "Конец линии"
                  }
                  value={value[end]}
                  disabled={disabled}
                  options={[
                    { value: "none", label: "Без стрелки" },
                    { value: "arrow", label: "Стрелка" },
                  ]}
                  onValueChange={(ending) => update({ [end]: ending })}
                />
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <fieldset className="shape-settings-section">
        <legend>Фигура</legend>
        <div className={isLine ? undefined : "shape-colors"}>
          {!isLine && (
            <ColorField
              label="Заливка"
              showHex={false}
              value={value.fill}
              disabled={disabled}
              allowTransparent
              onChange={(fill) => update(shapeWithFill(shape, fill, ink))}
            />
          )}
          <ColorField
            label="Обводка"
            showHex={false}
            value={value.stroke}
            disabled={disabled}
            allowTransparent
            transparentLabel="Без обводки"
            defaultOption={defaultInk("stroke")}
            onChange={(stroke) => update({ stroke })}
          />
          {!isLine && (
            <ColorField
              label="Текст"
              showHex={false}
              value={value.textColor}
              defaultOption={defaultInk("textColor")}
              disabled={disabled}
              onChange={(textColor) => update({ textColor })}
            />
          )}
        </div>
        <ShapeAppearanceFields
          value={value}
          disabled={disabled}
          update={update}
          rounded={value.type === "rectangle" || value.type === "rounded-rectangle"}
        />
      </fieldset>
      {!isLine && (
        <TextSettings value={value} disabled={disabled} update={update} showColor={false} />
      )}
    </div>
  );
}
