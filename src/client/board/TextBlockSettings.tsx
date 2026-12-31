import { resolveTextStyle, type TextStyleSpec } from "../../shared/text-style";
import { ColorField, SurfacePaddingField, TextSettings } from "./ShapeSettings";
import { useBoardFont } from "../font-preferences";

const typographyPresets = [
  {
    short: "H1",
    label: "Заголовок первого уровня",
    style: { fontFamily: "display", fontSize: 64, bold: true },
  },
  {
    short: "H2",
    label: "Заголовок второго уровня",
    style: { fontFamily: "display", fontSize: 48, bold: true },
  },
  {
    short: "P",
    label: "Основной текст",
    style: { fontFamily: "humanist", fontSize: 32, bold: false },
  },
  {
    short: "Cap",
    label: "Подпись",
    style: { fontFamily: "humanist", fontSize: 20, bold: false },
  },
] as const satisfies readonly { short: string; label: string; style: TextStyleSpec }[];

const sizingOptions = [
  ["auto", "По тексту", "Подбирать ширину и высоту по тексту"],
  ["height", "Автовысота", "Сохранять ширину и подбирать высоту"],
  ["fixed", "Вручную", "Сохранять ширину и увеличивать высоту, только если текст не помещается"],
] as const;

export default function TextBlockSettings({
  textStyle,
  ink,
  disabled,
  onChange,
}: {
  textStyle?: TextStyleSpec;
  ink?: string;
  disabled: boolean;
  onChange: (style: TextStyleSpec) => void;
}) {
  const fontFamily = useBoardFont("text", textStyle?.fontFamily);
  const resolved = resolveTextStyle({ textColor: ink, ...textStyle, fontFamily });
  const updateStyle = (patch: TextStyleSpec) => {
    if (!disabled) onChange({ ...textStyle, ...patch });
  };
  return (
    <div
      className="shape-settings text-block-settings nokey"
      onKeyDown={(event) => event.stopPropagation()}
      onKeyUp={(event) => event.stopPropagation()}
      onCopy={(event) => event.stopPropagation()}
      onCut={(event) => event.stopPropagation()}
      onPaste={(event) => event.stopPropagation()}
    >
      <fieldset className="shape-settings-section">
        <legend>Роль текста</legend>
        <div className="shape-settings-segments">
          {typographyPresets.map(({ short, label, style }) => (
            <button
              type="button"
              key={short}
              title={label}
              aria-label={`${short} — ${label}`}
              aria-pressed={
                resolved.fontFamily === style.fontFamily &&
                resolved.fontSize === style.fontSize &&
                resolved.bold === style.bold
              }
              disabled={disabled}
              onClick={() => updateStyle(style)}
            >
              {short}
            </button>
          ))}
        </div>
      </fieldset>
      <TextSettings
        value={resolved}
        disabled={disabled}
        update={updateStyle}
        defaultColor={ink ? {
          color: ink,
          label: "Авто",
          selected: textStyle?.textColor === undefined,
          onSelect: () => {
            const next = { ...textStyle };
            delete next.textColor;
            onChange(next);
          },
        } : undefined}
      />
      <fieldset className="shape-settings-section">
        <legend>Блок</legend>
        <div className="shape-settings-segments" role="group" aria-label="Размер блока">
          {sizingOptions.map(([sizing, label, title]) => (
            <button
              type="button"
              key={sizing}
              title={title}
              aria-pressed={(textStyle?.sizing ?? "height") === sizing}
              disabled={disabled}
              onClick={() => updateStyle({ sizing })}
            >
              {label}
            </button>
          ))}
        </div>
        <ColorField
          label="Подложка"
          value={textStyle?.background ?? "transparent"}
          allowTransparent
          disabled={disabled}
          onChange={(background) => updateStyle({ background })}
        />
        <div className="text-block-padding">
          <span>Отступ подложки</span>
          <SurfacePaddingField
            value={textStyle?.padding ?? 0}
            disabled={disabled}
            onChange={(padding) => updateStyle({ padding })}
          />
        </div>
      </fieldset>
    </div>
  );
}
