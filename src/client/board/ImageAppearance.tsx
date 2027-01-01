import { Circle, Square } from "@phosphor-icons/react";
import { useRef, useState, type ReactNode, type RefObject } from "react";
import { BOARD_IMAGE_BORDER_COLOR, type BoardImage } from "../../shared/board-images";
import ColorPicker from "../colors/ColorPicker";
import { useColorDraft } from "../colors/color-edit";
import ShapeFieldMenu from "./ShapeFieldMenu";
import { NumberField, SurfaceIcon } from "./ShapeSettings";
import "./image-tools.css";

export function ImageTool({ label, title = label, pressed, disabled, onClick, children, className }: {
  label: string;
  title?: string;
  pressed?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
  className?: string;
}) {
  return (
    <button type="button" className={className} title={title} aria-label={label}
      aria-pressed={pressed} disabled={disabled} onClick={onClick}>
      {children}
    </button>
  );
}

export function imageAppearanceValues(image: BoardImage) {
  const radius = image.cornerRadius ?? 0;
  return {
    radius: typeof radius === "number" ? radius : radius.percent,
    percent: typeof radius === "object",
    borderWidth: image.borderWidth ?? 0,
    borderColor: image.borderColor ?? BOARD_IMAGE_BORDER_COLOR,
  };
}

type Field = "radius" | "border";
type AppearanceProps = {
  values: Partial<ReturnType<typeof imageAppearanceValues>>;
  limit: number;
  patch: (values: Pick<BoardImage, "cornerRadius" | "borderWidth" | "borderColor">) => void;
  draft?: {
    mode?: Field | "crop";
    menu: RefObject<HTMLDivElement | null>;
    disabled: boolean;
    open: (field: Field) => void;
    close: (cancelled: boolean) => void;
  };
};

function AppearanceFields({ field, values, limit, patch, draft, menu }: AppearanceProps & {
  field: Field;
  menu: RefObject<HTMLDivElement | null>;
}) {
  const border = field === "border";
  const label = border ? "Толщина границы" : "Радиус скругления";
  const [mixedUnit, setMixedUnit] = useState<boolean>();
  const radius = values.percent === undefined ? undefined : values.radius;
  const percent = !border && ((radius === undefined ? mixedUnit : undefined) ?? values.percent ?? false);
  const pixelLimit = Math.min(5000, Number(limit.toFixed(2)));
  const max = border ? Math.min(40, Math.max(1, Math.floor(limit))) : percent ? 50 : pixelLimit;
  const current = border ? values.borderWidth : radius;
  const value = current === undefined ? undefined : Math.min(max, current);
  const set = (next: number) => patch(border ? { borderWidth: next } :
    { cornerRadius: percent ? { percent: next } : next });
  const changeUnit = (toPercent: boolean) => {
    if (toPercent === percent) return;
    // In a mixed selection the unit applies to the next explicit edit.
    if (value === undefined) return setMixedUnit(toPercent);
    const converted = toPercent ? (limit ? Math.min(50, value * 50 / limit) : 0) : value * limit / 50;
    const result = Number(converted.toFixed(2));
    patch({ cornerRadius: toPercent ? { percent: result } : result });
  };
  const borderColor = values.borderColor ?? BOARD_IMAGE_BORDER_COLOR;
  const color = useColorDraft(borderColor, next =>
    patch({ borderColor: next, borderWidth: values.borderWidth || 1 }));
  return (
    <div className="image-appearance-controls">
      {border ? (
        <span onKeyDownCapture={draft ? color.onKeyDownCapture : undefined}>
          <ColorPicker beside={menu} label="Цвет границы" value={borderColor}
            mixed={values.borderColor === undefined}
            className={values.borderColor === undefined ? "shape-color-mixed" : undefined}
            onChange={draft ? color.onChange : next => patch({ borderColor: next })} />
        </span>
      ) : (
        <ImageTool label="Круг (50 %)" pressed={percent && value === 50}
          onClick={() => patch({ cornerRadius: { percent: 50 } })}>
          <Circle size={16} aria-hidden="true" />
        </ImageTool>
      )}
      <input type="range" min={0} max={max} value={value ?? 0}
        aria-label={label} aria-valuetext={value === undefined ? "Разные значения" : value + (percent ? " %" : " px")}
        onChange={event => set(event.target.valueAsNumber)} />
      <NumberField key={percent ? "%" : "px"} label={border ? label + ", пикс." : ""}
        ariaLabel={label + (percent ? ", %" : ", пикс.")} min={0} max={max} value={value}
        disabled={false} inlineUnit={border ? "px" : undefined} onChange={set} />
      {!border && (
        <span className="image-radius-units" role="group" aria-label="Единицы радиуса">
          <ImageTool label="Пиксели" pressed={!percent} onClick={() => changeUnit(false)}>px</ImageTool>
          <ImageTool label="Проценты" pressed={percent} onClick={() => changeUnit(true)}>%</ImageTool>
        </span>
      )}
    </div>
  );
}

export default function ImageAppearance(props: AppearanceProps) {
  const { values: { radius, percent, borderWidth, borderColor }, draft } = props;
  const borderMenu = useRef<HTMLDivElement>(null);
  const menu = draft?.menu ?? borderMenu;
  const menuProps = (field: Field) => draft ? {
    open: draft.mode === field,
    disabled: draft.disabled,
    contentRef: draft.mode === field ? menu : undefined,
    onOpen: () => draft.open(field),
    onClose: (cancelled: boolean) => {
      if (draft.mode === field) draft.close(cancelled);
    },
  } : { contentRef: field === "border" ? menu : undefined };
  const mixedBorder = borderWidth === undefined || borderColor === undefined;
  return (
    <>
      <ShapeFieldMenu {...menuProps("radius")} label="Скругление углов"
        description={radius === undefined || percent === undefined ? "Разные радиусы" : radius + (percent ? " %" : " px")}
        trigger={<SurfaceIcon field="radius" size={17} />}>
        <AppearanceFields {...props} field="radius" menu={menu} />
      </ShapeFieldMenu>
      <ShapeFieldMenu {...menuProps("border")} label="Граница"
        description={borderWidth === 0 ? "Без границы" : mixedBorder ? "Разные границы" :
          `${borderWidth} px · ${borderColor.toUpperCase()}`}
        triggerClassName={borderWidth === 0 ? undefined : "table-format-color" + (mixedBorder ? " shape-color-mixed" : "")}
        trigger={<>
          <Square size={16} aria-hidden="true" />
          {borderWidth !== 0 && (
            <span className="miracle-color-chip" aria-hidden="true" style={{ backgroundColor: mixedBorder ? undefined : borderColor }} />
          )}
        </>}>
        <AppearanceFields {...props} field="border" menu={menu} />
      </ShapeFieldMenu>
    </>
  );
}
