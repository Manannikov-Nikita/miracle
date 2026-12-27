import {
  Eraser,
  PaintBucket,
  TextB,
  TextItalic,
  TextT,
  TextUnderline,
} from "@phosphor-icons/react";
import { useRef } from "react";
import type { TableFormatStyle } from "../../shared/visual-table-format";
import ColorPicker from "../colors/ColorPicker";
import { useRoleColors } from "../colors/role-colors";
import AlignmentMenu from "./AlignmentMenu";
import TextStyleMenu from "./TextStyleMenu";
import { textAlignments } from "./text-alignment";
import "./table-format-controls.css";

const marks = [
  { field: "bold", label: "Жирный", Icon: TextB },
  { field: "italic", label: "Курсив", Icon: TextItalic },
  { field: "underline", label: "Подчёркнутый", Icon: TextUnderline },
] as const;

export default function TableFormatControls({
  style,
  resolvedAlign,
  canReset,
  onChange,
}: {
  style: TableFormatStyle;
  resolvedAlign: TableFormatStyle["textAlign"];
  canReset: boolean;
  onChange: (patch: TableFormatStyle | null) => void;
}) {
  const controls = useRef<HTMLDivElement>(null);
  const ink = useRoleColors();
  const colors = [
    { field: "textColor", label: "Цвет текста", Icon: TextT, base: ink.text },
    {
      field: "background",
      label: "Заливка",
      Icon: PaintBucket,
      base: ink.background,
    },
  ] as const;

  return (
    <div
      ref={controls}
      className="table-format-controls"
      onMouseDown={(event) => {
        // Keep focus on the grid until click. The picker portal owns its focus.
        const button = (event.target as Element).closest("button");
        if (event.button === 0 && button && event.currentTarget.contains(button))
          event.preventDefault();
      }}
    >
      <TextStyleMenu
        fontSize={style.fontSize}
        fontFamily={style.fontFamily}
        selection={false}
        onChange={onChange}
      />
      {marks.map(({ field, label, Icon }) => (
        <button
          key={field}
          type="button"
          title={label}
          aria-label={label}
          aria-pressed={style[field] ?? false}
          onClick={() => onChange({ [field]: !style[field] })}
        >
          <Icon
            size={16}
            weight={field === "bold" ? "bold" : "regular"}
            aria-hidden="true"
          />
        </button>
      ))}
      {colors.map(({ field, label, Icon, base }) => (
        <span key={field} className="table-format-color">
          <ColorPicker
            beside={controls}
            label={label}
            value={style[field] ?? base}
            defaultOption={{
              label: "Авто",
              color: base,
              selected: style[field] === undefined,
              onSelect: () => onChange({ [field]: undefined }),
            }}
            onChange={(color) => onChange({ [field]: color })}
          />
          <Icon size={16} aria-hidden="true" />
        </span>
      ))}
      {textAlignments.map(axis => (
        <AlignmentMenu
          key={axis.field}
          axis={axis}
          autoAlign={axis.field === "textAlign" ? resolvedAlign ?? "mixed" : undefined}
          value={axis.field === "textAlign" && "textAlign" in style ? style.textAlign ?? "auto" : style[axis.field]}
          onChange={onChange}
        />
      ))}
      <button
        type="button"
        title="Сбросить форматирование"
        aria-label="Сбросить форматирование"
        disabled={!canReset}
        onClick={() => onChange(null)}
      >
        <Eraser size={16} aria-hidden="true" />
      </button>
    </div>
  );
}
