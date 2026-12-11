import {
  TextAlignCenter,
  TextAlignLeft,
  TextAlignRight,
} from "@phosphor-icons/react";
import { tableFontSize, type TableAppearance } from "../../shared/tableTypes";
import ColorPicker from "../colors/ColorPicker";
import { Select } from "../components/Select";
import InspectorSection from "./InspectorSection";
import { NumberField } from "./ShapeSettings";
import { textFontOptions } from "./text-fonts";

const fonts = [{ value: "", label: "Авто" }, ...textFontOptions];
const alignments = [
  { value: undefined, label: "Авто", icon: null },
  { value: "left", label: "По левому краю", icon: TextAlignLeft },
  { value: "center", label: "По центру", icon: TextAlignCenter },
  { value: "right", label: "По правому краю", icon: TextAlignRight },
] as const;

type ColorField =
  | "headerBackground"
  | "headerColor"
  | "rowBackground"
  | "rowColor"
  | "alternateBackground";
type SwitchField = "striped" | "verticalLines" | "horizontalLines";

export default function TableAppearanceSettings({
  appearance,
  disabled,
  onChange,
}: {
  appearance?: TableAppearance;
  disabled: boolean;
  onChange: (appearance?: TableAppearance) => void;
}) {
  function set<K extends keyof TableAppearance>(
    field: K,
    value: TableAppearance[K],
  ) {
    const next = { ...appearance };
    if (value === undefined) delete next[field];
    else next[field] = value;
    onChange(Object.keys(next).length ? next : undefined);
  }
  function colorField(field: ColorField, label: string, caption = label) {
    const color = appearance?.[field];
    return (
      <div className="table-appearance-color">
        <span>{caption}</span>
        <span className="table-appearance-value">
          {color?.toUpperCase() ?? "Авто"}
        </span>
        <ColorPicker
          label={label}
          value={
            color ??
            (field === "headerColor" || field === "rowColor"
              ? "#20252b"
              : "#ffffff")
          }
          compact
          addTrigger={!color}
          disabled={disabled}
          onChange={(value) => set(field, value)}
          confirmation={{
            label: "Применить",
            onRemove: color
              ? () => {
                  set(field, undefined);
                  return true;
                }
              : undefined,
          }}
        />
      </div>
    );
  }
  function toggle(field: SwitchField, label: string, defaultValue: boolean) {
    return (
      <label className="table-setting-check">
        <input
          type="checkbox"
          checked={appearance?.[field] ?? defaultValue}
          disabled={disabled}
          onChange={({ currentTarget: { checked } }) =>
            set(field, checked === defaultValue ? undefined : checked)
          }
        />
        {label}
      </label>
    );
  }
  function textSection(part: "header" | "row") {
    const header = part === "header";
    const name = header ? "Заголовки" : "Строки";
    const scope = header ? "заголовков" : "строк";
    const familyKey = `${part}FontFamily` as const;
    const sizeKey = `${part}FontSize` as const;
    const alignKey = `${part}Align` as const;
    const family = appearance?.[familyKey] ?? "";
    const font = fonts.find(({ value }) => value === family);
    const size = appearance?.[sizeKey] ?? tableFontSize.default;
    return (
      <InspectorSection
        name={name}
        value={`${font?.label ?? "Авто"} · ${size} px`}
      >
        <div className="table-appearance-font">
          <label>
            Шрифт
            <Select
              aria-label={`Шрифт ${scope}`}
              value={family}
              options={fonts}
              disabled={disabled}
              onValueChange={(next) =>
                set(
                  familyKey,
                  textFontOptions.find(({ value }) => value === next)?.value,
                )
              }
            />
          </label>
          <NumberField
            label="Размер, px"
            ariaLabel={`Размер текста ${scope}`}
            value={size}
            min={tableFontSize.min}
            max={tableFontSize.max}
            disabled={disabled}
            onChange={(value) =>
              set(sizeKey, value === tableFontSize.default ? undefined : value)
            }
          />
        </div>
        <div className="table-appearance-align">
          <span>Выравнивание</span>
          <div
            className="shape-settings-segments shape-settings-alignment"
            role="group"
            aria-label={`Выравнивание ${scope}`}
          >
            {alignments.map(({ value, label, icon: Icon }) => (
              <button
                type="button"
                key={label}
                aria-label={label}
                title={label}
                aria-pressed={appearance?.[alignKey] === value}
                disabled={disabled}
                onClick={() => set(alignKey, value)}
              >
                {Icon ? <Icon size={16} aria-hidden="true" /> : label}
              </button>
            ))}
          </div>
        </div>
        {colorField(`${part}Background`, `Фон ${scope}`, "Фон")}
        {colorField(`${part}Color`, `Цвет текста ${scope}`, "Цвет текста")}
        {!header && toggle("striped", "Чередовать фон строк", false)}
        {!header &&
          appearance?.striped &&
          colorField("alternateBackground", "Фон чётных строк")}
      </InspectorSection>
    );
  }
  return (
    <section className="table-appearance" aria-label="Оформление">
      <div className="board-inspector-sections">
        {textSection("header")}
        {textSection("row")}
      </div>
      {toggle("verticalLines", "Вертикальные линии", true)}
      {toggle("horizontalLines", "Горизонтальные линии", true)}
      <button
        type="button"
        className="table-setting-reset"
        disabled={disabled || !appearance}
        onClick={() => onChange(undefined)}
      >
        Сбросить оформление
      </button>
    </section>
  );
}
