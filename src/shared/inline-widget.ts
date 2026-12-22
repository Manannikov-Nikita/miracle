import { z } from "zod";

// Portable, declarative cards. Labels are text, never HTML or executable code.
const items = z
  .array(
    z.strictObject({
      label: z.string().trim().min(1).max(160),
      value: z.number().finite(),
      note: z.string().max(240).optional(),
    }),
  )
  .min(1)
  .max(40);
export const inlineWidgetSchema = z.strictObject({
  view: z.enum(["metrics", "bars"]),
  title: z.string().trim().min(1).max(200),
  unit: z.string().max(32).optional(),
  series: z
    .array(
      z.strictObject({
        label: z.string().min(1).max(100),
        items,
      }),
    )
    .min(1)
    .max(8),
});
export type InlineWidget = z.infer<typeof inlineWidgetSchema>;
export function formatInlineWidget(widget: InlineWidget) {
  return ["```miracle-widget", JSON.stringify(widget), "```"].join("\n");
}
export function parseInlineWidget(source: string) {
  const match = /^`{3}miracle-widget[ \t]*\r?\n([\s\S]+?)\r?\n`{3}[ \t]*$/.exec(
    source,
  );
  if (!match) return;
  try {
    return inlineWidgetSchema.safeParse(JSON.parse(match[1])).data;
  } catch {
    // Invalid and unfinished blocks remain editable source.
    return;
  }
}
