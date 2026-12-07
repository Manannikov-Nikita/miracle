import { notebookShortcuts } from "../jupyter/notebook-shortcuts";
import { Modal } from "./UI";

const groups = [
  [
    "Рабочая область",
    [
      ["Поиск по проекту", "⌘ / Ctrl + K"],
      ["Выбрать вкладку по номеру в активной колонке", "⌘ / Ctrl + 1–9"],
      ["Закрыть активную вкладку", "⌘ / Ctrl + W"],
      ["Изменить размеры панелей", "Стрелки на разделителе"],
    ],
  ],
  [
    "Редактор текста",
    [
      ["Найти в редакторе", "⌘ / Ctrl + F"],
      ["Перейти по словам", "⌥ / Ctrl + ← / →"],
      ["Начало / конец строки", "⌘← / ⌘→ · Home / End"],
      ["Начало / конец файла", "⌘↑ / ⌘↓ · Ctrl+Home / End"],
      ["Отменить действие", "⌘ / Ctrl + Z"],
    ],
  ],
  [
    "SQL",
    [
      ["Выполнить запрос под курсором или выделение", "⌘ / Ctrl + Enter"],
      ["Форматировать SQL", "⌥⌘L / Ctrl+Alt+L"],
      ["Подсказки SQL", "⌘I / Ctrl+Space"],
      ["Сохранить SQL-файл", "⌘ / Ctrl + S"],
    ],
  ],
  ["Jupyter", notebookShortcuts],
  [
    "Доска и объекты слайда",
    [
      ["Перемещать доску", "Пробел + перетаскивание"],
      ["Выбрать несколько блоков", "Shift + клик или рамка"],
      ["Копировать выбранные блоки", "⌘ / Ctrl + C"],
      ["Вставить блоки или изображение из буфера", "⌘ / Ctrl + V"],
      ["Скопировать перетаскиванием", "Option / Alt + перетаскивание"],
      ["Менять размер без прилипания", "Option / Alt + край блока"],
      ["Сохранять пропорции графика", "Shift + угол графика"],
      ["Удалить выбранный объект", "Delete / Backspace"],
      ["Настроить объект или редактировать текст слайда", "Enter"],
      ["Меню выбранного элемента", "Shift + F10"],
    ],
  ],
  [
    "Презентация",
    [
      ["Новый слайд", "⌘ / Ctrl + M"],
      ["Предыдущий / следующий слайд в редакторе", "Page Up / Page Down"],
      ["Показ с выбранного слайда", "Shift + F5"],
      ["Листать во время показа", "← / → · Пробел"],
      ["Завершить показ", "Esc"],
    ],
  ],
] as const;

export default function ShortcutHelp({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Сочетания клавиш"
      className="shortcut-help"
    >
      {groups.map(([group, bindings], index) => (
        <details key={group} open={index === 0}>
          <summary>{group}</summary>
          {group === "Jupyter" && (
            <p className="muted">Нажмите Esc для командного режима ячейки.</p>
          )}
          <div className="shortcut-list">
            {bindings.map(([label, key]) => (
              <div key={label}>
                <span>{label}</span>
                <kbd>{key}</kbd>
              </div>
            ))}
          </div>
        </details>
      ))}
    </Modal>
  );
}
