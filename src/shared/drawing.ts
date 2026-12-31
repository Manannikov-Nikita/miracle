import { z } from "zod";
import { roleColorSchema } from "./color-roles.js";

export const DRAWING_POINT_LIMIT = 4096;
export const drawingBrushes = ["pen", "crayon", "marker", "brush"] as const;
export type DrawingBrush = typeof drawingBrushes[number];
export type DrawingPoint = [x: number, y: number, pressure: number];

const coordinate = z.number().finite().min(0).max(10000);
// Coordinates are in the original, unscaled local frame. Resizing the artifact
// changes only its board bounds, never the samples or pen pressure.
export const drawingSchema = z.strictObject({
  brush: z.enum(drawingBrushes),
  color: roleColorSchema,
  size: z.number().int().min(1).max(3),
  width: coordinate.positive(),
  height: coordinate.positive(),
  points: z.array(z.tuple([coordinate, coordinate, z.number().min(0).max(1)]))
    .min(1).max(DRAWING_POINT_LIMIT),
}).refine(stroke => stroke.points.every(([x, y]) => x <= stroke.width && y <= stroke.height), {
  path: ["points"], message: "Точки штриха выходят за границы рисунка.",
});
export type Drawing = z.infer<typeof drawingSchema>;
export type DrawingStyle = Pick<Drawing, "brush" | "size" | "color">;
