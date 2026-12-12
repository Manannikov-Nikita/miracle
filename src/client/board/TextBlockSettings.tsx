import { resolveTextStyle, type TextStyleSpec } from "../../shared/text-style";
import { TextSettings } from "./ShapeSettings";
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

export default function TextBlockSettings({
  textStyle,
  disabled,
  onChange,
}: {
  textStyle?: TextStyleSpec;
  disabled: boolean;
  onChange: (style: TextStyleSpec) => void;
}) {
  const fontFamily = useBoardFont("text", textStyle?.fontFamily);
  const resolved = resolveTextStyle({ ...textStyle, fontFamily });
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
      />
    </div>
  );
}
