import { textStyleSchema } from "./text-style.js";
import { roleColorSchema } from "./color-roles.js";
import { z } from "zod";

export const SHAPE_OPTIONS = [
  { type: "rectangle", label: "Прямоугольник" },
  { type: "rounded-rectangle", label: "Скруглённый прямоугольник" },
  { type: "ellipse", label: "Эллипс" },
  { type: "triangle", label: "Треугольник" },
  { type: "diamond", label: "Ромб" },
  { type: "hexagon", label: "Шестиугольник" },
  { type: "arrow", label: "Стрелка" },
  { type: "line", label: "Линия" },
] as const;

export type ShapeKind = (typeof SHAPE_OPTIONS)[number]["type"];

export function isRectangularShape(
  type: ShapeKind,
): type is "rectangle" | "rounded-rectangle" {
  return type === "rectangle" || type === "rounded-rectangle";
}

export function rectangleCornerRadius(
  width: number,
  height: number,
  percent: number,
): number {
  return Math.min(width, height) * (Math.max(0, Math.min(50, percent)) / 100);
}

const paint = z.union([roleColorSchema, z.literal("transparent")]);
export const shapeSpecSchema = z
  .object({
    type: z.enum(SHAPE_OPTIONS.map(({ type }) => type)),
    rotation: z.number().finite().min(0).max(360).optional(),
    fill: paint.optional(),
    stroke: paint.optional(),
    strokeWidth: z.number().finite().min(0).max(12).optional(),
    strokeStyle: z.enum(["solid", "dashed", "dotted"]).optional(),
    lineDirection: z
      .enum(["horizontal", "vertical", "diagonal-down", "diagonal-up"])
      .optional(),
    lineStart: z.enum(["none", "arrow"]).optional(),
    lineEnd: z.enum(["none", "arrow"]).optional(),
    opacity: z.number().finite().min(0).max(1).optional(),
    cornerRadius: z.number().finite().min(0).max(50).optional(),
    textColor: roleColorSchema.optional(),
    fontSize: z.number().finite().min(8).max(144).optional(),
    fontFamily: textStyleSchema.shape.fontFamily,
    bold: z.boolean().optional(),
    italic: z.boolean().optional(),
    underline: z.boolean().optional(),
    textAlign: z.enum(["left", "center", "right"]).optional(),
    verticalAlign: z.enum(["top", "middle", "bottom"]).optional(),
  })
  .strict();

export type ShapeSpec = z.infer<typeof shapeSpecSchema>;

export function resolveShape(spec?: ShapeSpec, canvasInk?: string): Required<ShapeSpec> {
  const type = spec?.type ?? "rectangle";
  const ink = type === "line" || spec?.fill === "transparent" ? canvasInk : undefined;
  return {
    type,
    rotation: spec?.rotation ?? 0,
    fill: spec?.fill ?? (type === "line" ? "transparent" : "#dbeafe"),
    stroke: spec?.stroke ?? ink ?? "#3b82f6",
    strokeWidth: spec?.strokeWidth ?? 2,
    strokeStyle: spec?.strokeStyle ?? "solid",
    lineDirection: spec?.lineDirection ?? "horizontal",
    lineStart: spec?.lineStart ?? "none",
    lineEnd: spec?.lineEnd ?? "none",
    opacity: spec?.opacity ?? 1,
    cornerRadius: spec?.cornerRadius ?? (type === "rounded-rectangle" ? 16 : 0),
    textColor: spec?.textColor ?? ink ?? "#172033",
    fontSize: spec?.fontSize ?? 24,
    fontFamily: spec?.fontFamily ?? "sans",
    bold: spec?.bold ?? false,
    italic: spec?.italic ?? false,
    underline: spec?.underline ?? false,
    textAlign: spec?.textAlign ?? "center",
    verticalAlign: spec?.verticalAlign ?? "middle",
  };
}
