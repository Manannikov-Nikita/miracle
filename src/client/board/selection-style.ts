import { hasBoardCardHeading, isBoardTableCard } from "../../shared/board-card-heading";
import type { BoardFrame } from "../../shared/board-frames";
import { resolveShape, type ShapeSpec } from "../../shared/shapes";
import { resolveRoleColor, themeRoleColors, type RoleColors } from "../../shared/color-roles";
import { applyTextRunStyle, type TextRunPatch } from "../../shared/text-runs";
import {
  resolveTextStyle,
  textRunStyleKeys,
  type TextFont,
  type TextStyleSpec,
} from "../../shared/text-style";
import type { BoardNode, BoardNodeData } from "../../shared/types";
import { chartSurfaceColors } from "./chart-surface";
import { fitTextBlock } from "./text-block-layout";
import { defaultTableHeight } from "./canvas-tools";
import { TABLE_RESIZE_MAXIMUM } from "./resize-snapping";

export type TextValues = Partial<ReturnType<typeof resolveTextStyle>>;
export type SelectionStyle =
  | { kind: "text"; patch: TextValues }
  | { kind: "background"; patch: Pick<TextStyleSpec, "background"> }
  | {
      kind: "shape";
      patch: Pick<ShapeSpec, "stroke" | "strokeWidth" | "strokeStyle" | "fill" | "opacity" | "cornerRadius">;
    }
  | { kind: "frame"; patch: Partial<Pick<BoardFrame, "background" | "cornerRadius">> }
  | {
      kind: "heading";
      patch: Pick<BoardNodeData, "titleColor" | "subtitleColor" | "titleFontSize" | "subtitleFontSize">;
    };

export function commonValues<T extends object>(items: readonly T[]): Partial<T> {
  const values: Partial<T> = { ...items[0] };
  for (const key of Object.keys(values) as (keyof T)[]) {
    if (items.some((item) => item[key] !== values[key])) delete values[key];
  }
  return values;
}

export function hasSelectionStyle({ data, slideId }: BoardNode) {
  return (
    data.kind === "text" ||
    data.kind === "shape" ||
    data.kind === "frame" ||
    (data.kind === "note" && !!data.text) ||
    (!slideId && (data.kind === "markdown" || hasBoardCardHeading(data)))
  );
}

export function selectionText(
  { data, slideId }: BoardNode,
  ink: string,
  fonts: { shape: TextFont; text: TextFont },
  colors: RoleColors = themeRoleColors.miracle,
): TextValues | undefined {
  if (data.kind === "shape") {
    if (data.shape?.type === "line") return;
    return { ...resolveShape(data.shape, ink), fontFamily: data.shape?.fontFamily ?? fonts.shape };
  }
  const style = data.textStyle;
  if (!slideId && data.kind === "markdown") {
    const background = style?.background;
    return {
      fontFamily: style?.fontFamily ?? "sans",
      fontSize: style?.fontSize ?? 15,
      textColor:
        style?.textColor ??
        (background && background !== "transparent"
          ? chartSurfaceColors(resolveRoleColor(background, colors)).text : ink),
      textAlign: style?.textAlign ?? "left",
    };
  }
  if (data.kind !== "text" && !(data.kind === "note" && data.text)) return;
  const note = data.kind === "note";
  const base: TextValues = resolveTextStyle(
    note
      ? { fontFamily: fonts.text, textColor: style?.textColor ?? noteInk(data.color, colors, slideId ? ink : undefined) }
      : { textColor: ink, ...style, fontFamily: style?.fontFamily ?? fonts.text },
  );
  if (note) {
    // Sticky notes fit their own size until explicitly formatted.
    delete base.fontSize;
    delete base.textAlign;
    delete base.verticalAlign;
  }
  if (!data.textRuns?.length) return base;
  const styles = data.textRuns.map((run) => ({ ...base, ...run }));
  const covered = data.textRuns.reduce((length, run) => length + run.end - run.start, 0);
  return commonValues<TextValues>(covered === data.text?.length ? styles : [base, ...styles]);
}

export function noteInk(value: string | undefined, colors: RoleColors, fallback = "#382f16") {
  const fill = value && resolveRoleColor(value, colors);
  return fill && /^#[\da-f]{6}$/i.test(fill) ? chartSurfaceColors(fill).text : fallback;
}

export function shapeWithFill(shape: ShapeSpec, fill: string, ink?: string): ShapeSpec {
  // A transparent fill has a different default stroke on old boards.
  const next = { ...shape, fill };
  const stroke = resolveShape(shape, ink).stroke;
  return resolveShape(next, ink).stroke === stroke ? next : { ...next, stroke };
}

export function withCardHeading(node: BoardNode, data: BoardNodeData): BoardNode {
  // Let a new table grow with its caption, preserving custom viewport sizes.
  const autoHeight =
    isBoardTableCard(node.data) &&
    node.data.kind === "table" &&
    !node.data.tableFillHeight &&
    node.height === defaultTableHeight(node.data);
  return {
    ...node,
    data,
    ...(autoHeight && { height: Math.min(TABLE_RESIZE_MAXIMUM, defaultTableHeight(data)) }),
  };
}

export function applySelectionStyle(node: BoardNode, edit: SelectionStyle, ink: string): BoardNode {
  const { data, slideId } = node;
  const markdown = data.kind === "markdown" && !slideId;
  switch (edit.kind) {
    case "frame":
      if (data.kind !== "frame") return node;
      return { ...node, data: { ...data, frame: { ...data.frame, ...edit.patch } } };
    case "heading":
      if (slideId || !hasBoardCardHeading(data)) return node;
      return withCardHeading(node, { ...data, ...edit.patch });
    case "shape": {
      if (data.kind !== "shape") return node;
      const shape = data.shape ?? { type: "rectangle" };
      if (
        edit.patch.cornerRadius !== undefined &&
        shape.type !== "rectangle" &&
        shape.type !== "rounded-rectangle"
      )
        return node;
      if (edit.patch.fill !== undefined && shape.type === "line") return node;
      const next =
        edit.patch.fill === undefined
          ? { ...shape, ...edit.patch }
          : shapeWithFill(shape, edit.patch.fill, ink);
      return { ...node, data: { ...data, shape: next } };
    }
    case "background":
      if (data.kind !== "text" && !markdown) return node;
      return { ...node, data: { ...data, textStyle: { ...data.textStyle, ...edit.patch } } };
    case "text": {
      const patch = edit.patch;
      if (data.kind === "shape" && data.shape?.type !== "line") {
        return { ...node, data: { ...data, shape: { type: "rectangle", ...data.shape, ...patch } } };
      }
      if (markdown) {
        if (
          patch.bold !== undefined ||
          patch.italic !== undefined ||
          patch.underline !== undefined ||
          patch.verticalAlign !== undefined
        )
          return node;
        return { ...node, data: { ...data, textStyle: { ...data.textStyle, ...patch } } };
      }
      if (data.kind === "note" && data.text && !patch.textAlign && !patch.verticalAlign) {
        const textRuns = applyTextRunStyle(data.text, data.textRuns, 0, data.text.length, patch);
        return { ...node, data: { ...data, textRuns } };
      }
      if (data.kind !== "text") return node;
      const next = { ...data, textStyle: { ...data.textStyle, ...patch } };
      if ("textColor" in patch && patch.textColor === undefined) delete next.textStyle.textColor;
      if (data.textRuns?.length && data.text) {
        // Only clear overrides of the changed field. Preserve all other inline styles.
        const clear: TextRunPatch = {};
        for (const key of textRunStyleKeys) if (key !== "strikethrough" && key in patch) clear[key] = null;
        if (Object.keys(clear).length) {
          const runs = applyTextRunStyle(data.text, data.textRuns, 0, data.text.length, clear);
          next.textRuns = runs.length ? runs : undefined;
        }
      }
      const updated = { ...node, data: next };
      return patch.fontFamily || patch.fontSize || patch.bold !== undefined || patch.italic !== undefined
        ? fitTextBlock(updated)
        : updated;
    }
  }
}
