import { DropHalf } from "@phosphor-icons/react";
import type { ChartMarkStyle } from "../../shared/types";
import ColorPicker from "../colors/ColorPicker";
import { Select } from "../components/Select";
import "./chart-mark-settings.css";

export function setMarkProperty<K extends keyof ChartMarkStyle>(
  style: ChartMarkStyle,
  property: K,
  value: ChartMarkStyle[K],
): ChartMarkStyle {
  const next = { ...style };
  if (value === undefined) delete next[property];
  else next[property] = value;
  return next;
}

export default function ChartMarkStyleFields({
  style,
  context,
  disabled,
  onChange,
  baseColor,
  includeColor = false,
}: {
  style: ChartMarkStyle;
  context: string;
  disabled: boolean;
  onChange: (next: ChartMarkStyle) => void;
  baseColor: string;
  includeColor?: boolean;
}) {
  const set = <K extends keyof ChartMarkStyle>(
    key: K,
    value: ChartMarkStyle[K],
  ) => onChange(setMarkProperty(style, key, value));
  const colorField = (property: "color" | "borderColor", label: string) => (
    <ColorPicker
      label={`${label} · ${context}`}
      value={style[property] ?? style.color ?? baseColor}
      disabled={disabled}
      onChange={(color) => set(property, color)}
      defaultOption={{
        color:
          property === "borderColor" ? (style.color ?? baseColor) : baseColor,
        label: "Без изменений",
        selected: style[property] === undefined,
        onSelect: () => set(property, undefined),
      }}
    />
  );
  return (
    <div className="chart-mark-fields">
      <label className="board-chart-field">
        Подпись
        <Select
          aria-label={`Подпись значения · ${context}`}
          disabled={disabled}
          value={style.showLabel === undefined ? "" : String(style.showLabel)}
          options={[
            { value: "", label: "Как в графике" },
            { value: "true", label: "Показать" },
            { value: "false", label: "Скрыть" },
          ]}
          onValueChange={(value) =>
            set("showLabel", value === "" ? undefined : value === "true")
          }
        />
      </label>
      <div className="board-chart-field">
        <div className="chart-mark-color">
          {includeColor ? (
            <>Цвет{colorField("color", "Цвет")}</>
          ) : (
            "Непрозрачность"
          )}
        </div>
        <label
          className="board-number-with-unit"
          data-tooltip="Непрозрачность, %"
        >
          <DropHalf size={15} aria-hidden />
          <input
            type="number"
            aria-label={`Непрозрачность · ${context}`}
            min={0}
            max={100}
            step="any"
            placeholder="Авто"
            disabled={disabled}
            value={
              style.opacity === undefined
                ? ""
                : Number((style.opacity * 100).toFixed(8))
            }
            onChange={(e) => {
              if (e.target.value === "") set("opacity", undefined);
              else if (e.target.validity.valid)
                set("opacity", e.target.valueAsNumber / 100);
            }}
          />
          <span aria-hidden>%</span>
        </label>
      </div>
      <label className="board-chart-field">
        Узор
        <Select
          aria-label={`Узор · ${context}`}
          value={style.pattern ?? ""}
          disabled={disabled}
          options={[
            { value: "", label: "Авто" },
            { value: "none", label: "Без узора" },
            { value: "diagonal", label: "Диагональ" },
            { value: "crosshatch", label: "Штриховка крестом" },
            { value: "dots", label: "Точки" },
          ].map((option) => ({
            ...option,
            content: option.value ? (
              <span
                className="chart-pattern-option"
                data-pattern={option.value}
              >
                {option.label}
              </span>
            ) : undefined,
          }))}
          onValueChange={(value) =>
            set("pattern", (value || undefined) as ChartMarkStyle["pattern"])
          }
        />
      </label>
      <div className="board-chart-field">
        <div className="chart-mark-color">
          Обводка{colorField("borderColor", "Цвет обводки")}
        </div>
        <div className="chart-mark-border">
          <label
            className="board-number-with-unit"
            data-tooltip="Толщина обводки, пикс."
          >
            <input
              type="number"
              aria-label={`Толщина обводки · ${context}`}
              min={0}
              max={8}
              step="any"
              placeholder="Авто"
              disabled={disabled}
              value={style.borderWidth ?? ""}
              onChange={(e) => {
                if (e.target.value === "") set("borderWidth", undefined);
                else if (e.target.validity.valid)
                  set("borderWidth", e.target.valueAsNumber);
              }}
            />
            <span aria-hidden>px</span>
          </label>
          <Select
            aria-label={`Линия обводки · ${context}`}
            value={style.borderStyle ?? ""}
            disabled={disabled}
            options={[
              { value: "", label: "Авто" },
              { value: "solid", label: "Сплошная" },
              { value: "dashed", label: "Штриховая" },
              { value: "dotted", label: "Точечная" },
            ].map((option) => ({
              ...option,
              content: option.value ? (
                <span className="chart-line-option" data-line={option.value}>
                  <span>{option.label}</span>
                </span>
              ) : undefined,
            }))}
            onValueChange={(value) =>
              set(
                "borderStyle",
                (value || undefined) as ChartMarkStyle["borderStyle"],
              )
            }
          />
        </div>
      </div>
    </div>
  );
}
