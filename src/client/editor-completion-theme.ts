export const completionFont =
  '"JetBrains Mono", "SFMono-Regular", Consolas, monospace';
export const completionFontSize = 13;
export const completionRowHeight = 28;
export const completionColors = {
  "editorSuggestWidget.background": "#2b2d31",
  "editorSuggestWidget.border": "#45484e",
  "editorSuggestWidget.foreground": "#eeeff0",
  "editorSuggestWidget.selectedBackground": "#35443c",
  "editorSuggestWidget.selectedForeground": "#eeeff0",
  "editorSuggestWidget.selectedIconForeground": "#b9d3c5",
  "editorSuggestWidget.highlightForeground": "#b5f0d0",
  "editorSuggestWidget.focusHighlightForeground": "#b5f0d0",
};

// Monaco requires concrete colors. CodeMirror uses these roles directly in CSS.
export const completionColorRoles = {
  "editorSuggestWidget.background": "--menu-bg",
  "editorSuggestWidget.border": "--menu-border",
  "editorSuggestWidget.foreground": "--text",
  "editorSuggestWidget.selectedBackground": "--editor-selection",
  "editorSuggestWidget.selectedForeground": "--text",
  "editorSuggestWidget.selectedIconForeground": "--accent",
  "editorSuggestWidget.highlightForeground": "--accent",
  "editorSuggestWidget.focusHighlightForeground": "--accent",
} satisfies Record<keyof typeof completionColors, string>;
