import { estimateContextText } from "../../src/server/agents/context-tokenizer.js";
import { searchTools } from "../../src/server/agents/tool-search.js";
import type { AgentComment } from "../../src/shared/agent-comments.js";

// Keep the same IDs and display snapshots when comparing prompt costs.
export function commentBatch(): AgentComment[] {
  const id = (n: number) => "64f70827-95c3-4f89-80f3-" + String(n).padStart(12, "0");
  return Array.from({ length: 20 }, (_, row) => ({
    id: id(1000 + row),
    text: `Выровняй карточки в ряду ${row + 1} по верхнему краю`,
    target: {
      kind: "board", boardId: id(0), name: "Показатели по месяцам",
      box: { x: 32, y: 80 + 360 * row, width: 1600, height: 320 },
      nodes: Array.from({ length: 5 }, (_, column) => ({
        id: id(1 + row * 5 + column), kind: "text",
        label: `Месяц ${row + 1}. Доля покупателей, которые вернулись в течение ${(column + 1) * 7} дней после первого заказа`,
      })),
      edges: [],
    },
  }));
}

// Fixed first searches, before the client knows the action names. Success
// requires every action for that step on page one, without a second query.
const cases = [
  {
    actions: ["chart_guide", "inspect_board_charts", "create_linked_charts"],
    queries: [
      "Построй график по таблице", "агрегатные функции для метрики", "формула метрики",
      "sum(revenue) / sum(orders) chart", "несколько агрегатов одного столбца",
      "диаграмма Ганта", "Gantt progress", "переименовать метрику в легенде",
    ],
  },
  {
    actions: ["chart_guide", "read_board_items", "board_patch"],
    queries: [
      "подписи данных из столбца", "data labels from a column", "labelColumn",
      "metricNames", "analysis.metricAggregates", "прокрутка легенды", "отключить анимацию графика",
      "выбери столбец для подписей", "сделай метрику из формулы", "use a column for labels",
      "rename a metric", "chart legend scroll",
    ],
  },
  {
    actions: ["chart_guide", "read_board_scene", "copy_board_items", "board_patch"],
    queries: ["построй диаграмму Ганта на слайде", "edit chart on a slide"],
  },
  {
    actions: ["chart_guide", "inspect_board_charts", "inspect_board_view"],
    queries: ["график отрисовался?", "legendScroll", "проверить скролл на графике"],
  },
  {
    actions: ["chart_guide", "board_patch", "read_board_items"],
    queries: ["график функции", "function plot", "functionPlot", "построить y = sin(x)", "y = x^2"],
  },
  {
    actions: ["presentation_guide", "board_patch", "read_board_items"],
    queries: [
      "произвольный рисунок на доске", "freehand drawing", "штрих карандашом",
      "непрозрачность заливки и обводки", "frame aspect ratio", "размер слайда",
      "сетка презентации", "свой фон слайда",
    ],
  },
  {
    actions: ["presentation_guide", "add_board_image", "read_board_items", "board_patch"],
    queries: ["обрезать картинку", "скругление изображения в процентах", "image border and crop", "поверни фото", "crop photo"],
  },
  {
    actions: ["table_guide", "board_table_patch", "preview_board_table"],
    queries: [
      "условное форматирование сводной таблицы", "цветовые пороги", "conditional formatting",
      "тип столбца", "формула столбца", "ширина столбца результата SQL на доске",
      "убери горизонтальный скролл в SQL таблице", "scrollable", "disable SQL result scrolling",
      "прокрутка таблицы", "нужно поменять тип столбца в SQL таблице",
    ],
  },
  // Negative controls for ambiguous terms. Keep SQL, notebooks and chat
  // widgets reachable even when chart or table vocabulary is nearby.
  { actions: ["run_query", "read_schema"], queries: ["SQL aggregate functions", "ClickHouse window functions"] },
  { actions: ["jupyter_edit_cell"], queries: ["формула в ячейке ноутбука", "Jupyter plot"] },
  { actions: ["render_widget"], queries: ["виджет в чате", "markdown widget"] },
];

// Separate cohort so comparisons with the release's original 60 queries
// remain reproducible.
export const experimentSearch = [
  {
    actions: ["custom_chart_guide", "read_custom_chart_status", "board_patch", "read_board_scene", "read_board_items"],
    queries: [
      "доверительные интервалы", "95% CI", "forest plot", "error bars", "point range",
      "интервальный график", "график взаимодействия", "confidence interval", "график с 95% ДИ",
      "доверительный интервал на графике", "confidence band",
    ],
  },
  {
    actions: ["run_query", "read_schema", "save_query", "read_result"],
    queries: [
      "проверка гипотез", "статистическая значимость", "p-value Holm",
      "контрасты E24", "hypothesis testing", "поправка Холма",
    ],
  },
];

export function measureDiscovery(tools: Parameters<typeof searchTools>[0], queriesByAction = cases) {
  const results = queriesByAction.flatMap(({ actions, queries }) => queries.map(query => {
    const reply = searchTools(tools, { query });
    const names = new Set("items" in reply ? reply.items?.map(item => item.name) : []);
    const missing = actions.filter(action => !names.has(action));
    return { query, missing, tokens: estimateContextText(JSON.stringify(reply)) };
  }));
  const misses = results.filter(result => result.missing.length);
  return {
    total: results.length,
    hits: results.length - misses.length,
    maxTokens: Math.max(...results.map(result => result.tokens)),
    misses,
  };
}
