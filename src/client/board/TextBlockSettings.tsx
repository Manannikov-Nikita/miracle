import { resolveTextStyle, type TextStyleSpec } from "../../shared/text-style";
import { TextSettings } from "./ShapeSettings";

const typographyPresets = [
  {
    label: "Заголовок",
    style: { fontFamily: "display", fontSize: 64, bold: true },
  },
  {
    label: "Основной текст",
    style: { fontFamily: "humanist", fontSize: 32, bold: false },
  },
  {
    label: "Подпись",
    style: { fontFamily: "humanist", fontSize: 20, bold: false },
  },
] as const satisfies readonly { label: string; style: TextStyleSpec }[];

export default function TextBlockSettings({
  textStyle,
  disabled,
  onChange,
}: {
  textStyle?: TextStyleSpec;
  disabled: boolean;
  onChange: (style: TextStyleSpec) => void;
}) {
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
          {typographyPresets.map(({ label, style }) => (
            <button
              type="button"
              key={label}
              aria-label={label}
              disabled={disabled}
              onClick={() => updateStyle(style)}
            >
              {label}
            </button>
          ))}
        </div>
      </fieldset>
      <TextSettings
        value={resolveTextStyle(textStyle)}
        disabled={disabled}
        update={updateStyle}
      />
    </div>
  );
}
