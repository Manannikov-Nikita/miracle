import { loader } from "@monaco-editor/react";
import * as monaco from "monaco-editor/editor/editor.api.js";
import { clickhouseSqlConfiguration, clickhouseSqlLanguage, clickhouseSqlLanguageId } from "./sql-highlighting";
import { completionColors } from "./editor-completion-theme";
import "monaco-editor/languages/definitions/sql/register.js";
import "monaco-editor/editor/contrib/suggest/browser/suggestController.js";
import "monaco-editor/editor/contrib/snippet/browser/snippetController2.js";
import "monaco-editor/features/wordOperations/register.js";
import "monaco-editor/features/hover/register.js";
import EditorWorker from "monaco-editor/editor/editor.worker.js?worker";

(self as typeof self & { MonacoEnvironment?: unknown }).MonacoEnvironment = {
  getWorker: () => new EditorWorker(),
};
loader.config({ monaco });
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
monaco.editor.defineTheme("miracle-dark", {
  base: "vs-dark",
  inherit: true,
  rules: [
    { token: "keyword", foreground: "B9CBC1" },
    { token: "string", foreground: "D1C49A" },
    { token: "number", foreground: "DDBB9D" },
    { token: "comment", foreground: "92969D", fontStyle: "italic" },
    { token: "operator", foreground: "B1BEC9" },
  ],
  colors: {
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
  },
});

export { monaco };
