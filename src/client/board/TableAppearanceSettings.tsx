import type { TableAppearance } from "../../shared/tableTypes";
import ColorPicker from "../colors/ColorPicker";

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
  function colorField(field: ColorField, label: string) {
    const color = appearance?.[field];
    return (
      <div className="table-appearance-color">
        <span>{label}</span>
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
  return (
    <section
      className="table-setting-section table-appearance"
      aria-label="Оформление"
    >
      <h3>Оформление</h3>
      {colorField("headerBackground", "Фон заголовков")}
      {colorField("headerColor", "Цвет текста заголовков")}
      {colorField("rowBackground", "Фон строк")}
      {colorField("rowColor", "Цвет текста строк")}
      {toggle("striped", "Чередовать фон строк", false)}
      {appearance?.striped &&
        colorField("alternateBackground", "Фон чётных строк")}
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
