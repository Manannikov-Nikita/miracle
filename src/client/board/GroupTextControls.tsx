import { TextT } from "@phosphor-icons/react";
import type { RefObject } from "react";
import type { BoardNode } from "../../shared/types";
import ColorPicker from "../colors/ColorPicker";
import { useRoleColors } from "../colors/role-colors";
import { useFonts } from "../font-preferences";
import AlignmentMenu from "./AlignmentMenu";
import LineSpacingMenu from "./LineSpacingMenu";
import { commonValues, selectionTexts, type SelectionStyle, type TextValues } from "./selection-style";
import { TextMarkButtons } from "./TextSelectionToolbar";
import TextStyleMenu from "./TextStyleMenu";

export default function GroupTextControls({ nodes, ink, toolbar, change }: {
  nodes: BoardNode[];
  ink: (node: BoardNode) => string;
  toolbar: RefObject<HTMLDivElement | null>;
  change: (edit: SelectionStyle) => void;
}) {
  const fonts = useFonts();
  const roles = useRoleColors();
  const texts = selectionTexts(nodes, ink, fonts, roles);
  if (!texts.length || texts.length !== nodes.length) return null;

  const text = commonValues(texts.map(item => item.value));
  const { automatic } = commonValues(texts);
  const rich = nodes.every(node => node.data.kind !== "markdown");
  const align = nodes.every(node => node.data.kind !== "note");
  const notes = nodes.every(node => node.data.kind === "note");
  const patch = (values: TextValues) => change({ kind: "text", patch: values });

  return (
    <>
      <TextStyleMenu
        fontFamily={text.fontFamily}
        fontSize={text.fontSize}
        autoSize={notes ? texts.every(item => item.autoSize) : undefined}
        textColor={text.textColor}
        selection={false}
        onChange={patch}
      />
      {rich && <TextMarkButtons marks={text} onChange={patch} />}
      <span className="table-format-color">
        <ColorPicker
          beside={toolbar}
          label="Цвет текста"
          value={text.textColor ?? automatic ?? roles.text}
          mixed={text.textColor === undefined}
          className={text.textColor === undefined ? "shape-color-mixed" : undefined}
          defaultOption={automatic ? {
            label: "Авто",
            color: automatic,
            selected: texts.every(item => item.inherited),
            onSelect: () => patch({ textColor: undefined }),
          } : undefined}
          onChange={textColor => patch({ textColor })}
        />
        <TextT size={16} aria-hidden="true" />
      </span>
      {align && <AlignmentMenu value={text} horizontalOnly={!rich} onChange={patch} />}
      {rich && (
        <LineSpacingMenu
          value={text.lineHeight}
          mixed={text.lineHeight === undefined && !texts.every(item => item.autoSpacing)}
          onChange={lineHeight => patch({ lineHeight })}
        />
      )}
    </>
  );
}
