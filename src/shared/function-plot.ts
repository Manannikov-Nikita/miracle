import { z } from "zod";
import { compilePlotFunction, PLOT_EXPRESSION_LIMIT } from "./function-plot-math.js";

export const FUNCTION_PLOT_LIMIT = 12;
export const functionPlotColors = [
  "#518df2", "#24b48b", "#ed9345", "#b781ec", "#e56283", "#28afca",
  "#d5ab36", "#7eb74c", "#e36c49", "#8273ed", "#cc66c5", "#488fa7",
];
const bound = z.number().min(-1e9).max(1e9);
const curve = z.strictObject({
  id: z.string().min(1).max(200),
  expression: z.string().min(1).max(PLOT_EXPRESSION_LIMIT),
  variable: z.enum(["x", "y"]),
  color: z.string().regex(/^#[0-9a-f]{6}$/i),
  visible: z.boolean(),
}).superRefine(({ expression, variable }, ctx) => {
  try {
    compilePlotFunction(expression, variable);
  } catch (error) {
    ctx.addIssue({
      code: "custom", path: ["expression"],
      message: error instanceof Error ? error.message : "Проверьте формулу.",
    });
  }
});

export const functionPlotSchema = z.strictObject({
  xMin: bound, xMax: bound, yMin: bound, yMax: bound,
  showX: z.boolean(), showY: z.boolean(), showGrid: z.boolean(),
  functions: z.array(curve).max(FUNCTION_PLOT_LIMIT),
}).superRefine((spec, ctx) => {
  for (const axis of ["x", "y"] as const) {
    if (spec[`${axis}Max`] - spec[`${axis}Min`] < 1e-8)
      ctx.addIssue({ code: "custom", path: [axis + "Max"], message: "Увеличьте диапазон оси." });
  }
  if (new Set(spec.functions.map(f => f.id)).size !== spec.functions.length)
    ctx.addIssue({ code: "custom", path: ["functions"], message: "Повторяется идентификатор функции." });
});
export type FunctionPlotSpec = z.infer<typeof functionPlotSchema>;

export function createFunctionPlot(): FunctionPlotSpec {
  return {
    xMin: -10, xMax: 10, yMin: -5, yMax: 5,
    showX: true, showY: true, showGrid: true,
    functions: [
      { id: "f1", variable: "x", expression: "2sin(x)", color: functionPlotColors[0], visible: true },
    ],
  };
}
