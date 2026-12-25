import { storageActions } from "../../shared/storage-usage";

// Index the same labels the view renders, including controls that only appear
// after expanding a section or choosing a cleanup operation.
function searchItems<T extends Record<string, Record<string, string>>>(
  groups: T,
) {
  return Object.fromEntries(
    Object.entries(groups).map(([key, labels]) => [
      key,
      Object.values(labels).join(" "),
    ]),
  ) as Record<keyof T, string>;
}

const snapshotCache = "Кэш снимков DuckDB";
export const storageLabels = {
  overview: {
    refresh: "Обновить",
    retry: "Повторить",
    search: "Обзор отчёт локальные документы данные Miracle",
  },
  disk: {
    title: "Размер файлов",
    project: "Локальные файлы из проводника",
    database: "База SQLite",
    auxiliary: "Журнал SQLite и служебные файлы",
    cache: snapshotCache,
    search: "Место на диске объём папки WAL кеш",
  },
  snapshots: {
    title: "Снимки SQL",
    pinned: "В досках, презентациях и Markdown",
    active: "В активных и приостановленных запросах",
    temporary: "Временные",
    search: "Квота лимит объём результатов SQL закреплённые снимки",
  },
  database: {
    title: "Другие данные внутри SQLite",
    images: "Изображения в чатах и на досках",
    messages: "Сообщения и контекст агента",
    documents: "Доски, запросы и документы редактора",
    history: "История изменений проекта и запусков SQL",
    metadata: "Кэш метаданных подключений",
    reusable: "Доступно для повторного использования",
    search: "Картинки переписка свободное место кеш",
  },
  cleanup: {
    title: "Очистка хранилища",
    open: "Очистить…",
    back: "К обзору",
    prompt: "Что очистить",
    review: "Что изменится",
    cancel: "Отмена",
    search: "Освободить место удаление",
  },
  temporary: {
    title: "Временные снимки SQL",
    caption: "Результаты без закрепления",
    confirm: "Удалить снимки",
    search: "Очистить временные результаты SQL",
  },
  duckdb: {
    title: snapshotCache,
    caption: "Временные таблицы из сохранённых результатов",
    confirm: "Удалить таблицы",
    search: "Очистить кеш DuckDB",
  },
  metadata: {
    title: "Кэш схем подключений",
    caption: "Сведения о схемах, таблицах и столбцах",
    confirm: "Очистить кэш",
    search: "Кеш метаданных структура подсказки",
  },
  compact: {
    title: "Сжатие базы SQLite",
    caption: "Свободные страницы",
    journal: "Журнал",
    confirm: "Сжать базу",
    search: "Уменьшить файл vacuum WAL",
  },
};

export const resourceLabels = {
  monitor: {
    pause: "Пауза",
    resume: "Продолжить",
    search: "Обновление каждые 2 секунды приостановить мониторинг",
  },
  process: {
    title: "Процесс проекта",
    rss: "Оперативная память (RSS)",
    peak: "Максимум за время наблюдения",
    heap: "Объекты JavaScript",
    external: "Внешние буферы и объекты",
    cpu: "Процессор",
    loop: "Занятость цикла событий",
    search: "Нагрузка CPU ОЗУ RAM heap event loop пик памяти",
  },
  memory: {
    title: "Управление памятью",
    mode: "Режим",
    pressure: "Экономия памяти",
    normal: "Обычный",
    limits: "Лимиты DuckDB · выделено / бюджет",
    queued: "Ожидают памяти DuckDB",
    search: "Ограничение памяти очередь",
  },
  tasks: {
    title: "Задачи и данные",
    runs: "Запуски SQL и выгрузки",
    tables: "Расчёты таблиц · активно / в очереди",
    turns: "Запущенные и ожидающие ходы агента",
    results: "Сохранённые результаты",
    search: "Выполнение запросов экспорт очередь",
  },
  window: {
    title: "В этом окне",
    hidden: "Скрытые представления",
    editors: "Модели Monaco",
    cells: "Редакторы CodeMirror",
    grids: "Сетки таблиц на досках",
    search: "Вкладки браузер",
  },
};

export const storageSettingsItems = searchItems(storageLabels);
for (const action of storageActions)
  storageSettingsItems[action] += " " + storageSettingsItems.cleanup;
export const resourceSettingsItems = searchItems(resourceLabels);
