import type { Completion } from "@codemirror/autocomplete";
import { EditorView, tooltips } from "@codemirror/view";
import "monaco-editor/features/codicon/register.js";
import "monaco-editor/base/common/codiconsLibrary.js";
import { getCodiconFontCharacters } from "monaco-editor/base/common/codiconsUtil.js";
import {
  completionColors,
  completionFontSize,
  completionRowHeight,
} from "../editor-completion-theme";

const theme = EditorView.theme({
  ".cm-tooltip.miracle-python-completions": {
    ...Object.fromEntries(
      Object.entries(completionColors).map(([key, color]) => [
        "--completion-" +
          key.split(".")[1].replace(/[A-Z]/g, (c) => "-" + c.toLowerCase()),
        color,
      ]),
    ),
    "--completion-font": 'var(--font-mono, "JetBrains Mono", monospace)',
    "--completion-font-size": completionFontSize + "px",
    "--completion-row-height": completionRowHeight + "px",
  },
});

export function pythonCompletionPortal(owner: Document) {
  return [theme, tooltips({ parent: owner.body, position: "fixed" })];
}

function completionSymbol(
  option: Completion,
  _state: unknown,
  view: EditorView,
) {
  const fonts = getCodiconFontCharacters();
  const kind = option.type?.split(" ")[0] || "text";
  const symbol = kind === "type" ? "type-parameter" : kind;
  const code = fonts["symbol-" + symbol] ?? fonts["symbol-text"];
  const icon = view.dom.ownerDocument.createElement("span");
  icon.className = "miracle-completion-symbol";
  icon.dataset.kind = kind;
  icon.setAttribute("aria-hidden", "true");
  icon.textContent = String.fromCodePoint(code);
  const detail = option.detail;
  if (detail) {
    // CodeMirror attaches the icon to its option row after this render returns.
    queueMicrotask(() => icon.parentElement?.setAttribute("title", detail));
  }
  return icon;
}

export const pythonCompletionAppearance = {
  tooltipClass: () => "monaco-component miracle-python-completions",
  icons: false,
  addToOptions: [{ position: 20, render: completionSymbol }],
};
