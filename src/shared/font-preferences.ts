import { z } from "zod";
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

export const fontPreferencesSchema = z.strictObject({
  interface: interfaceFont.default("sans"),
  code: z.enum(codeFontKeys).default("mono"),
  text: textFontSchema.default("sans"),
  shape: textFontSchema.default("sans"),
  table: textFontSchema.default("sans"),
});
export type FontPreferences = z.output<typeof fontPreferencesSchema>;
export const defaultFonts = fontPreferencesSchema.parse({});
