export const TOOLTIP_DELAY = 500;

export function isMacPlatform(platform = globalThis.navigator?.platform ?? "") {
  return /Mac/i.test(platform);
}

const keys: Record<string, string> = {
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  Escape: "Esc",
  Backslash: "\\",
  PageUp: "Page Up",
  PageDown: "Page Down",
};
const macKeys: Record<string, string> = {
  Ctrl: "⌃",
  Alt: "⌥",
  Shift: "⇧",
  Meta: "⌘",
  Backspace: "⌫",
  Delete: "⌦",
  Enter: "↵",
  Tab: "⇥",
};
const modifierOrder = ["Ctrl", "Alt", "Shift", "Meta"];

/** Mod is the platform command key. Literal Ctrl stays Control even on macOS. */
export function formatShortcut(shortcut: string, mac = isMacPlatform()) {
  const parts = shortcut.split("+").map((key) => {
    if (key === "Mod") return mac ? "Meta" : "Ctrl";
    return key === "Control" ? "Ctrl" : key;
  });
  if (mac) {
    const modifiers = modifierOrder.filter((key) => parts.includes(key));
    const rest = parts.filter((key) => !modifierOrder.includes(key));
    return [...modifiers, ...rest]
      .map((key) => macKeys[key] ?? keys[key] ?? key)
      .join("");
  }
  return parts.map((key) => keys[key] ?? key).join("+");
}
