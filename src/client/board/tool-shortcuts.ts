import type { CanvasTool, ShapeTool } from "./canvas-tools";

const shortcuts = [
  { type: "text", key: "T", ru: "Е", label: "Текст" },
  { type: "note", key: "S", ru: "Ы", label: "Стикер" },
  { type: "connector", key: "A", ru: "Ф", label: "Стрелка" },
  { type: "rectangle", key: "R", ru: "К", label: "Прямоугольник" },
  { type: "frame", key: "F", ru: "А", label: "Фрейм" },
] as const;

export const toolShortcutHelp = shortcuts.map(({ key, ru, label }) =>
  [`Инструмент «${label}»`, `${key} / ${ru}`] as const,
);

export function toolShortcutAttributes(type: Exclude<CanvasTool["kind"], "shape"> | ShapeTool) {
  const shortcut = shortcuts.find(item => item.type === type);
  if (!shortcut) return;
  return {
    "aria-keyshortcuts": shortcut.key,
    "data-shortcut": `${shortcut.key} / ${shortcut.ru}`,
  };
}

export function canvasToolShortcut(event: KeyboardEvent): CanvasTool | undefined {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat ||
      event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
  const letter = event.key.toUpperCase();
  const type = shortcuts.find(({ key, ru }) =>
    event.code && event.code !== "Unidentified" ? event.code === "Key" + key : letter === key || letter === ru,
  )?.type;
  if (!type) return;
  return type === "connector" || type === "rectangle" ? { kind: "shape", shape: type } : { kind: type };
}

export function isToolShortcutTarget(workspace: HTMLElement, target: EventTarget | null) {
  if (!(target instanceof Element) || workspace.closest("[hidden],[inert]") ||
      target.closest(
        'input,textarea,select,[contenteditable]:not([contenteditable=false]),[role=textbox],[role=combobox],' +
        '.cm-editor,.monaco-editor,.board-sql-table,.ag-root,.board-inspector,[role=dialog],[role=menu],[role=listbox]',
      )) return false;
  if (workspace.contains(target)) {
    if (!target.closest(".board-tools, .presentation-slide-thumbnail") && target.closest(".nokey,button,a[href]"))
      return false;
  } else {
    // Immediately after switching tabs, focus can still be on the active tab or body.
    const heading = workspace.closest(".pane-host")?.querySelector(".column-heading");
    if (!heading || heading.getAttribute("data-active-column") === "false" ||
        (target !== workspace.ownerDocument.body && !heading.contains(target))) return false;
  }
  return !workspace.querySelector(".board-card-placement, .image-tools-layer[data-cropping]") &&
    !workspace.ownerDocument.querySelector(
      '[role="dialog"]:not([data-state="closed"]), [role="alertdialog"], ' +
      '[role="menu"][data-state="open"], [role="listbox"][data-state="open"]',
    );
}
