import { z } from "zod";

export const agentPanelSchema = z.enum([
  "sources",
  "queries",
  "history",
  "agents",
  "connections",
  "settings",
  "help",
  "search",
]);
export type AgentPanel = z.infer<typeof agentPanelSchema>;

const node = z.string().min(1).max(200);
export const inspectBoardInput = z.strictObject({
  id: z.uuid(),
  nodeIds: z.array(node).min(1).max(4),
  messageId: z.uuid().optional(),
});
const count = z.int().nonnegative();
export const agentNodeObservation = z.discriminatedUnion("observed", [
  z.strictObject({ nodeId: node, observed: z.literal(false) }),
  z.strictObject({
    nodeId: node,
    observed: z.literal(true),
    width: count,
    height: count,
    partlyOutside: z.boolean(),
    textOverflow: z.boolean().optional(),
    table: z
      .strictObject({
        columnCount: count.optional(),
        renderedHeaders: count,
        clippedHeaders: count,
        horizontalOverflow: z.boolean(),
        lowContrastSamples: count.optional(),
      })
      .optional(),
    chart: z
      .strictObject({ axisNames: z.array(z.string().max(80)).max(3) })
      .optional(),
  }),
]);
export type AgentNodeObservation = z.infer<typeof agentNodeObservation>;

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
    "terminal",
  ]),
  name: z.string().max(512),
  pane: z.enum(["sql", "secondary", "tertiary", "quaternary", "board", "presentation", "canvas3", "canvas4", "chat", "chat2", "chat3", "chat4"]),
  column: z.literal([1, 2, 3, 4]).optional(),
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
