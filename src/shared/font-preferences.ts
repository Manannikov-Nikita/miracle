import { z } from "zod";
import { roleColorSchema } from "./color-roles.js";
import {
  localFontSchema,
  textFontSchema,
  type TextFont,
} from "./text-style.js";

export const interfaceFontKeys = [
  "sans",
  "onest",
  "humanist",
  "display",
  "serif",
  "mono",
  "arial",
  "arialBlack",
  "helveticaNeue",
] as const satisfies readonly TextFont[];
export const codeFontKeys = ["mono", "fira", "robotoMono"] as const;

const interfaceFont: z.ZodType<TextFont> = z.union([
  z.enum(interfaceFontKeys),
  localFontSchema,
]);

const textStylePresetSchema = z.strictObject({
  name: z.string().trim().min(1).max(32).regex(/^[^\r\n\t]+$/),
  fontSize: z.number().min(8).max(144),
  fontFamily: textFontSchema.optional(),
  textColor: roleColorSchema.optional(),
});
export type TextStylePreset = z.output<typeof textStylePresetSchema>;
export const defaultTextStyles: TextStylePreset[] = [
  { name: "Small", fontSize: 14 },
  { name: "Body", fontSize: 16 },
  { name: "Large", fontSize: 28 },
  { name: "Extra large", fontSize: 48 },
  { name: "Huge", fontSize: 96 },
];
export const textStylePresetsSchema = z.array(textStylePresetSchema)
  .length(defaultTextStyles.length)
  .refine(styles => new Set(styles.map(style => style.name.toLowerCase())).size === styles.length,
    "Названия стилей должны различаться.")
  .refine(styles => new Set(styles.map(style => style.fontSize)).size === styles.length,
    "Размеры стилей должны различаться.");

const textStylesSchema = z.strictObject({
  board: textStylePresetsSchema.optional(),
  presentation: textStylePresetsSchema.optional(),
});
export type TextStyleScope = keyof z.output<typeof textStylesSchema>;

export const fontPreferencesSchema = z.strictObject({
  interface: interfaceFont.default("sans"),
  code: z.enum(codeFontKeys).default("mono"),
  text: textFontSchema.default("sans"),
  shape: textFontSchema.default("sans"),
  table: textFontSchema.default("sans"),
  textStyles: textStylesSchema.optional(),
});
export type FontPreferences = z.output<typeof fontPreferencesSchema>;
export const defaultFonts = fontPreferencesSchema.parse({});
