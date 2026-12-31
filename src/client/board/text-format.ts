import { applyTextRunStyle, type TextRunPatch } from "../../shared/text-runs";
import { textRunStyleKeys, type TextStyleSpec } from "../../shared/text-style";
import type { BoardNodeData } from "../../shared/types";
import type { ShapeSpec } from "../../shared/shapes";

const shapeTextKeys = [
  "fontFamily", "fontSize", "lineHeight", "bold", "italic", "underline", "textColor", "textAlign", "verticalAlign",
] as const;

// Unset notes use the board's yellow paper or the slide surface.
export function stickyNoteFill(color: string | undefined, presentation: boolean, update: (color?: string) => void) {
  const paper = "#ffefa0";
  return {
    value: color ?? (presentation ? "transparent" : paper),
    allowTransparent: presentation,
    defaultOption: presentation ? undefined : {
      label: "Авто",
      selected: !color,
      color: paper,
      onSelect: () => update(),
    },
    onChange: (value: string) => update(value === "transparent" ? undefined : value),
  };
}

export function resetBlockText(data: BoardNodeData, body: Pick<TextStyleSpec, "fontSize" | "fontFamily" | "textColor">) {
  if (data.kind === "note") return { textStyle: undefined, textRuns: undefined };
  if (data.kind === "shape") {
    const shape: ShapeSpec = { type: "rectangle", ...data.shape };
    for (const key of shapeTextKeys) delete shape[key];
    return { shape: { ...shape, ...body }, textRuns: undefined };
  }
  const { sizing, padding } = data.textStyle ?? {};
  return {
    textStyle: { sizing, padding, verticalAlign: "top" as const, ...body },
    textRuns: undefined,
  };
}

export function formatShapeText(data: BoardNodeData, patch: TextStyleSpec) {
  const shape: ShapeSpec = { type: "rectangle", ...data.shape };
  for (const key of shapeTextKeys) {
    if (!(key in patch)) continue;
    if (patch[key] === undefined) delete shape[key];
    else Object.assign(shape, { [key]: patch[key] });
  }
  return { shape, textRuns: formatTextBlock(data, patch).textRuns };
}

export function formatTextBlock(
  data: Pick<BoardNodeData, "text" | "textRuns" | "textStyle">,
  patch: TextStyleSpec,
): Pick<BoardNodeData, "textRuns" | "textStyle"> {
  const textStyle = { ...data.textStyle, ...patch };
  if ("textColor" in patch && patch.textColor === undefined) delete textStyle.textColor;
  if ("fontSize" in patch && patch.fontSize === undefined) delete textStyle.fontSize;
  if ("lineHeight" in patch && patch.lineHeight === undefined) delete textStyle.lineHeight;
  let { textRuns } = data;
  if (textRuns?.length && data.text) {
    // Let the changed fields inherit the block style, preserving other inline styles.
    const clear: TextRunPatch = {};
    for (const key of textRunStyleKeys)
      if (key !== "strikethrough" && key in patch) clear[key] = null;
    if (Object.keys(clear).length) {
      const runs = applyTextRunStyle(data.text, textRuns, 0, data.text.length, clear);
      textRuns = runs.length ? runs : undefined;
    }
  }
  return { textStyle: Object.keys(textStyle).length ? textStyle : undefined, textRuns };
}
