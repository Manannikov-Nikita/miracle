export type RunCellMode = "stay" | "next" | "insert";

// Command-mode letters use the physical keys of Jupyter's default layout.
// Browsers and assistive keyboards that omit code still provide a logical key.
export function commandKey(event: KeyboardEvent): string {
  return /^Key[A-Z]$/.test(event.code)
    ? event.code.slice(3).toLowerCase()
    : event.key.toLowerCase();
}

export function isNotebookSaveShortcut(event: KeyboardEvent) {
  return event.cancelable && !event.defaultPrevented && !event.isComposing && event.keyCode !== 229 &&
    event.ctrlKey !== event.metaKey && !event.altKey && !event.shiftKey && commandKey(event) === "s";
}

export function saveNotebookFromKey(event: KeyboardEvent, save: () => unknown) {
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat) save();
}

export function runCellMode(event: KeyboardEvent): RunCellMode | null {
  if (event.key !== "Enter") return null;
  const mod = event.ctrlKey || event.metaKey;
  if (mod && !event.altKey && !event.shiftKey)
    return event.metaKey ? "next" : "stay";
  if (!mod && event.shiftKey && !event.altKey) return "next";
  if (!mod && !event.shiftKey && event.altKey) return "insert";
  return null;
}

export function isSplitCell(event: KeyboardEvent) {
  return (
    (event.ctrlKey || event.metaKey) &&
    event.shiftKey &&
    !event.altKey &&
    (event.code === "Minus" || event.key === "-" || event.key === "_")
  );
}

const commandBindings = {
  h: "help",
  "?": "help",
  "shift-?": "help",
  s: "save",
  enter: "edit",
  home: "first",
  end: "last",
  "mod-arrowup": "first",
  "mod-arrowdown": "last",
  arrowup: "previous",
  k: "previous",
  arrowdown: "next",
  j: "next",
  a: "insertBefore",
  b: "insertAfter",
  o: "toggleOutput",
  i: "interrupt",
  "0": "restart",
  d: "delete",
  z: "restore",
  x: "cut",
  "mod-x": "cut",
  c: "comment",
  с: "comment",
  "mod-c": "copy",
  v: "pasteAfter",
  "mod-v": "pasteAfter",
  "shift-v": "pasteBefore",
  "mod-shift-v": "pasteBefore",
  m: "markdown",
  y: "python",
  "shift-m": "merge",
  "mod-shift-arrowup": "moveUp",
  "mod-shift-arrowdown": "moveDown",
} as const;

export function cellCommand(event: KeyboardEvent) {
  if (event.altKey) return null;
  const mod = event.ctrlKey || event.metaKey ? "mod-" : "";
  const chord = mod + (event.shiftKey ? "shift-" : "") + commandKey(event);
  return Object.hasOwn(commandBindings, chord)
    ? commandBindings[chord as keyof typeof commandBindings]
    : null;
}

export const notebookShortcuts = [
  ["Найти в ячейках ноутбука", "⌘ / Ctrl + F"],
  ["Следующее / предыдущее совпадение", "Enter / Shift+Enter"],
  ["Выбрать ячейку / редактировать текст", "Esc / Enter"],
  ["Предыдущая / следующая ячейка", "↑ / ↓ или K / J"],
  ["Первая / последняя ячейка", "Home / End"],
  ["Вставить ячейку сверху / снизу и начать ввод", "A / B"],
  ["Удалить / вернуть удалённую ячейку", "D D / Z"],
  ["Комментарий к ячейке или области", "C / С"],
  ["Вырезать / копировать ячейку", "X / ⌘ или Ctrl + C"],
  ["Вставить ячейку снизу / сверху", "V / Shift+V"],
  ["Изменить тип на Markdown / Python", "M / Y"],
  ["Вставить ссылку на файл в Markdown", "[[ → ↑ / ↓ → Enter или Tab"],
  ["Переместить ячейку вверх / вниз", "Ctrl+Shift+↑ / ↓"],
  ["Объединить с ячейкой ниже", "Shift+M"],
  ["Разделить текст по курсору", "Ctrl+Shift+−"],
  ["Выполнить ячейку", "Ctrl+Enter"],
  ["Выполнить и сразу перейти к следующей", "⌘+Enter / Shift+Enter"],
  ["Выполнить и добавить ячейку снизу", "Alt / Option + Enter"],
  ["Свернуть или развернуть вывод", "O"],
  ["Прервать выполнение", "I I"],
  ["Перезапустить ядро с подтверждением", "0 0"],
  ["Подсказки Python / принять подсказку", "Ctrl+Space / Tab или Enter"],
  ["Форматировать SQL в тройных кавычках", "⌥⌘L / Ctrl+Alt+L"],
  ["Показать / скрыть параметры функции или конструктора", "Shift+Tab внутри вызова"],
  ["Сохранить ноутбук", "S или Ctrl / ⌘ + S"],
  ["Сочетания клавиш ноутбука", "H"],
] as const;
