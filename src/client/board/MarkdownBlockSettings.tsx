import {
  ArrowCounterClockwise,
  TextAlignCenter,
  TextAlignLeft,
  TextAlignRight,
} from "@phosphor-icons/react";
import type { TextStyleSpec } from "../../shared/text-style";
import { chartSurfaceColors } from "./chart-surface";
import { resolveRoleColor } from "../../shared/color-roles";
import { useRoleColors } from "../colors/role-colors";
import { ColorField, NumberField, SurfacePaddingField } from "./ShapeSettings";
import FontSelect from "../components/FontSelect";
import { markdownInsets } from "./text-block-layout";

const alignments = [
  ["left", "По левому краю", TextAlignLeft],
  ["center", "По центру", TextAlignCenter],
  ["right", "По правому краю", TextAlignRight],
] as const;

export default function MarkdownBlockSettings({
  textStyle,
  disabled,
  onChange,
}: {
  textStyle?: TextStyleSpec;
  disabled: boolean;
  onChange: (style: TextStyleSpec | undefined) => void;
}) {
  const roles = useRoleColors();
  const background = textStyle?.background;
  const automaticText = background && background !== "transparent"
    ? chartSurfaceColors(resolveRoleColor(background, roles)).text
    : roles.text;
  const update = (patch: TextStyleSpec) => onChange({ ...textStyle, ...patch });
  const automatic = (field: "textColor" | "background", color: string) => ({
    color,
    label: "Авто",
    selected: textStyle?.[field] === undefined,
    onSelect: () => {
      const next = { ...textStyle };
      delete next[field];
      onChange(Object.keys(next).length ? next : undefined);
    },
  });

  return (
    <div
      className="shape-settings nokey"
      onKeyDown={(event) => event.stopPropagation()}
      onKeyUp={(event) => event.stopPropagation()}
      onCopy={(event) => event.stopPropagation()}
      onCut={(event) => event.stopPropagation()}
      onPaste={(event) => event.stopPropagation()}
    >
      <fieldset className="shape-settings-section">
        <legend>Оформление текста</legend>
        <div className="shape-settings-grid">
          <label>
            Шрифт
            <FontSelect
              aria-label="Шрифт"
              value={textStyle?.fontFamily ?? "sans"}
              disabled={disabled}
              onValueChange={(fontFamily) => update({ fontFamily })}
            />
          </label>
          <NumberField
            label="Размер текста"
            value={textStyle?.fontSize ?? 15}
            min={8}
            max={144}
            disabled={disabled}
            onChange={(fontSize) => update({ fontSize })}
          />
        </div>
        <div className="shape-settings-segments" role="group" aria-label="Выравнивание текста">
          {alignments.map(([textAlign, label, Icon]) => (
            <button
              key={textAlign}
              type="button"
              title={label}
              aria-label={label}
              aria-pressed={(textStyle?.textAlign ?? "left") === textAlign}
              disabled={disabled}
              onClick={() => update({ textAlign })}
            >
              <Icon size={16} aria-hidden="true" />
            </button>
          ))}
        </div>
        <ColorField
          label="Цвет текста"
          value={textStyle?.textColor ?? automaticText}
          defaultOption={automatic("textColor", automaticText)}
          disabled={disabled}
          onChange={(textColor) => update({ textColor })}
        />
      </fieldset>
      <fieldset className="shape-settings-section">
        <legend>Блок</legend>
        <ColorField
          label="Фон"
          value={background ?? roles.background}
          defaultOption={automatic("background", roles.background)}
          allowTransparent
          disabled={disabled}
          onChange={(background) => update({ background })}
        />
        <div className="text-block-padding">
          <span>Внутренний отступ</span>
          <SurfacePaddingField
            value={textStyle?.padding ?? 18}
            resolveSides={markdownInsets}
            disabled={disabled}
            onChange={(padding) => update({ padding })}
          />
        </div>
      </fieldset>
      <button
        type="button"
        disabled={disabled || !textStyle}
        onClick={() => onChange(undefined)}
      >
        <ArrowCounterClockwise size={15} aria-hidden="true" />
        Сбросить оформление
      </button>
    </div>
  );
}
