import { loader } from "@monaco-editor/react";
import * as monaco from "monaco-editor/editor/editor.api.js";
import { clickhouseSqlConfiguration, clickhouseSqlLanguage, clickhouseSqlLanguageId } from "./sql-highlighting";
import { colorScheme, monacoTheme, readAppearance, subscribeAppearance } from "./appearance";
import { completionColorRoles, completionColors } from "./editor-completion-theme";
import { readCodeFont, subscribeFonts } from "./font-preferences";
import { conf as sqlConfiguration, language as sqlLanguage } from "monaco-editor/languages/definitions/sql/sql.js";
import "monaco-editor/languages/definitions/sql/register.js";
import "monaco-editor/editor/contrib/suggest/browser/suggestController.js";
import "monaco-editor/editor/contrib/snippet/browser/snippetController2.js";
import "monaco-editor/features/linesOperations/register.js";
import "monaco-editor/features/wordOperations/register.js";
import "monaco-editor/features/hover/register.js";
import EditorWorker from "monaco-editor/editor/editor.worker.js?worker";

(self as typeof self & { MonacoEnvironment?: unknown }).MonacoEnvironment = {
  getWorker: () => new EditorWorker(),
};
loader.config({ monaco });
// Override Monaco's macOS delete-to-start binding only in the editor itself.
const deleteLineBinding = monaco.editor.addKeybindingRule({
  keybinding: monaco.KeyMod.CtrlCmd | monaco.KeyCode.Backspace,
  command: "editor.action.deleteLines",
  when: "isMac && editorTextFocus && !editorReadonly && !isComposing",
});
// Use Miracle's string and operator colors for formulas. Monaco's built-in
// .sql rules hard-code red strings and magenta functions on both backgrounds.
monaco.languages.register({ id: "miracle-formula" });
monaco.languages.setMonarchTokensProvider("miracle-formula", {
  ...sqlLanguage,
  tokenPostfix: ".formula",
});
monaco.languages.setLanguageConfiguration("miracle-formula", sqlConfiguration);
monaco.languages.register({
  id: clickhouseSqlLanguageId,
  aliases: ["ClickHouse SQL"],
});
monaco.languages.setMonarchTokensProvider(
  clickhouseSqlLanguageId,
  clickhouseSqlLanguage,
);
monaco.languages.setLanguageConfiguration(
  clickhouseSqlLanguageId,
  clickhouseSqlConfiguration,
);
// Keep Monaco's active row and suggestion fills without the default focus frames.
const controlFocusColors = {
  focusBorder: "#00000000",
  "list.focusOutline": "#00000000",
  "list.focusAndSelectionOutline": "#00000000",
  "editor.lineHighlightBorder": "#00000000",
};
monaco.editor.defineTheme("miracle-dark", {
  base: "vs-dark",
  inherit: true,
  rules: [
    { token: "keyword", foreground: "B9CBC1" },
    { token: "predefined.formula", foreground: "A7C9F0" },
    { token: "string", foreground: "D1C49A" },
    { token: "string.sql", foreground: "D1C49A" },
    { token: "number", foreground: "DDBB9D" },
    { token: "comment", foreground: "92969D", fontStyle: "italic" },
    { token: "operator", foreground: "B1BEC9" },
  ],
  colors: {
    ...controlFocusColors,
    "editor.background": "#202225",
    "editor.foreground": "#eeeff0",
    "editorLineNumber.foreground": "#92969d",
    "editorLineNumber.activeForeground": "#d4d7da",
    "editor.lineHighlightBackground": "#27292d",
    "editor.selectionBackground": "#40574b",
    "editorCursor.foreground": "#b9d3c5",
    "editorWidget.background": "#2b2d31",
    "editorWidget.border": "#45484e",
    ...completionColors,
    "editorIndentGuide.background1": "#303338",
    "editorRuler.foreground": "#eeeff012",
  },
});

// Standalone Monaco shares a theme service across all mounted editors, including
// the raw instance used by Jupyter text files. Switching does not replace models.
function applyEditorAppearance() {
  const appearance = readAppearance();
  const name = monacoTheme(appearance);
  if (appearance !== "miracle") {
    const styles = getComputedStyle(document.documentElement);
    const color = (token: string) => styles.getPropertyValue(token).trim();
    const syntax = (token: string) => color(token).slice(1);
    monaco.editor.defineTheme(name, {
      base: colorScheme(appearance) === "dark" ? "vs-dark" : "vs",
      inherit: true,
      rules: [
        { token: "keyword", foreground: syntax("--syntax-keyword") },
        { token: "predefined.formula", foreground: syntax("--syntax-type") },
        ...(appearance === "blueprint"
          ? [{ token: "predefined.sql", foreground: syntax("--syntax-type") }]
          : []),
        { token: "string", foreground: syntax("--syntax-string") },
        { token: "string.sql", foreground: syntax("--syntax-string") },
        { token: "number", foreground: syntax("--syntax-number") },
        { token: "comment", foreground: syntax("--syntax-comment"), fontStyle: "italic" },
        { token: "operator", foreground: syntax("--syntax-property") },
      ],
      colors: {
        ...controlFocusColors,
        "editor.background": color("--bg"),
        "editor.foreground": color("--text"),
        "editorLineNumber.foreground": color("--text-quiet"),
        "editorLineNumber.activeForeground": color("--text"),
        "editor.lineHighlightBackground": color("--surface"),
        "editor.selectionBackground": color("--editor-selection"),
        "editorCursor.foreground": color("--accent"),
        "editorWidget.background": color("--menu-bg"),
        "editorWidget.border": color("--menu-border"),
        "editorHoverWidget.background": color("--menu-bg"),
        "editorHoverWidget.border": color("--menu-border"),
        "editorIndentGuide.background1": color("--border-subtle"),
        "editorRuler.foreground": color("--text") + "12",
        ...Object.fromEntries(
          Object.entries(completionColorRoles).map(([key, token]) => [key, color(token)]),
        ),
      },
    });
  }
  monaco.editor.setTheme(name);
}

applyEditorAppearance();
const stopAppearance = subscribeAppearance(applyEditorAppearance);

// Monaco caches glyph widths. Refresh them after the new local face is ready.
let measuredFont = "";
function measureCodeFont() {
  const font = readCodeFont();
  if (font === measuredFont) return;
  measuredFont = font;
  void document.fonts?.load(`13px ${font}`, "0Б")
    .then(() => { if (measuredFont === font) monaco.editor.remeasureFonts(); })
    .catch(() => {});
}
measureCodeFont();
const stopFonts = subscribeFonts(measureCodeFont);
if (import.meta.hot) import.meta.hot.dispose(() => {
  deleteLineBinding.dispose();
  stopAppearance();
  stopFonts();
});

export { monaco };
