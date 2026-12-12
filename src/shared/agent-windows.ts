import { z } from "zod";

export const agentFocusTargetSchema = z.strictObject({
  windowId: z.string().min(1).max(8192),
  nodeId: z.string().min(1).max(200).optional(),
  edgeId: z.string().min(1).max(200).optional(),
  slideId: z.string().min(1).max(200).optional(),
  cellId: z.string().min(1).max(256).optional(),
});
export type AgentFocusTarget = z.infer<typeof agentFocusTargetSchema>;

export const agentWindowSchema = z.object({
  windowId: agentFocusTargetSchema.shape.windowId,
  kind: z.enum([
    "sql",
    "markdown",
    "file",
    "board",
    "presentation",
    "notebook",
    "remote-file",
    "chat",
  ]),
  name: z.string().max(512),
  pane: z.enum(["sql", "secondary", "board", "presentation", "chat", "chat2"]),
  column: z.union([z.literal(1), z.literal(2)]).optional(),
  visible: z.boolean(),
  focused: z.boolean(),
  documentId: z.string().max(8192),
  queryId: z.string().max(200).optional(),
  path: z.string().max(4096).optional(),
  deleted: z.boolean().optional(),
  connectionId: z.string().max(200).optional(),
});
export type AgentWindow = z.infer<typeof agentWindowSchema>;

export function focusTargetError(
  windows: AgentWindow[],
  target: AgentFocusTarget,
) {
  const item = windows.find((entry) => entry.windowId === target.windowId);
  if (!item) return "Эта вкладка больше не открыта в рабочей области.";
  const canvas = item.kind === "board" || item.kind === "presentation";
  if (
    (target.nodeId && target.edgeId) ||
    ((target.nodeId || target.edgeId) && !canvas) ||
    (target.slideId && item.kind !== "presentation") ||
    (target.cellId && item.kind !== "notebook")
  )
    return "Выбранный объект не принадлежит этому типу вкладки.";
}
