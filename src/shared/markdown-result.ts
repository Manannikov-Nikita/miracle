import { z } from "zod";
import { chartSpecSchema } from "./board-schema.js";
import { tableSpecSchema } from "./table-schema.js";

export const resultBlockSchema = z
  .object({
    resultSetId: z.uuid(),
    title: z.string().max(500).optional(),
    view: z.enum(["table", "chart"]),
    chart: chartSpecSchema.optional(),
    table: tableSpecSchema.optional(),
  })
  .strict();
export type MarkdownResult = z.infer<typeof resultBlockSchema>;
export const isMarkdownFile = (path: string) =>
  /\.(?:md|markdown)$/i.test(path);
export function formatMarkdownResult(block: MarkdownResult): string {
  return ["```miracle-result", JSON.stringify(block), "```"].join("\n");
}

export function parseMarkdownResult(
  source: string,
): MarkdownResult | undefined {
  const match = /^`{3}miracle-result[ \t]*\r?\n([\s\S]+?)\r?\n`{3}[ \t]*$/.exec(
    source,
  );
  if (!match) return;
  try {
    const parsed = resultBlockSchema.safeParse(JSON.parse(match[1]));
    if (parsed.success) return parsed.data;
  } catch {
    /* An incomplete block remains editable Markdown. */
  }
}

export function insertMarkdownResult(
  source: string,
  block: MarkdownResult,
  offset = source.length,
): string {
  return insertMarkdownFence(source, formatMarkdownResult(block), offset);
}

export function insertMarkdownFence(
  source: string,
  fence: string,
  offset = source.length,
) {
  const at = Math.max(0, Math.min(source.length, offset));
  const before = source.slice(0, at),
    after = source.slice(at);
  return (
    before +
    (before && !before.endsWith("\n\n")
      ? before.endsWith("\n")
        ? "\n"
        : "\n\n"
      : "") +
    fence +
    (after.startsWith("\n\n") ? "" : after.startsWith("\n") ? "\n" : "\n\n") +
    after
  );
}
