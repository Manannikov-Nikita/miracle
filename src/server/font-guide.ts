import { textFontKeys } from "../shared/text-style.js";

export const fontGuide =
  `Font family keys are ${textFontKeys.join("|")} or local:Family Name, e.g. local:Avenir Next. ` +
  "Use the exact installed family name (1–128 characters, no surrounding spaces, quotes or CSS). Local font files are not embedded. Other viewers may see a fallback.";
