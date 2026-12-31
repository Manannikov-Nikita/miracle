import { textStyleSchema } from "./text-style.js";
import { roleColorSchema } from "./color-roles.js";
import { z } from "zod";

export const TEXT_SHAPE_OPTIONS = [
  { type: "rounded-rectangle", label: "Скруглённый прямоугольник" },
  { type: "ellipse", label: "Эллипс" },
  { type: "pill", label: "Капсула" },
  { type: "diamond", label: "Ромб" },
  { type: "hexagon", label: "Шестиугольник" },
  { type: "parallelogram", label: "Параллелограмм" },
  { type: "cylinder", label: "Цилиндр" },
  { type: "horizontal-cylinder", label: "Горизонтальный цилиндр" },
  { type: "document", label: "Документ" },
  { type: "cloud", label: "Облако" },
  { type: "person", label: "Человек" },
  { type: "rectangle", label: "Прямоугольник" },
  { type: "triangle", label: "Треугольник" },
  { type: "arrow", label: "Стрелка" },
] as const;

export const SHAPE_OPTIONS = [
  ...TEXT_SHAPE_OPTIONS,
  { type: "line", label: "Линия" },
] as const;

export type ShapeKind = (typeof SHAPE_OPTIONS)[number]["type"];

export function isRectangularShape(
  type: ShapeKind,
): type is "rectangle" | "rounded-rectangle" {
  return type === "rectangle" || type === "rounded-rectangle";
}

// Both forms store percentages of the shorter side, so resizing keeps the proportions.
const cornerPercent = z.number().finite().min(0).max(50);
const cornerRadiiSchema = z.strictObject({
  topLeft: cornerPercent,
  topRight: cornerPercent,
  bottomLeft: cornerPercent,
  bottomRight: cornerPercent,
});
export type ShapeCornerRadii = z.infer<typeof cornerRadiiSchema>;

export function expandCornerRadii(value: number | ShapeCornerRadii): ShapeCornerRadii {
  return typeof value === "number"
    ? { topLeft: value, topRight: value, bottomLeft: value, bottomRight: value }
    : value;
}

export function commonCornerRadius(value: number | ShapeCornerRadii | undefined) {
  if (typeof value !== "object") return value;
  const { topLeft, topRight, bottomLeft, bottomRight } = value;
  return topLeft === topRight && topLeft === bottomLeft && topLeft === bottomRight ? topLeft : undefined;
}

export function rectangleCornerRadius(
  width: number,
  height: number,
  percent: number,
): number {
  return Math.min(width, height) * (Math.max(0, Math.min(50, percent)) / 100);
}

export function rectangleCornerRadii(
  width: number,
  height: number,
  value: number | ShapeCornerRadii,
): ShapeCornerRadii {
  if (typeof value === "number")
    return expandCornerRadii(rectangleCornerRadius(width, height, value));
  return {
    topLeft: rectangleCornerRadius(width, height, value.topLeft),
    topRight: rectangleCornerRadius(width, height, value.topRight),
    bottomLeft: rectangleCornerRadius(width, height, value.bottomLeft),
    bottomRight: rectangleCornerRadius(width, height, value.bottomRight),
  };
}

const paint = z.union([roleColorSchema, z.literal("transparent")]);
const paintOpacity = z.number().finite().min(0).max(1).optional();
export const shapeSpecSchema = z
  .object({
    type: z.enum(SHAPE_OPTIONS.map(({ type }) => type)),
    rotation: z.number().finite().min(0).max(360).optional(),
    fill: paint.optional(),
    fillOpacity: paintOpacity,
    stroke: paint.optional(),
    strokeOpacity: paintOpacity,
    strokeWidth: z.number().finite().min(0).max(12).optional(),
    strokeStyle: z.enum(["solid", "dashed", "dotted"]).optional(),
    lineDirection: z
      .enum(["horizontal", "vertical", "diagonal-down", "diagonal-up"])
      .optional(),
    lineStart: z.enum(["none", "arrow"]).optional(),
    lineEnd: z.enum(["none", "arrow"]).optional(),
    // Older documents store one fallback for both paints.
    opacity: paintOpacity,
    cornerRadius: z.union([cornerPercent, cornerRadiiSchema]).optional(),
    textColor: roleColorSchema.optional(),
    fontSize: z.number().finite().min(8).max(144).optional(),
    fontFamily: textStyleSchema.shape.fontFamily,
    lineHeight: textStyleSchema.shape.lineHeight,
    bold: z.boolean().optional(),
    italic: z.boolean().optional(),
    underline: z.boolean().optional(),
    textAlign: z.enum(["left", "center", "right"]).optional(),
    verticalAlign: z.enum(["top", "middle", "bottom"]).optional(),
  })
  .strict();

export type ShapeSpec = z.infer<typeof shapeSpecSchema>;

export type ResolvedShape = Required<Omit<ShapeSpec, "lineHeight" | "opacity">> & Pick<ShapeSpec, "lineHeight">;

export function resolveShape(spec?: ShapeSpec, canvasInk?: string): ResolvedShape {
  const type = spec?.type ?? "rectangle";
  const ink = type === "line" || spec?.fill === "transparent" ? canvasInk : undefined;
  return {
    type,
    rotation: spec?.rotation ?? 0,
    fill: spec?.fill ?? (type === "line" ? "transparent" : "#dbeafe"),
    fillOpacity: spec?.fillOpacity ?? spec?.opacity ?? 1,
    stroke: spec?.stroke ?? ink ?? "#3b82f6",
    strokeOpacity: spec?.strokeOpacity ?? spec?.opacity ?? 1,
    strokeWidth: spec?.strokeWidth ?? 2,
    strokeStyle: spec?.strokeStyle ?? "solid",
    lineDirection: spec?.lineDirection ?? "horizontal",
    lineStart: spec?.lineStart ?? "none",
    lineEnd: spec?.lineEnd ?? "none",
    cornerRadius: type === "pill" ? 50 : spec?.cornerRadius ?? (type === "rounded-rectangle" ? 16 : 0),
    textColor: spec?.textColor ?? ink ?? "#172033",
    fontSize: spec?.fontSize ?? 24,
    ...(spec?.lineHeight && { lineHeight: spec.lineHeight }),
    fontFamily: spec?.fontFamily ?? "sans",
    bold: spec?.bold ?? false,
    italic: spec?.italic ?? false,
    underline: spec?.underline ?? false,
    textAlign: spec?.textAlign ?? "center",
    verticalAlign: spec?.verticalAlign ?? "middle",
  };
}
