import {
  ArrowCounterClockwise,
  TextAlignCenter,
  TextAlignLeft,
  TextAlignRight,
} from "@phosphor-icons/react";
import {
  tableFontSize,
  type SlideTableSpec,
  type TableAppearance,
} from "../../shared/tableTypes";
import ColorPicker from "../colors/ColorPicker";
import { useRoleColors } from "../colors/role-colors";
import { resolveSurfaceColors, resolveTableAppearanceColors } from "../../shared/board-role-colors";
import SurfaceColorPicker from "./SurfaceColorPicker";
import InspectorSection from "./InspectorSection";
import { NumberField, SurfacePaddingField } from "./ShapeSettings";
import { fontLabel } from "./text-fonts";
import FontSelect from "../components/FontSelect";
import { tableInk } from "./table-appearance";
import {
  mixTableColors,
  presentationTableStyle,
  slideTableDefaults,
} from "./presentation-table-style";

const alignments = [
  { value: undefined, label: "Авто", icon: null },
  { value: "left", label: "По левому краю", icon: TextAlignLeft },
  { value: "center", label: "По центру", icon: TextAlignCenter },
  { value: "right", label: "По правому краю", icon: TextAlignRight },
] as const;

export function TableAlignment({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string;
  value?: TableAppearance["rowAlign"];
  disabled: boolean;
  onChange: (align: TableAppearance["rowAlign"]) => void;
}) {
  return (
    <div className="table-segments table-align" role="group" aria-label={label}>
      {alignments.map(({ value: align, label: title, icon: Icon }) => (
        <button
          type="button"
          key={title}
          aria-label={title}
          title={title}
          aria-pressed={value === align}
          disabled={disabled}
          onClick={() => onChange(align)}
        >
          {Icon ? <Icon size={16} aria-hidden="true" /> : title}
        </button>
      ))}
    </div>
  );
}

type ColorField =
  | "headerBackground"
  | "headerColor"
  | "rowBackground"
  | "rowColor"
  | "alternateBackground";
type SwitchField = "striped" | "verticalLines" | "horizontalLines";
type Surface = NonNullable<SlideTableSpec["surface"]>;
export type SlideSurfaceControl = {
  surface?: Surface;
  background: string;
  gradientEnd?: string;
  change: (surface: Surface) => void;
  reset: () => void;
};

export function TableSurfaceSettings({
  slide,
  appearance,
  disabled,
}: {
  slide: SlideSurfaceControl;
  appearance?: TableAppearance;
  disabled: boolean;
}) {
  const { surface, background, gradientEnd, change } = slide;
  const roles = useRoleColors();
  const painted = appearance && resolveTableAppearanceColors(appearance, roles);
  const { lowContrast, fill } = presentationTableStyle(
    painted,
    surface && resolveSurfaceColors(surface, roles),
    background,
    gradientEnd,
  );
  const autoFill = !surface || surface.mode === "auto"
    ? fill
    : presentationTableStyle(painted, undefined, background, gradientEnd).fill;
  return (
    <>
      <div className="table-appearance-color">
        <span>Подложка</span>
        <SurfaceColorPicker
          surface={surface ?? { mode: "auto" }}
          automatic={autoFill ?? background}
          disabled={disabled}
          onChange={(patch) => change({ ...surface, ...patch })}
        />
      </div>
      {surface?.mode !== "transparent" && (
        <div className="text-block-padding">
          <span>Отступ подложки</span>
          <SurfacePaddingField
            value={surface?.padding ?? 0}
            disabled={disabled}
            onChange={(padding) =>
              change({ mode: "auto", ...surface, padding })
            }
          />
        </div>
      )}
      {lowContrast && (
        <p className="table-setting-warning" role="status">
          {surface?.mode === "transparent" && gradientEnd
            ? "На градиенте текст может сливаться с фоном. Выберите подложку «Авто»."
            : "Текст сливается с фоном. Измените цвет текста или заливку строк и заголовков."}
        </p>
      )}
    </>
  );
}

export default function TableAppearanceSettings({
  appearance,
  slide,
  disabled,
  onChange,
}: {
  appearance?: TableAppearance;
  slide?: SlideSurfaceControl;
  disabled: boolean;
  onChange: (appearance?: TableAppearance) => void;
}) {
  const ink = useRoleColors();
  const defaults = slide
    ? slideTableDefaults
    : {
        headerFontSize: tableFontSize.default,
        rowFontSize: tableFontSize.default,
        striped: false,
        verticalLines: true,
        horizontalLines: true,
      };
  function set<K extends keyof TableAppearance>(
    field: K,
    value: TableAppearance[K],
  ) {
    const next = { ...appearance };
    if (value === undefined) delete next[field];
    else next[field] = value;
    onChange(Object.keys(next).length ? next : undefined);
  }
  function automaticColor(field: ColorField) {
    const reset = resolveTableAppearanceColors({ ...appearance }, ink);
    delete reset[field];
    if (slide) {
      const style = presentationTableStyle(
        reset,
        slide.surface && resolveSurfaceColors(slide.surface, ink),
        slide.background,
        slide.gradientEnd,
      );
      const base = style.fill ?? slide.background;
      const color = style.appearance[field] ?? base;
      // Transparent slides use translucent header and stripe overlays.
      return color.length === 9
        ? mixTableColors(
            base,
            color.slice(0, 7),
            parseInt(color.slice(7), 16) / 255,
          )
        : color;
    }
    const text = tableInk(reset);
    if (field === "headerColor") return text.header ?? ink.muted;
    if (field === "rowColor") return text.row ?? ink.text;
    if (field === "alternateBackground")
      return mixTableColors(
        reset.rowBackground ?? ink.background,
        text.row ?? ink.text,
        0.08,
      );
    return ink.background;
  }
  function colorField(field: ColorField, label: string, caption = label) {
    const color = appearance?.[field];
    const automatic = automaticColor(field);
    return (
      <div className="table-appearance-color">
        <span>{caption}</span>
        <ColorPicker
          label={label}
          value={color ?? automatic}
          disabled={disabled}
          onChange={(value) => set(field, value)}
          defaultOption={{
            color: automatic,
            label: "Авто",
            selected: !color,
            onSelect: () => set(field, undefined),
          }}
        />
      </div>
    );
  }
  function toggle(field: SwitchField, label: string) {
    const defaultValue = defaults[field];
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
    const size = appearance?.[sizeKey] ?? defaults[sizeKey];
    return (
      <InspectorSection
        name={name}
        value={`${family ? fontLabel(family) : "Авто"} · ${size} px`}
      >
        <div className="table-appearance-font">
          <span>Шрифт</span>
          <FontSelect
            auto
            aria-label={`Шрифт ${scope}`}
            value={family}
            disabled={disabled}
            onValueChange={(next) => set(familyKey, next)}
          />
          <NumberField
            label={`Размер текста ${scope}`}
            inlineUnit="px"
            value={size}
            min={tableFontSize.min}
            max={tableFontSize.max}
            disabled={disabled}
            onChange={(value) =>
              set(sizeKey, value === defaults[sizeKey] ? undefined : value)
            }
          />
        </div>
        <div className="table-appearance-align">
          <span>Выравнивание</span>
          <TableAlignment
            label={`Выравнивание ${scope}`}
            value={appearance?.[alignKey]}
            disabled={disabled}
            onChange={(value) => set(alignKey, value)}
          />
        </div>
        {colorField(`${part}Background`, `Фон ${scope}`, "Фон")}
        {colorField(`${part}Color`, `Цвет текста ${scope}`, "Цвет текста")}
        {!header && toggle("striped", "Чередовать фон строк")}
        {!header &&
          (appearance?.striped ?? defaults.striped) &&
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
      <div className="table-lines">
        {toggle("verticalLines", "Вертикальные линии")}
        {toggle("horizontalLines", "Горизонтальные линии")}
      </div>
      <button
        type="button"
        className="table-setting-reset"
        disabled={disabled || (!appearance && !slide?.surface)}
        onClick={() => (slide ? slide.reset() : onChange(undefined))}
      >
        <ArrowCounterClockwise size={15} aria-hidden="true" />
        Сбросить оформление
      </button>
    </section>
  );
}
