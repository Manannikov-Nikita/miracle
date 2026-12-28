import {
  boardValidationSummary,
  isBoardValidationTool,
} from "./tool-diagnostics.js";

export interface MiracleToolSummary {
  summary?: string;
  resources?: { id: string; label: string }[];
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
const text = (value: unknown, limit = 120) => {
  if (typeof value !== "string") return undefined;
  const clean = value
    .replace(/[\x00-\x1f\x7f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return clean
    ? clean.length <= limit
      ? clean
      : `${clean.slice(0, limit - 1)}…`
    : undefined;
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function resources(values: unknown[], fallback?: string) {
  const result: { id: string; label: string }[] = [];
  for (const value of values) {
    const item = record(value);
    const label = text(item?.name) || fallback;
    if (label && typeof item?.id === "string" && uuid.test(item.id))
      result.push({ id: item.id, label });
    if (result.length === 6) break;
  }
  return result.length ? { resources: result } : {};
}

const listLabels: Record<string, string> = {
  list_open_windows: "Открыто вкладок",
  list_connections: "Найдено подключений",
  list_editors: "Найдено документов SQL",
  list_queries: "Найдено запросов",
  list_boards: "Найдено досок",
};
const documentTools = new Set([
  "read_editor",
  "create_editor",
  "edit_editor",
  "read_query",
  "save_query",
  "read_board",
  "create_board",
  "board_patch",
  "board_spatial",
]);
const queryStatuses: Record<string, string> = {
  running: "выполняется",
  cancelling: "отменяется",
  paused: "на паузе",
  completed: "выполнен",
  failed: "ошибка",
  cancelled: "отменён",
};

/** Only deliberately selected public metadata reaches the activity journal. */
export function miracleToolSummary(
  name: string,
  value: unknown,
): MiracleToolSummary {
  const result = record(value);
  const entries = Array.isArray(value) ? value : result?.items;
  if (listLabels[name] && Array.isArray(entries))
    return {
      summary: `${listLabels[name]}: ${result?.total ?? entries.length}`,
      ...resources(entries),
    };
  if (documentTools.has(name)) {
    const title = text(result?.name);
    const revision =
      Number.isSafeInteger(result?.revision) && Number(result?.revision) >= 0
        ? `Версия ${result!.revision}`
        : undefined;
    return {
      summary:
        [title, revision].filter(Boolean).join(" · ") || "Документ получен",
      ...resources([value]),
    };
  }
  switch (name) {
    case "read_board_scene":
      return {
        summary: Array.isArray(result?.items)
          ? `Получено объектов сцены: ${result.items.length}`
          : "Геометрия доски получена",
        ...resources([value]),
      };
    case "read_board_items":
      return {
        summary: "Содержимое выбранных объектов получено",
        ...resources([value]),
      };
    case "add_board_image":
      return { summary: "Изображение добавлено" };
    case "copy_board_items":
      return { summary: "Блоки скопированы" };
    case "board_table_patch":
      return { summary: "Таблица обновлена" };
    case "board_table_format":
      return { summary: "Оформление таблицы обновлено" };
    case "presentation_template":
      return { summary: result?.slideId ? "Слайд вставлен" : result?.isTemplate ? "Шаблон создан" : "Презентация создана" };
    case "search_tools":
      return { summary: "Подобраны инструменты" };
    case "list_project_files":
      return { summary: "Список файлов получен" };
    case "read_project_file":
      return { summary: result?.revision === null ? "Файл ещё не создан" : "Файл прочитан" };
    case "write_project_file":
      return { summary: "Файл сохранён" };
    case "prepare_pull_request":
      return { summary: Array.isArray(result?.files) && result.files.length
        ? `Файлов для проверки — ${result.files.length}` : "Нет файлов для PR" };
    case "search_project":
      return { summary: "Поиск по документам завершён" };
    case "open_object":
    case "show_panel":
      return { summary: "Открыто в рабочей области" };
    case "preview_board_table":
      return { summary: "Получены данные для отображения" };
    case "inspect_board_view":
      return { summary: "Проверена видимая область доски" };
    case "delegate_review":
    case "delegate_notebook_task":
    case "delegate_board_task":
      return {
        summary:
          result?.status === "queued"
            ? "Задача ожидает свободных объектов"
            : "Задача передана исполнителю",
      };
    case "board_task_status":
      return { summary: "Состояние исполнителей получено" };
    case "cancel_board_task":
      return { summary: "Исполнитель остановлен" };
    case "run_query":
      return { summary: "Запрос запущен", ...resources([value], "SQL-запрос") };
    case "render_widget":
      return { summary: result?.destination === "markdown" ? "Виджет добавлен в Markdown" : result?.destination === "board" ? "Карточка добавлена на доску" : "Виджет в чате" };
    case "materialize_result":
      return { summary: "Снимок доступен для запросов в DuckDB" };
    case "read_diagnostic":
      return { summary: "Получены подробности ошибки" };
    case "export_query_file":
      return { summary: text(result?.path) || "Результат сохранён в Parquet" };
    case "query_status":
    case "cancel_query": {
      const status =
        typeof result?.status === "string"
          ? queryStatuses[result.status]
          : undefined;
      return {
        summary: status
          ? `Статус запроса: ${status}`
          : "Статус запроса получен",
        ...resources([value], "SQL-запрос"),
      };
    }
    case "read_result":
      return {
        ...(Array.isArray(result?.rows)
          ? { summary: `Получено строк: ${result.rows.length}` }
          : {}),
        ...resources([result?.result], "Результат запроса"),
      };
    case "read_schema":
      return Array.isArray(result?.items)
        ? { summary: `Получено объектов: ${result.items.length}` }
        : {};
    case "inspect_entity_work":
      return { summary: "Проверено, кто редактирует объекты" };
    case "begin_entity_work":
      return { summary: "Объекты защищены от параллельных изменений" };
    case "end_entity_work":
      return { summary: "Работа с объектами завершена" };
    case "project_context":
      return { summary: "Контекст проекта получен" };
    case "get_color_palette":
      return { summary: "Получены палитры и сохранённые цвета" };
    case "get_text_styles":
      return { summary: "Получены стили текста" };
    case "table_guide":
    case "presentation_guide":
    case "chart_guide":
    case "custom_chart_guide":
      return { summary: "Справка получена" };
    case "read_custom_chart_status":
      return Array.isArray(result?.reports)
        ? { summary: `Получено наблюдений: ${result.reports.length}` }
        : {};
    default:
      return {};
  }
}

const boardFailureHints = new Map([
  ["BOARD_RESIZE_DIMENSIONS", "Для resize укажите width или height."],
  ["BOARD_ITEM_NOT_FOUND", "Проверьте ID объекта через read_board_scene."],
  ["BOARD_ITEMS_REQUIRED", "Укажите nodeIds или edgeIds для чтения объектов."],
  ["BOARD_REVISION_REQUIRED", "Передайте revision из первой страницы."],
  ["BOARD_SLIDE_MISMATCH", "Выберите блоки одного слайда."],
]);

export function miracleToolFailure(error: unknown, name: string): string {
  const code = record(error)?.code;
  if (isBoardValidationTool(name)) {
    const summary =
      boardValidationSummary(error) ??
      (typeof code === "string" ? boardFailureHints.get(code) : undefined);
    if (summary) return summary;
  }
  // Never persist the service/validation message: it can contain SQL, tokens,
  // connection URLs or the values rejected by a schema.
  if (error instanceof Error && error.name === "ZodError")
    return "Некорректные параметры действия";
  if (code === "REVISION_CONFLICT")
    return "Объект изменился; нужно прочитать его заново";
  if (code === "ENTITY_AGENT_LOCKED") return "Объект занят другой задачей";
  return "Не удалось выполнить действие";
}
