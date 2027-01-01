import { BOARD_CARD_HEADING_SIZES, hasBoardCardHeading, isBoardTableCard } from "../../shared/board-card-heading";
import type { BoardFrame } from "../../shared/board-frames";
import type { BoardImage } from "../../shared/board-images";
import {
  commonCornerRadius, expandCornerRadii, isRectangularShape, resolveShape, SHAPE_OPTIONS,
  type ShapeCornerRadii, type ShapeKind, type ShapeSpec,
} from "../../shared/shapes";
import { resolveRoleColor, themeRoleColors, type RoleColors } from "../../shared/color-roles";
import { applyTextRunStyle } from "../../shared/text-runs";
import {
  resolveTextStyle,
  type TextFont,
  type TextStyleSpec,
} from "../../shared/text-style";
import type { BoardNode, BoardNodeData } from "../../shared/types";
import { chartSurfaceColors } from "./chart-surface";
import { fitTextBlock } from "./text-block-layout";
import { formatShapeText, formatTextBlock } from "./text-format";
import { defaultTableHeight } from "./canvas-tools";
import { TABLE_RESIZE_MAXIMUM } from "./resize-snapping";

export type TextValues = Partial<ReturnType<typeof resolveTextStyle>>;
export type SelectionStyle =
  | { kind: "text"; patch: TextValues }
  | { kind: "background"; patch: Pick<TextStyleSpec, "background"> }
  | { kind: "fill"; color: string }
  | { kind: "border"; color: string }
  | { kind: "border"; width: number }
  | { kind: "radius"; pixels: number; corner?: keyof ShapeCornerRadii }
  | { kind: "image"; patch: Pick<BoardImage, "cornerRadius" | "borderWidth" | "borderColor"> }
  | {
      kind: "shape";
      patch: Partial<Pick<ShapeSpec,
        "type" | "stroke" | "strokeWidth" | "strokeStyle" | "strokeOpacity" | "fill" | "fillOpacity"
        | "cornerRadius" | "lineStart" | "lineEnd"
      >>;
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

function commonTextStyle(data: BoardNodeData, base: TextValues): TextValues {
  if (!data.textRuns?.length) return base;
  const styles = data.textRuns.map(({ lineHeight, ...run }) => ({
    ...base, ...run,
    lineHeight: lineHeight === "auto" ? undefined : lineHeight ?? base.lineHeight,
  }));
  const covered = data.textRuns.reduce((length, run) => length + run.end - run.start, 0);
  return commonValues<TextValues>(covered === data.text?.length ? styles : [base, ...styles]);
}

export function selectionText(
  { data, slideId }: BoardNode,
  ink: string,
  fonts: { shape: TextFont; text: TextFont },
  colors: RoleColors = themeRoleColors.miracle,
): TextValues | undefined {
  if (data.kind === "shape") {
    if (data.shape?.type === "line") return;
    return commonTextStyle(data, {
      ...resolveShape(data.shape, ink),
      fontFamily: data.shape?.fontFamily ?? fonts.shape,
    });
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
      ? { ...style, fontFamily: style?.fontFamily ?? fonts.text, textColor: style?.textColor ?? noteInk(data.color, colors, slideId ? ink : undefined) }
      : { textColor: ink, ...style, fontFamily: style?.fontFamily ?? fonts.text },
  );
  if (note) {
    // Sticky notes fit their own size until explicitly formatted.
    if (style?.fontSize === undefined) delete base.fontSize;
    delete base.textAlign;
    delete base.verticalAlign;
  }
  return commonTextStyle(data, base);
}

export function noteInk(value: string | undefined, colors: RoleColors, fallback = "#211d1a") {
  const fill = value && resolveRoleColor(value, colors);
  return fill && /^#[\da-f]{6}$/i.test(fill) ? chartSurfaceColors(fill).text : fallback;
}

export function selectionTexts(
  nodes: BoardNode[], ink: (node: BoardNode) => string, fonts: { shape: TextFont; text: TextFont }, roles: RoleColors,
) {
  return nodes.flatMap(node => {
    const { data } = node;
    const canvas = !node.slideId && (data.kind === "text" || data.kind === "markdown")
      ? roles.text : ink(node);
    const value = selectionText(node, canvas, fonts, roles);
    if (!value) return [];
    const style = data.kind === "shape" ? data.shape : data.textStyle;
    const inherited = !style?.textColor && !data.textRuns?.some(run => run.textColor);
    const background = data.textStyle?.background;
    const automatic = data.kind === "markdown" && background && background !== "transparent"
      ? chartSurfaceColors(resolveRoleColor(background, roles)).text
      : data.kind === "shape" && data.shape?.fill !== "transparent"
        ? undefined
        : data.kind === "note" ? noteInk(data.color, roles, node.slideId ? canvas : undefined) : canvas;
    const autoSize = style?.fontSize === undefined && !data.textRuns?.some(run => run.fontSize);
    // Missing spacing can also mean that runs disagree within this block.
    const autoSpacing = "lineHeight" in value ? value.lineHeight === undefined
      : !style?.lineHeight && !data.textRuns?.some(run => typeof run.lineHeight === "number");
    return [{ kind: data.kind, value, inherited, automatic, autoSize, autoSpacing }];
  });
}

export function selectionHeadings(nodes: BoardNode[], roles: RoleColors) {
  return nodes.filter(node => !node.slideId && hasBoardCardHeading(node.data)).map(({ data }) => {
    const surface = data.view === "chart" && data.chart?.surface;
    const colors = surface && surface.mode === "solid"
      ? chartSurfaceColors(resolveRoleColor(surface.color ?? "#ffffff", roles)) : roles;
    return {
      defaultTitle: colors.text,
      defaultSubtitle: colors.muted,
      autoTitle: !data.titleColor,
      autoSubtitle: !data.subtitleColor,
      titleColor: data.titleColor ?? colors.text,
      subtitleColor: data.subtitleColor ?? colors.muted,
      titleFontSize: data.titleFontSize ?? BOARD_CARD_HEADING_SIZES.title,
      subtitleFontSize: data.subtitleFontSize ?? BOARD_CARD_HEADING_SIZES.subtitle,
    };
  });
}

export function shapeWithFill(shape: ShapeSpec, fill: string, ink?: string): ShapeSpec {
  // A transparent fill has a different default stroke on old boards.
  const next = { ...shape, fill };
  const stroke = resolveShape(shape, ink).stroke;
  return resolveShape(next, ink).stroke === stroke ? next : { ...next, stroke };
}

export const defaultShapeTitle = (type: ShapeKind) => SHAPE_OPTIONS.find(option => option.type === type)!.label;

// Rectangles store percentages, but the menu edits a shared pixel distance.
export function shapeWithCorner(
  shape: ShapeSpec, shortSide: number, pixels: number, corner?: keyof ShapeCornerRadii,
): ShapeSpec {
  const max = Number((shortSide / 2).toFixed(2));
  const percent = pixels >= max ? 50 : Math.max(0, pixels * 100 / shortSide);
  const radii = corner
    ? { ...expandCornerRadii(resolveShape(shape).cornerRadius), [corner]: percent }
    : percent;
  return { ...shape, cornerRadius: commonCornerRadius(radii) ?? radii };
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

export function applySelectionStyle(
  node: BoardNode, edit: SelectionStyle, ink: string, slideSize?: { width: number; height: number },
): BoardNode {
  const { data, slideId } = node;
  const markdown = data.kind === "markdown" && !slideId;
  switch (edit.kind) {
    case "radius": {
      if (data.kind === "shape" && isRectangularShape(data.shape?.type ?? "rectangle")) {
        const side = Math.min(node.width ?? 480, node.height ?? 300);
        const shape = shapeWithCorner(data.shape ?? { type: "rectangle" }, side, edit.pixels, edit.corner);
        return { ...node, data: { ...data, shape } };
      }
      if (edit.corner) return node;
      if (data.kind === "image") return applySelectionStyle(node, {
        kind: "image", patch: { cornerRadius: edit.pixels },
      }, ink);
      return applySelectionStyle(node, {
        kind: "frame", patch: { cornerRadius: edit.pixels },
      }, ink);
    }
    case "border": {
      if (data.kind === "image") return applySelectionStyle(node, {
        kind: "image", patch: "width" in edit ? { borderWidth: edit.width } : { borderColor: edit.color },
      }, ink);
      return applySelectionStyle(node, {
        kind: "shape", patch: "width" in edit ? { strokeWidth: edit.width } : { stroke: edit.color },
      }, ink);
    }
    case "image": {
      if (data.kind !== "image" || !data.image) return node;
      const image = { ...data.image, ...edit.patch };
      if (edit.patch.borderColor && edit.patch.borderWidth === undefined && !image.borderWidth)
        image.borderWidth = 1;
      return { ...node, data: { ...data, image } };
    }
    case "fill": {
      const color = edit.color;
      if (data.kind === "note")
        return { ...node, data: { ...data, color: color === "transparent" ? undefined : color } };
      if (data.kind === "frame")
        return applySelectionStyle(node, { kind: "frame", patch: { background: color } }, ink);
      if (data.kind === "shape")
        return applySelectionStyle(node, { kind: "shape", patch: { fill: color } }, ink);
      return applySelectionStyle(node, { kind: "background", patch: { background: color } }, ink);
    }
    case "frame":
      if (data.kind !== "frame") return node;
      return { ...node, data: { ...data, frame: { ...data.frame, ...edit.patch } } };
    case "heading":
      if (slideId || !hasBoardCardHeading(data)) return node;
      return withCardHeading(node, { ...data, ...edit.patch });
    case "shape": {
      if (data.kind !== "shape") return node;
      const shape = data.shape ?? { type: "rectangle" };
      if (edit.patch.cornerRadius !== undefined && !isRectangularShape(shape.type)) return node;
      const { type, fill, fillOpacity, lineStart, lineEnd } = edit.patch;
      if (shape.type === "line" && (fill !== undefined || fillOpacity !== undefined || type !== undefined)) return node;
      if (type === "line" || (shape.type !== "line" && (lineStart || lineEnd))) return node;
      const next = { ...(fill === undefined ? shape : shapeWithFill(shape, fill, ink)), ...edit.patch };
      let title = data.title;
      if (type && type !== shape.type) {
        if (isRectangularShape(shape.type) && isRectangularShape(type)) delete next.cornerRadius;
        if (title === defaultShapeTitle(shape.type)) title = defaultShapeTitle(type);
      }
      return { ...node, data: { ...data, shape: next, title } };
    }
    case "background":
      if (data.kind !== "text" && !markdown) return node;
      return { ...node, data: { ...data, textStyle: { ...data.textStyle, ...edit.patch } } };
    case "text": {
      const patch = edit.patch;
      const shape = data.kind === "shape" && data.shape?.type !== "line";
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
        if ("lineHeight" in patch || ("fontSize" in patch && patch.fontSize === undefined) ||
            ("textColor" in patch && patch.textColor === undefined))
          return { ...node, data: { ...data, ...formatTextBlock(data, patch) } };
        const textRuns = applyTextRunStyle(data.text, data.textRuns, 0, data.text.length, patch);
        return { ...node, data: { ...data, textRuns } };
      }
      if (data.kind !== "text" && !shape) return node;
      const next = { ...data, ...(shape ? formatShapeText(data, patch) : formatTextBlock(data, patch)) };
      const updated = { ...node, data: next };
      return patch.fontFamily || patch.fontSize || "lineHeight" in patch || patch.bold !== undefined || patch.italic !== undefined
        ? fitTextBlock(updated, { slideSize })
        : updated;
    }
  }
}
