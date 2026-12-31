import { z } from "zod";
import { surfacePaddingSchema } from "./board-padding.js";
import { roleColorSchema } from "./color-roles.js";

export const textFontKeys = [
  "sans",
  "serif",
  "mono",
  "humanist",
  "display",
  "caveat",
  "marck",
  "pressStart",
  "rubikPixels",
  "onest",
  "arial",
  "arialBlack",
  "helveticaNeue",
] as const;

// A single family name, never a CSS font list or declaration. The Unicode
// flag makes the length limit count code points, including non-BMP letters.
const localFontPattern =
  /^local:(?=.{1,128}$)(?!\s|.*\s$|.*\p{Default_Ignorable_Code_Point})(?=.*[\p{L}\p{N}])[\p{L}\p{M}\p{N}\p{Zs}._()+-]+$/u;

export function isLocalFont(value: unknown): value is `local:${string}` {
  return typeof value === "string" && localFontPattern.test(value);
}

export const localFontSchema = z.string().regex(localFontPattern) as z.ZodType<
  `local:${string}`,
  string
>;
export const textFontSchema = z.union([z.enum(textFontKeys), localFontSchema]);

const typographySchema = z
  .object({
    textColor: roleColorSchema.optional(),
    fontSize: z.number().finite().min(8).max(144).optional(),
    fontFamily: textFontSchema.optional(),
    bold: z.boolean().optional(),
    italic: z.boolean().optional(),
    underline: z.boolean().optional(),
    textAlign: z.enum(["left", "center", "right"]).optional(),
    verticalAlign: z.enum(["top", "middle", "bottom"]).optional(),
  })
  .strict();

export const lineHeights = [1, 1.15, 1.5, 2] as const;

export const textStyleSchema = typographySchema.extend({
  lineHeight: z.literal(lineHeights).optional(),
  background: z.union([roleColorSchema, z.literal("transparent")]).optional(),
  padding: surfacePaddingSchema.optional(),
  sizing: z.enum(["auto", "height", "fixed"]).optional(),
});

export type TextStyleSpec = z.infer<typeof textStyleSchema>;
export type TextFont = NonNullable<TextStyleSpec["fontFamily"]>;

export const BOARD_TEXT_LIMIT = 200000;

const inlineTextStyle = typographySchema
  .omit({ textAlign: true, verticalAlign: true })
  .extend({
    strikethrough: z.boolean().optional(),
    // Explicit Auto can override a numeric default on the enclosing block.
    lineHeight: z.literal([...lineHeights, "auto"] as const).optional(),
  });

export const textRunStyleKeys = inlineTextStyle.keyof().options;

export const textStyleRunSchema = inlineTextStyle
  .extend({
    start: z.number().int().nonnegative().describe("Inclusive UTF-16 offset."),
    end: z.number().int().positive().describe("Exclusive UTF-16 offset."),
  })
  .refine(
    (run) => textRunStyleKeys.some((key) => run[key] !== undefined),
    "Укажите хотя бы одно свойство оформления фрагмента",
  )
  // JSON Schema cannot infer the refinement. Require start, end and one override.
  .meta({ minProperties: 3 });

export type TextStyleRun = z.infer<typeof textStyleRunSchema>;

export function resolveTextStyle(
  style?: TextStyleSpec,
): Required<z.infer<typeof typographySchema>> & Pick<TextStyleSpec, "lineHeight"> {
  return {
    textColor: style?.textColor ?? "#172033",
    fontSize: style?.fontSize ?? 32,
    ...(style?.lineHeight && { lineHeight: style.lineHeight }),
    fontFamily: style?.fontFamily ?? "sans",
    bold: style?.bold ?? false,
    italic: style?.italic ?? false,
    underline: style?.underline ?? false,
    textAlign: style?.textAlign ?? "left",
    verticalAlign: style?.verticalAlign ?? "top",
  };
}
