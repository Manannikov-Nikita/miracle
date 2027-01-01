import { z } from "zod";
import { boardCardLabel } from "./board-card-heading.js";
import type { BoardNode } from "./types.js";

export const COMMENT_LIMIT = 100;
export const COMMENT_TEXT_LIMIT = 4000;
const identifier = z.string().min(1).max(200);
const coord = z.number().finite().min(-100_000_000).max(100_000_000);
const box = z.strictObject({
  x: coord, y: coord, width: coord.nonnegative(), height: coord.nonnegative(),
});
const node = z.strictObject({ id: identifier, label: z.string().max(160), kind: z.string().max(40) });
const cell = z.strictObject({ id: identifier, index: z.int().nonnegative() });
const anchor = {
  // Document coordinates. A zero-sized box is a pin. A relative anchor follows
  // a moved or resized element without changing the saved document itself.
  box,
  offset: z.strictObject({ x: coord, y: coord }).optional(),
};
const canvas = {
  ...anchor,
  boardId: z.uuid(),
  name: z.string().max(500),
  nodes: z.array(node).max(50),
  edges: z.array(node.omit({ kind: true })).max(50),
};
export const commentTargetSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("board"), ...canvas }),
  z.strictObject({
    kind: z.literal("presentation"), ...canvas, slideId: identifier, slideTitle: z.string().max(200),
  }),
  z.strictObject({
    kind: z.literal("notebook"), ...anchor, connectionId: z.uuid(),
    path: z.string().min(1).max(4096).endsWith(".ipynb"),
    cells: z.array(cell).max(50),
  }),
]);
export const agentCommentSchema = z.strictObject({
  id: z.uuid(), text: z.string().trim().min(1).max(COMMENT_TEXT_LIMIT), target: commentTargetSchema,
});
export const agentCommentsSchema = z.array(agentCommentSchema).max(COMMENT_LIMIT)
  .refine(items => new Set(items.map(item => item.id)).size === items.length, "Комментарий повторяется.")
  .refine(items => items.reduce((total, item) => total + item.text.length, 0) <= 100000,
    "Слишком много текста в комментариях. Отправьте их несколькими сообщениями.");

export type AgentComment = z.infer<typeof agentCommentSchema>;
export type CommentTarget = AgentComment["target"];
export type CommentBox = CommentTarget["box"];
export type CanvasCommentTarget = Exclude<CommentTarget, { kind: "notebook" }>;
export type NotebookCommentTarget = Extract<CommentTarget, { kind: "notebook" }>;

export function commentNode(node: BoardNode) {
  const { data } = node;
  const text = data.kind === "text" || data.kind === "note" || data.kind === "shape"
    ? data.text?.trim().replace(/\s+/gu, " ") : "";
  return {
    id: node.id, label: (text || boardCardLabel(data)).slice(0, 160),
    kind: data.view === "chart" ? "chart" : data.kind,
  };
}

export function commentLabel(target: CommentTarget) {
  if (target.kind === "notebook") {
    const name = target.path.split("/").at(-1);
    if (!target.cells.length) return name || target.path;
    return name + " · " + (target.cells.length === 1 ? "Ячейка " : "Ячейки ") +
      target.cells.map(cell => cell.index + 1).join(", ");
  }
  const title = target.kind === "presentation" ? target.slideTitle || target.name : target.name;
  const first = target.nodes[0]?.label || target.edges[0]?.label;
  const others = target.nodes.length + target.edges.length - 1;
  return title + " · " + (first ? first + (others > 0 ? " +" + others : "")
    : target.box.width || target.box.height ? "Область" : "Точка");
}
