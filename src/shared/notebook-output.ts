import { z } from "zod";
import { boardImageSchema } from "./board-images.js";

const plotlyObject = z.record(z.string(), z.unknown());
// Accept the declarative figure only. Kernel-supplied scripts, options and HTML
// never become part of the Plotly bootstrap.
export const plotlyFigureSchema = z.object({
  data: z.array(plotlyObject),
  layout: plotlyObject.optional(),
  frames: z.array(plotlyObject).optional(),
});
export type PlotlyFigure = z.infer<typeof plotlyFigureSchema>;
const tableCell = z.strictObject({
  text: z.string(),
  heading: z.literal(true).optional(),
  missing: z.literal(true).optional(),
  colSpan: z.int().min(2).max(1000).optional(),
  rowSpan: z.int().min(2).max(65534).optional(),
});
export const notebookOutputSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("markdown"), text: z.string() }),
  z.strictObject({
    type: z.literal("text"),
    text: z.string(),
    error: z.literal(true).optional(),
  }),
  z.strictObject({
    type: z.literal("table"),
    rows: z.array(z.array(tableCell)),
    headerRowCount: z.int().nonnegative().optional(),
    columnTypes: z.array(z.enum(["text", "number", "boolean"])).optional(),
    caption: z.string().optional(),
  }),
  z.strictObject({ type: z.literal("image"), image: boardImageSchema }),
  z.strictObject({ type: z.literal("plotly"), figure: plotlyFigureSchema }),
]);
export type StoredNotebookOutput = z.infer<typeof notebookOutputSchema>;
