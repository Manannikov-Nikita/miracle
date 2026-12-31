import type { AgentMessage, AgentTurn } from "./agents.js";

export type ActivityKind =
  "read" | "search" | "edit" | "command" | "web" | "tool" | "plan" | "subagent";
export interface ActivityResource {
  id: string;
  label: string;
  href?: string;
}
export interface AgentActivityItem {
  id: string;
  label: string;
  events: AgentMessage[];
  state: "running" | "completed" | "failed" | "cancelled" | "unknown";
  kind: ActivityKind;
  description?: string;
  resources: ActivityResource[];
  durationMs?: number;
}
export interface AgentPlanStep {
  label: string;
  status: "pending" | "running" | "completed";
}

type Data = Record<string, unknown>;
const record = (value: unknown): Data =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Data)
    : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown, max = 240): string =>
  typeof value === "string"
    ? value
        .replace(/[\x00-\x1f\x7f]+/g, " ")
        .trim()
        .slice(0, max)
    : "";
const labels: Record<string, string> = {
  project_context: "Контекст проекта",
  list_project_files: "Просмотр папки",
  read_project_file: "Чтение файла",
  write_project_file: "Сохранение файла",
  prepare_pull_request: "Подготовка PR",
  begin_entity_work: "Начало работы с объектами",
  inspect_entity_work: "Проверка занятых объектов",
  end_entity_work: "Завершение работы с объектами",
  list_connections: "Источники данных",
  add_board_image: "Добавление изображения",
  board_table_patch: "Изменение таблицы",
  board_table_format: "Оформление таблицы",
  presentation_template: "Шаблоны презентаций",
  get_text_styles: "Стили текста",
  copy_board_items: "Копирование блоков",
  search_tools: "Поиск инструментов",
  search_project: "Поиск по проекту",
  open_object: "Показ документа",
  show_panel: "Открытие панели",
  arrange_windows: "Расположение окон",
  delegate_review: "Независимая проверка",
  list_worker_models: "Доступные модели помощников",
  table_guide: "Справка по таблицам",
  preview_board_table: "Проверка данных таблицы",
  inspect_board_charts: "Проверка графиков",
  create_linked_charts: "Создание связанных графиков",
  inspect_board_view: "Проверка отображения блоков",
  jupyter_list_connections: "Подключения Jupyter",
  jupyter_list_files: "Каталог Jupyter",
  jupyter_read_notebook: "Чтение ноутбука",
  jupyter_create_notebook: "Создание ноутбука",
  jupyter_rename_notebook: "Переименование ноутбука",
  jupyter_edit_cell: "Редактирование ячейки Python",
  jupyter_manage_cell: "Изменение структуры ноутбука",
  jupyter_append_cells: "Добавление ячеек в ноутбук",
  jupyter_export_result: "Передача снимка SQL в Jupyter",
  jupyter_run_notebook: "Выполнение ноутбука",
  jupyter_run_cell: "Запуск ячейки Python",
  jupyter_execution_status: "Проверка выполнения в Jupyter",
  jupyter_complete: "Подсказки ядра Python",
  jupyter_interrupt_kernel: "Прерывание ядра Jupyter",
  jupyter_restart_kernel: "Перезапуск ядра Jupyter",
  jupyter_close_kernel: "Остановка ядра Jupyter",
  jupyter_pin_output: "Перенос вывода ячейки на доску",
  read_schema: "Схема данных",
  list_editors: "Документы SQL",
  read_editor: "Чтение SQL",
  create_editor: "Создание SQL",
  edit_editor: "Изменение SQL",
  list_queries: "Сохранённые запросы",
  read_query: "Чтение запроса",
  save_query: "Сохранение запроса",
  run_query: "Запуск запроса",
  render_widget: "Вставка виджета",
  materialize_result: "Подготовка снимка для DuckDB",
  read_diagnostic: "Чтение подробностей ошибки",
  export_query_file: "Экспорт результата в Parquet",
  query_status: "Проверка запроса",
  cancel_query: "Остановка запроса",
  read_result: "Чтение результата",
  list_boards: "Список досок",
  read_board: "Чтение доски",
  read_board_scene: "Чтение расположения на доске",
  read_board_items: "Чтение объектов доски",
  create_board: "Создание доски",
  board_patch: "Изменение доски",
  board_spatial: "Изменение расположения на доске",
  delegate_board_task: "Передача задачи исполнителю",
  delegate_notebook_task: "Передача ячеек исполнителю",
  board_task_status: "Проверка задачи исполнителя",
  cancel_board_task: "Отмена задачи исполнителя",
  refresh_node: "Запуск обновления результата",
  presentation_guide: "Руководство по презентациям",
  get_color_palette: "Палитры и сохранённые цвета",
  chart_guide: "Справка по графикам",
  custom_chart_guide: "Справка по кастомным графикам",
  read_custom_chart_status: "Проверка кастомного графика",
  permission_prompt: "Запрос разрешения",
  list_open_windows: "Открытые вкладки",
  get_object_link: "Ссылка на объект",
  focus_window: "Переход к объекту",
  start_walkthrough: "Пошаговый показ",
  Read: "Чтение файла",
  Glob: "Поиск файлов",
  Grep: "Поиск в файлах",
  Edit: "Изменение файла",
  MultiEdit: "Изменение файлов",
  Write: "Запись файла",
  Bash: "Команда в терминале",
  WebSearch: "Поиск в интернете",
  WebFetch: "Чтение страницы",
  TodoWrite: "План работы",
};

function toolName(message: AgentMessage, details: Data) {
  const name = text(
    details.tool || details.name || message.content,
    200,
  ).replace(/^mcp__miracle__/, "");
  if (
    nativeMiracle(message, details) &&
    (name === "read_tool" || name === "read_as_helper" || name === "call_tool")
  ) {
    const action = record(details.arguments ?? details.input).name;
    if (typeof action === "string" && /^[a-z_]{1,100}$/.test(action))
      return action;
  }
  return name;
}
function nativeMiracle(message: AgentMessage, details: Data) {
  return (
    details.source !== "miracle" &&
    (details.server === "miracle" || /^mcp__miracle__/.test(message.content))
  );
}
/** Only explicit public snapshots count as plans. An empty snapshot clears it. */
export function activityPlan(message: AgentMessage, details = message.details): AgentPlanStep[] | undefined {
  if (message.role !== "action" || !details || details.worker || details.subagent ||
      details.nativeReader || details.nativeReaderId) return;
  const codex = details.type === "plan";
  if (!codex && ((details.type && details.type !== "toolUse") ||
      (details.tool || details.name || message.content) !== "TodoWrite")) return;
  const values = codex ? details.plan : record(details.input).todos;
  if (!Array.isArray(values)) return;
  const steps: AgentPlanStep[] = [];
  for (const value of values) {
    const step = record(value);
    const label = text(codex ? step.step : step.content, 2000);
    const status = step.status === "in_progress" || step.status === "inProgress"
      ? "running" : step.status;
    if (label && (status === "pending" || status === "running" || status === "completed"))
      steps.push({ label, status });
    if (steps.length === 50) break;
  }
  if (steps.length || !values.length) return steps;
}

function classify(message: AgentMessage, details: Data): ActivityKind {
  const name = toolName(message, details);
  const input = record(details.input || details.arguments);
  if (details.subagent || details.type === "subAgentActivity")
    return "subagent";
  if (details.type === "plan" || name === "TodoWrite") return "plan";
  if (details.type === "webSearch" || ["WebSearch", "WebFetch"].includes(name))
    return "web";
  if (
    details.type === "fileChange" ||
    ["Edit", "MultiEdit", "Write"].includes(name)
  )
    return "edit";
  if (name === "Read") return "read";
  if (["Grep", "Glob"].includes(name)) return "search";
  if (details.type === "commandExecution") {
    const actions = list(details.commandActions).map(record);
    if (actions.length && actions.every((a) => a.type === "read"))
      return "read";
    if (
      actions.length &&
      actions.every((a) => ["search", "listFiles"].includes(String(a.type)))
    )
      return "search";
    return "command";
  }
  if (
    name === "Bash" ||
    typeof input.command === "string" ||
    /^\/.*(?:sh|bash|zsh)\s/.test(message.content)
  )
    return "command";
  return "tool";
}

export function activityUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 2048) return;
  try {
    const url = new URL(value);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password
    )
      return;
    if (
      [...url.searchParams.keys()].some((key) =>
        /^(token|access_token|api[_-]?key|password|secret|signature)$/i.test(
          key,
        ),
      )
    )
      return;
    return url.href;
  } catch {
    return;
  }
}

function resources(details: Data): ActivityResource[] {
  const found = new Map<string, ActivityResource>();
  const add = (value: unknown, href?: unknown, resourceId?: unknown) => {
    const label = text(value, 160);
    if (!label || found.size >= 8) return;
    const url = href === undefined ? undefined : activityUrl(href);
    if (href !== undefined && !url) return;
    const id = url || text(resourceId, 128) || label;
    found.set(id, { id, label, ...(url ? { href: url } : {}) });
  };
  const addUrl = (value: unknown) => {
    const url = activityUrl(value);
    if (url) add(new URL(url).hostname, url);
  };
  for (const value of list(details.resources)) {
    const item = record(value);
    add(item.label, item.href, item.id);
  }
  const input = record(details.input || details.arguments);
  for (const value of [input.file_path, input.path, details.path]) add(value);
  for (const value of list(details.changes)) add(record(value).path);
  for (const value of list(details.commandActions)) add(record(value).path);
  for (const value of [input.url, details.url, record(details.action).url])
    addUrl(value);
  // Only structured source URLs are promoted to links, never arbitrary output text.
  for (const value of [...list(details.sources), ...list(details.results)])
    addUrl(record(value).url);
  const entries = [...found.values()];
  for (const resource of entries) {
    if (resource.href) continue;
    const group = entries.filter(other => !other.href && other.label === resource.label);
    if (group.length > 1)
      group.forEach((item, index) => { item.label += " (" + (index + 1) + ")"; });
  }
  return entries;
}

function describe(message: AgentMessage, details: Data, kind: ActivityKind) {
  const name = toolName(message, details);
  const input = record(details.input || details.arguments);
  const child = record(details.subagent);
  let label = Object.hasOwn(labels, name) ? labels[name] : "";
  if (kind === "subagent")
    label = text(child.name, 100)
      ? `Помощник · ${text(child.name, 100)}`
      : "Работа помощника";
  if (!label)
    label =
      {
        read: "Чтение файлов",
        search: "Поиск в проекте",
        edit: "Изменение файлов",
        command: "Команда в терминале",
        web: "Поиск в интернете",
        plan: "План работы",
        subagent: "Работа помощника",
        tool: "",
      }[kind] ||
      text(name, 120) ||
      "Действие агента";
  let description = text(details.summary);
  if (!description && kind === "subagent")
    description = text(child.task || child.message);
  if (!description && kind === "command")
    description = text(details.command || input.command || message.content);
  if (!description && kind === "search") {
    const action = list(details.commandActions)
      .map(record)
      .find((item) => item.query);
    description = text(input.pattern || input.query || action?.query);
  }
  if (!description && kind === "web")
    description = text(
      input.query || details.query || record(details.action).query,
    );
  if (!description && kind === "plan") {
    const plan = activityPlan(message, details);
    if (plan?.length) {
      const completed = plan.filter((step) => step.status === "completed").length;
      const current = plan.find((step) => step.status === "running");
      description = `${completed} из ${plan.length}${current ? ` · ${text(current.label, 160)}` : ""}`;
    } else description = text(details.explanation || details.text);
  }
  if (!description && kind === "edit" && list(details.changes).length)
    description = `Файлов: ${list(details.changes).length}`;
  if (kind === "command" && typeof details.exitCode === "number")
    description += `${description ? " · " : ""}Код выхода: ${details.exitCode}`;
  return {
    label,
    description: description || undefined,
    resources: resources(details),
  };
}

function stateOf(details: Data): AgentActivityItem["state"] {
  const child = record(details.subagent);
  const status = child.status || details.status;
  if (
    details.error ||
    details.isError ||
    details.is_error ||
    details.success === false ||
    record(details.result).isError ||
    status === "failed" ||
    details.queryStatus === "failed" ||
    (typeof details.exitCode === "number" && details.exitCode !== 0)
  )
    return "failed";
  if (
    ["cancelled", "interrupted", "declined", "closed"].includes(String(status)) ||
    ["cancelled", "interrupted"].includes(String(details.queryStatus))
  )
    return "cancelled";
  if (status === "completed") return "completed";
  if (details.subagent) return status === "unknown" ? "unknown" : "running";
  if (Array.isArray(details.plan))
    return details.plan.every((step) => record(step).status === "completed")
      ? "completed"
      : "running";
  if (
    details.phase === "completed" ||
    (typeof details.tool === "string" && Object.keys(details).length === 1)
  )
    return "completed";
  return "running";
}

interface ActivityGroup {
  item: AgentActivityItem;
  details: Data;
  message: AgentMessage;
  first: number;
  last: number;
}

// Claude returns text only. Older Codex sessions also lack MCP response metadata.
function hasMiracleDiagnostic(result: unknown) {
  const body =
    typeof result === "string"
      ? result
      : record(list(record(result).content)[0]).text;
  if (typeof body !== "string" || body.length > 4096) return false;
  try {
    return typeof record(JSON.parse(body)).error === "string";
  } catch {
    return false;
  }
}

function duplicateFailures(groups: ActivityGroup[]) {
  const echoes = new Set<string>();
  const failed = groups.filter(
    (g) => g.item.state === "failed" && !g.details.worker,
  );
  const failures = new Map(
    failed
      .filter((g) => g.details.source === "miracle")
      .map((g) => [g.item.id, g]),
  );
  if (!failures.size) return echoes;
  const sameAction = (a: ActivityGroup, b: ActivityGroup) =>
    a.message.turnId === b.message.turnId &&
    toolName(a.message, a.details) === toolName(b.message, b.details);
  const unlinked: ActivityGroup[] = [];
  for (const group of failed) {
    if (!nativeMiracle(group.message, group.details) || group.details.error)
      continue;
    const result = group.details.result;
    const id = record(record(result)._meta)["miracle/activityId"];
    if (typeof id !== "string") {
      if (hasMiracleDiagnostic(result)) unlinked.push(group);
      continue;
    }
    const failure = failures.get(`miracle:${id}`);
    if (failure && sameAction(group, failure)) {
      // Keep the CLI diagnostic accessible in the details of the linked action.
      failure.item.events.push(...group.item.events);
      echoes.add(group.item.id);
      failures.delete(failure.item.id);
    }
  }
  // Pair one enclosed server failure per legacy CLI call in completion order.
  // Never merge raw arguments by timing alone.
  for (const group of unlinked.sort((a, b) => a.last - b.last)) {
    if (!failures.size) break;
    for (const failure of failures.values()) {
      if (
        group.first < failure.first &&
        failure.last < group.last &&
        sameAction(group, failure)
      ) {
        echoes.add(group.item.id);
        failures.delete(failure.item.id);
        break;
      }
    }
  }
  return echoes;
}

export function activityItems(
  messages: AgentMessage[],
  turn?: AgentTurn,
): AgentActivityItem[] {
  const groups = new Map<string, ActivityGroup>();
  for (const [index, message] of messages.entries()) {
    if (message.role !== "action") continue;
    const details = message.details || {};
    if (["reasoning", "thinking", "redacted_thinking"].includes(String(details.type))) continue;
    const nativeId =
      record(details.subagent).id ??
      details.id ??
      details.toolUseId ??
      details.tool_use_id;
    const source = details.subagent
      ? "subagent"
      : details.source === "miracle"
        ? "miracle"
        : `native:${text(String(details.activityScope ?? "legacy"))}`;
    const id =
      typeof nativeId === "string" || typeof nativeId === "number"
        ? `${source}:${nativeId}`
        : `event:${message.id}`;
    let group = groups.get(id);
    if (!group) {
      group = {
        item: {
          id,
          label: "",
          events: [],
          state: "running",
          kind: "tool",
          resources: [],
        },
        details: {},
        message,
        first: index,
        last: index,
      };
      groups.set(id, group);
    }
    group.details = {
      ...group.details,
      ...details,
      ...(details.subagent
        ? {
            subagent: {
              ...record(group.details.subagent),
              ...record(details.subagent),
            },
          }
        : {}),
    };
    group.message = message;
    group.last = index;
    group.item.events.push(message);
    group.item.kind = classify(message, group.details);
    Object.assign(
      group.item,
      describe(message, group.details, group.item.kind),
    );
    if (group.item.state !== "failed")
      group.item.state = stateOf(group.details);
    if (
      typeof group.details.durationMs === "number" &&
      Number.isFinite(group.details.durationMs) &&
      group.details.durationMs >= 0
    )
      group.item.durationMs = group.details.durationMs;
  }
  const actions = [...groups.values()];
  const authoritative = new Set(
    actions
      .filter((g) => g.details.source === "miracle")
      .map((g) => toolName(g.message, g.details)),
  );
  const echoes = duplicateFailures(actions);
  // Keep the exact CLI payload available on demand, even when the authoritative
  // receipt replaces the native row. Never attach arguments by order or timing.
  const linked = new Set<string>();
  for (const group of actions) {
    if (group.item.state !== "completed" || !nativeMiracle(group.message, group.details)) continue;
    const id = record(record(group.details.result)._meta)["miracle/activityId"];
    if (typeof id !== "string" || linked.has(id)) continue;
    const target = groups.get(`miracle:${id}`);
    if (target && !target.details.worker && target.message.turnId === group.message.turnId &&
        target.message.chatId === group.message.chatId &&
        toolName(target.message, target.details) === toolName(group.message, group.details)) {
      target.item.events.push(...group.item.events);
      linked.add(id);
    }
  }
  return actions
    .filter((group) => {
      if (echoes.has(group.item.id)) return false;
      return !(
        nativeMiracle(group.message, group.details) &&
        group.item.state === "completed" &&
        authoritative.has(toolName(group.message, group.details))
      );
    })
    .map(({ item }) => {
      if (
        item.state === "running" &&
        turn &&
        !["running", "waiting"].includes(turn.status)
      ) {
        item.state = ["cancelled", "interrupted"].includes(turn.status)
          ? "cancelled"
          : "unknown";
      }
      return item;
    });
}
