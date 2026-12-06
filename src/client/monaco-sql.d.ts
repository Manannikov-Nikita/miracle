declare module "monaco-editor/languages/definitions/sql/sql.js" {
  import type { languages } from "monaco-editor/editor/editor.api.js";
  export const language: languages.IMonarchLanguage;
  export const conf: languages.LanguageConfiguration;
}
declare module "monaco-editor/base/common/codiconsUtil.js" {
  export function getCodiconFontCharacters(): Readonly<Record<string, number>>;
}
