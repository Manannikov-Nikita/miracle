import {
  Eraser,
  MouseScroll,
  PaintBucket,
  Table,
  TextB,
  TextItalic,
  TextT,
  TextUnderline,
} from "@phosphor-icons/react";
import { useRef, type ReactNode } from "react";
import type { TableFormatStyle } from "../../shared/visual-table-format";
import ColorPicker from "../colors/ColorPicker";
import { useRoleColors } from "../colors/role-colors";
import AlignmentMenu from "./AlignmentMenu";
import LineSpacingMenu from "./LineSpacingMenu";
import TextStyleMenu from "./TextStyleMenu";
import "./table-format-controls.css";

const marks = [
  { field: "bold", label: "Жирный", Icon: TextB, key: "B", ru: "И" },
  { field: "italic", label: "Курсив", Icon: TextItalic, key: "I", ru: "Ш" },
  { field: "underline", label: "Подчёркнутый", Icon: TextUnderline, key: "U", ru: "Г" },
] as const;

export function tableFormatShortcut(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
      event.altKey || event.shiftKey || event.metaKey === event.ctrlKey) return;
  if (event.code === "Backslash" || event.key === "\\") return "reset" as const;
  const letter = event.key.toUpperCase();
  return marks.find(({ key, ru }) => /^[A-Z]$/.test(letter)
    ? key === letter : event.code === "Key" + key || letter === ru)?.field;
}

export function toggleTableMark(style: TableFormatStyle, field: (typeof marks)[number]["field"]) {
  return { [field]: !style[field] };
}

export type TableFormatOption = {
  kind: "headerRow" | "scrollable";
  active: boolean;
  toggle: () => void;
};

export default function TableFormatControls({
  option,
  conditionalFormatting,
  style,
  resolvedAlign,
  canReset,
  onChange,
}: {
  option?: TableFormatOption;
  conditionalFormatting?: ReactNode;
  style: TableFormatStyle;
  resolvedAlign: TableFormatStyle["textAlign"];
  canReset: boolean;
  onChange: (patch: TableFormatStyle | null) => void;
}) {
  const controls = useRef<HTMLDivElement>(null);
  const ink = useRoleColors();
  const optionLabel = option?.kind === "headerRow" ? "Строка заголовков" : "Прокрутка таблицы";
  const OptionIcon = option?.kind === "headerRow" ? Table : MouseScroll;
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
      {option && (
        <button
          type="button"
          title={optionLabel}
          aria-label={optionLabel}
          aria-pressed={option.active}
          onClick={option.toggle}
        >
          <OptionIcon size={17} weight={option.active ? "fill" : "regular"} aria-hidden="true" />
        </button>
      )}
      <TextStyleMenu
        fontSize={style.fontSize}
        fontFamily={style.fontFamily}
        textColor={style.textColor}
        hexOnly
        selection={false}
        onChange={onChange}
      />
      {marks.map(({ field, label, Icon, key }) => (
        <button
          key={field}
          type="button"
          title={label}
          aria-label={label}
          aria-pressed={style[field] ?? false}
          aria-keyshortcuts={`Meta+${key} Control+${key}`}
          data-shortcut={`Mod+${key}`}
          onClick={() => onChange(toggleTableMark(style, field))}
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
      {conditionalFormatting}
      <AlignmentMenu value={style} autoAlign={resolvedAlign ?? "mixed"} onChange={onChange} />
      <LineSpacingMenu
        value={style.lineHeight}
        mixed={!Object.hasOwn(style, "lineHeight")}
        onChange={lineHeight => onChange({ lineHeight })}
      />
      <button
        type="button"
        title="Сбросить форматирование"
        aria-label="Сбросить форматирование"
        aria-keyshortcuts={"Meta+\\ Control+\\"}
        data-shortcut="Mod+Backslash"
        disabled={!canReset}
        onClick={() => onChange(null)}
      >
        <Eraser size={16} aria-hidden="true" />
      </button>
    </div>
  );
}
