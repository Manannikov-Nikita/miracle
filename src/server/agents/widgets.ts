import { resolveChart } from "../../shared/linked-charts.js";
import { z } from "zod";
import {
  inlineWidgetSchema,
  formatInlineWidget,
} from "../../shared/inline-widget.js";
import {
  isMarkdownFile,
  formatMarkdownResult,
  insertMarkdownFence,
  resultBlockSchema,
} from "../../shared/markdown-result.js";
import {
  markdownWidgets,
  parseMarkdownPreview,
  widgetAtMarkdownNode,
} from "../../shared/markdown-result-blocks.js";
import { problem } from "../project-store.js";
import { readAgentFile, writeAgentFile } from "./project-tools.js";
import type { AgentWidget } from "../../shared/agents.js";
import type { ActiveAgent, AgentManager } from "./manager.js";

const markdownPath = z
  .string()
  .min(1)
  .max(4096)
  .refine(isMarkdownFile, "Укажите файл .md или .markdown");
const revision = z
  .string()
  .regex(/^[a-f0-9]{64}$/)
  .nullable();
const source = z.union([
  // Full specs validated with the board schemas after discovery. Keep the tool catalog small.
  z.strictObject({
    resultSetId: z.uuid(),
    view: z.enum(["chart", "table"]).default("chart"),
    chart: z.record(z.string(), z.unknown()).optional(),
    table: z.record(z.string(), z.unknown()).optional(),
  }),
  z.strictObject({ messageId: z.uuid() }),
  z.strictObject({ boardId: z.uuid(), nodeId: z.string().min(1) }),
  z.strictObject({
    path: markdownPath,
    index: z.int().nonnegative().default(0),
  }),
  z.strictObject({ widget: inlineWidgetSchema }),
]);
export const widgetInput = z.strictObject({
  mutationId: z.uuid(),
  source,
  title: z.string().trim().min(1).max(500).optional(),
  destination: z
    .discriminatedUnion("type", [
      z.strictObject({ type: z.literal("chat") }),
      z.strictObject({
        type: z.literal("markdown"),
        path: markdownPath,
        baseRevision: revision,
      }),
      z.strictObject({
        type: z.literal("board"),
        boardId: z.uuid(),
        baseRevision: z.int().nonnegative(),
        x: z.number(),
        y: z.number(),
        width: z.number().positive().optional(),
        height: z.number().positive().optional(),
        slideId: z.string().min(1).optional(),
      }),
    ])
    .default({ type: "chat" }),
});

function resolveWidget(
  manager: AgentManager,
  active: ActiveAgent,
  from: z.infer<typeof source>,
): { block: AgentWidget; title?: string } {
  const { store } = manager;
  if ("widget" in from) return { block: from.widget };
  if ("resultSetId" in from) return { block: resultBlockSchema.parse(from) };
  if ("messageId" in from) {
    const row = store.db.query(
      "SELECT content,details_json FROM agent_messages WHERE chat_id=?1 AND id=?2 AND role='assistant'",
      [active.turn.chatId, from.messageId],
    ).rows[0];
    const block = row?.details_json && JSON.parse(row.details_json).widget;
    if (!block) throw problem(404, "В этом чате нет такого виджета");
    return {
      block: z.union([resultBlockSchema, inlineWidgetSchema]).parse(block),
      title: row.content,
    };
  }
  if ("boardId" in from) {
    const nodes = manager.operations.board(from.boardId).document.nodes;
    const node = nodes.find((n) => n.id === from.nodeId);
    const data =
      node &&
      resolveChart(
        node,
        nodes.find((n) => n.id === node.data.linkedTableId),
      ).data;
    if (!data?.resultSetId || data.view === "custom" || data.visualTableEnabled)
      throw problem(
        400,
        "Для переноса нужен обычный график или таблица со снимком SQL",
      );
    const { resultSetId, view = "table", chart, table, title } = data;
    return {
      block: resultBlockSchema.parse({ resultSetId, view, chart, table }),
      title,
    };
  }
  const file = readAgentFile(store, { path: from.path });
  let index = 0;
  for (const block of markdownWidgets(file.content ?? ""))
    if (index++ === from.index) return { block, title: block.title };
  throw problem(404, "В файле нет виджета с таким индексом");
}

export function renderWidget(
  manager: AgentManager,
  active: ActiveAgent,
  input: unknown,
) {
  const args = widgetInput.parse(input);
  const { store } = manager;
  return store.once(
    "widget:" + active.turn.chatId,
    args.mutationId,
    args,
    () => {
      const { block, title } = resolveWidget(manager, active, args.source);
      const target = args.destination;
      const label =
        args.title ||
        title ||
        block.title ||
        (block.view === "chart" ? "График" : "Таблица");
      const widget = args.title || title ? { ...block, title: label } : block;
      const snapshot =
        "resultSetId" in widget
          ? store.db.query("SELECT source FROM result_sets WHERE id=?1", [
              widget.resultSetId,
            ]).rows[0]
          : undefined;
      if ("resultSetId" in widget && !snapshot)
        throw problem(404, "Снимок SQL не найден");
      const fence =
        "resultSetId" in widget
          ? formatMarkdownResult(widget)
          : formatInlineWidget(inlineWidgetSchema.parse(widget));
      if (Buffer.byteLength(fence) > 128 * 1024)
        throw problem(413, "Сократите настройки или используйте снимок SQL");
      const receipt = {
        destination: target.type,
        view: widget.view,
        resultSetId: "resultSetId" in widget ? widget.resultSetId : undefined,
      };
      if (target.type === "chat") {
        const message = manager.publishWidget(active, label, widget);
        return { ...receipt, messageId: message.id };
      }
      if (target.type === "markdown") {
        const original = readAgentFile(store, { path: target.path });
        if (original.revision !== target.baseRevision)
          throw problem(
            409,
            "Прочитайте актуальную версию файла",
            "REVISION_CONFLICT",
          );
        const content = insertMarkdownFence(original.content ?? "", fence);
        // An unfinished code fence or frontmatter must not silently swallow the new widget.
        const node = parseMarkdownPreview(content).topNode.lastChild;
        const last =
          node &&
          content.slice(node.from).trimEnd() === fence &&
          widgetAtMarkdownNode(content, node);
        if (!last)
          throw problem(
            400,
            "Закройте предыдущий блок Markdown перед вставкой",
          );
        return {
          ...receipt,
          ...writeAgentFile(store, {
            path: target.path,
            baseRevision: target.baseRevision,
            content,
          }),
        };
      }
      if (!snapshot)
        throw problem(
          400,
          "Для доски выберите график или таблицу со снимком SQL",
        );
      const nodeId = args.mutationId;
      const board = manager.operations.patchBoard(target.boardId, {
        mutationId: args.mutationId,
        baseRevision: target.baseRevision,
        operations: [
          {
            type: "add_node",
            node: {
              id: nodeId,
              type: "artifact",
              slideId: target.slideId,
              position: { x: target.x, y: target.y },
              width: target.width,
              height: target.height,
              data: {
                kind: "result",
                source: snapshot.source,
                ...widget,
                title: label,
              },
            },
          },
        ],
      });
      return {
        ...receipt,
        boardId: board.id,
        revision: board.revision,
        nodeId,
      };
    },
  );
}
