import AlignmentMenu from "./AlignmentMenu";
import {
  Eraser, PaintBucket,
  TextB, TextItalic, TextStrikethrough, TextT, TextUnderline,
} from "@phosphor-icons/react";
import type { RefObject } from "react";
import ColorPicker from "../colors/ColorPicker";
import TextListMenu from "./TextListMenu";
import LineSpacingMenu from "./LineSpacingMenu";
import TextStyleMenu from "./TextStyleMenu";
import type { TextStyleRun, TextStyleSpec } from "../../shared/text-style";
import type { ShapeSpec } from "../../shared/shapes";
import type { TextEditorSelection } from "./text-editor-selection";
import type { ListKind } from "./text-list";
import TextFormatBar from "./TextFormatBar";
import { FormatDivider } from "./CanvasFormatBar";
import ShapeFormatControls from "./ShapeFormatControls";
import { stickyNoteFill } from "./text-format";

type InlineStyle = Omit<TextStyleRun, "start" | "end">;
export const selectionMarks = [
  { style: "bold", label: "Жирный шрифт выделения", Icon: TextB, key: "B" },
  { style: "italic", label: "Курсив", Icon: TextItalic, key: "I" },
  { style: "underline", label: "Подчёркнутый", Icon: TextUnderline, key: "U" },
  { style: "strikethrough", label: "Зачёркнутый", Icon: TextStrikethrough, key: "Shift+X" },
] as const;

type Alignment = Required<Pick<TextStyleSpec, "textAlign" | "verticalAlign">>;
type Marks = Pick<InlineStyle, (typeof selectionMarks)[number]["style"]>;

export function TextMarkButtons({ marks, selection, shortcuts, onChange }: {
  marks: Marks;
  selection?: boolean;
  shortcuts?: boolean;
  onChange: (patch: Marks) => void;
}) {
  return selectionMarks.map(({ style, label, Icon, key }) => {
    if (!selection && style === "strikethrough") return null;
    const name = !selection && style === "bold" ? "Жирный" : label;
    return (
      <button
        type="button"
        key={style}
        className="board-text-format-action"
        aria-label={name}
        aria-pressed={marks[style] ?? "mixed"}
        aria-keyshortcuts={shortcuts ? `Meta+${key} Control+${key}` : undefined}
        data-shortcut={shortcuts ? `Mod+${key}` : undefined}
        onClick={() => onChange({ [style]: marks[style] !== true })}
      >
        <Icon size={16} weight={style === "bold" ? "bold" : "regular"} aria-hidden="true" />
      </button>
    );
  });
}

export default function TextSelectionToolbar({
  anchor, toolbar, selection, baseColor, color, mixedColor, styleColor, fontSize, fontFamily,
  marks, canReset, onReset, onChange, onReturnToEditor, onFinish, background,
  alignment, shape, shapeShortSide, ink, onShapeChange, note, listKind, onListChange, lineHeight, mixedLineHeight, onLineHeightChange,
}: {
  anchor: RefObject<HTMLDivElement | null>;
  toolbar: RefObject<HTMLDivElement | null>;
  selection?: TextEditorSelection;
  baseColor: string;
  color?: string;
  mixedColor: boolean;
  styleColor?: string;
  fontSize?: number;
  fontFamily: InlineStyle["fontFamily"];
  marks: Marks;
  canReset: boolean;
  onReset: () => void;
  onChange: (patch: TextStyleSpec & { strikethrough?: boolean }) => void;
  onReturnToEditor?: (collapse?: boolean) => void;
  listKind?: ListKind;
  onListChange: (kind: ListKind) => void;
  lineHeight?: TextStyleSpec["lineHeight"];
  mixedLineHeight?: boolean;
  onLineHeightChange: (height: TextStyleSpec["lineHeight"]) => void;
  onFinish: () => void;
  background?: string;
  note?: { color?: string; presentation?: boolean; autoSize: boolean; onChange: (color?: string) => void };
  alignment: Alignment;
  shape?: ShapeSpec;
  shapeShortSide?: number;
  ink?: string;
  onShapeChange: (shape: ShapeSpec) => void;
}) {
  return (
    <TextFormatBar
      anchor={anchor}
      toolbar={toolbar}
      label={selection ? "Форматирование выделения" : shape ? "Форматирование фигуры"
        : note ? "Форматирование стикера" : "Форматирование текста"}
      onReturnToEditor={onReturnToEditor}
      onFinish={onFinish}
    >
      {shape && !selection && (
        <>
          <ShapeFormatControls
            shape={shape}
            shortSide={shapeShortSide}
            ink={ink}
            toolbar={toolbar}
            onChange={onShapeChange}
            onReturnToEditor={onReturnToEditor}
          />
          <FormatDivider />
        </>
      )}
      <TextStyleMenu
        fontFamily={fontFamily}
        fontSize={fontSize}
        textColor={styleColor}
        autoSize={note?.autoSize}
        selection={!!selection}
        onChange={onChange}
        onReturnToEditor={onReturnToEditor}
      />
      <TextMarkButtons marks={marks} selection={!!selection} shortcuts={!!onReturnToEditor} onChange={onChange} />
      <span className="table-format-color">
        <ColorPicker
          beside={toolbar}
          value={color ?? baseColor}
          mixed={mixedColor}
          label={selection ? "Цвет выделенного текста" : "Цвет текста"}
          defaultOption={{
            color: baseColor,
            label: "Авто",
            selected: !mixedColor && color === undefined,
            onSelect: () => onChange({ textColor: undefined }),
          }}
          onChange={(textColor) => onChange({ textColor })}
        />
        <TextT size={16} aria-hidden="true" />
      </span>
      {!selection && !shape && (
        <span className="table-format-color">
          {note ? (
            <ColorPicker
              beside={toolbar}
              label="Цвет стикера"
              {...stickyNoteFill(note.color, !!note.presentation, note.onChange)}
            />
          ) : (
            <ColorPicker
              beside={toolbar}
              label="Заливка"
              value={background ?? "transparent"}
              allowTransparent
              onChange={(background) => onChange({ background })}
            />
          )}
          <PaintBucket size={16} aria-hidden="true" />
        </span>
      )}
      {!selection && (
        <AlignmentMenu
          value={alignment}
          onChange={onChange}
          onReturnToEditor={onReturnToEditor}
        />
      )}
      <TextListMenu value={listKind} onChange={onListChange} onReturnToEditor={onReturnToEditor} />
      <LineSpacingMenu value={lineHeight} mixed={mixedLineHeight} onChange={onLineHeightChange} onReturnToEditor={onReturnToEditor} />
      <button
        type="button"
        className="board-text-format-action"
        aria-label="Сбросить форматирование"
        aria-disabled={!canReset}
        data-tooltip={selection ? "Вернуть стиль блока" : shape || note ? "Сбросить оформление текста" : undefined}
        data-shortcut={onReturnToEditor ? "Mod+Backslash" : undefined}
        onClick={onReset}
      >
        <Eraser size={16} aria-hidden="true" />
      </button>
    </TextFormatBar>
  );
}
