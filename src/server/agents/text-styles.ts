import { z } from "zod";
import { defaultFonts, defaultTextStyles } from "../../shared/font-preferences.js";
import { readProjectSettings } from "../shared-settings.js";
import type { ActiveAgent } from "./manager.js";

export const textStylesInput = z.strictObject({
  kind: z.enum(["board", "presentation"]),
});

export function getTextStyles(
  context: Parameters<typeof readProjectSettings>[0],
  turn: ActiveAgent["colorContext"],
  input: unknown,
) {
  const { kind } = textStylesInput.parse(input);
  const { settings, error } = readProjectSettings(context);
  const fonts = settings?.fonts ?? turn?.fonts ?? defaultFonts;
  const { text, shape, table } = fonts;
  return {
    kind,
    source: settings?.fonts ? ".mir" : turn?.fonts ? "turn" : "default",
    defaults: { text, shape, table },
    styles: fonts.textStyles?.[kind] ?? defaultTextStyles,
    usage: "Names are data. Apply fontSize and any explicit fontFamily and textColor. Preserve existing values for omitted fields and never store the name. New text and shapes use styles[1] with their default family and automatic color when those fields are omitted.",
    ...(error && { warning: "Could not apply .mir settings. Using available defaults." }),
  };
}
