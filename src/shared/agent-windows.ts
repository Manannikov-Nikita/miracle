import { z } from "zod";
import { agentObjectLinkInputSchema, type AgentObjectLink } from "./agent-object-link.js";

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
const chartScroll = z.strictObject({ horizontal: z.boolean(), vertical: z.boolean() });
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
        expandedWidth: count.optional(),
        expandedHeight: count.optional(),
        clippedCellSamples: count.optional(),
        lowContrastSamples: count.optional(),
      })
      .optional(),
    chart: z
      .strictObject({
        status: z.enum(["rendered", "loading", "empty", "error", "preview", "not_visible", "initialized"]),
        plotScroll: chartScroll.optional(),
        legendScroll: chartScroll.nullable().optional(),
        axisNames: z.array(z.string().max(80)).max(3),
        truncatedAxisNames: z.number().int().min(1).max(3).optional(),
        labelsChecked: count.optional(),
        overlappingLabels: count.optional(),
        truncatedLabels: count.optional(),
        labelsSampled: z.boolean().optional(),
      })
      .optional(),
  }),
]);
export type AgentNodeObservation = z.infer<typeof agentNodeObservation>;

export const agentFocusTargetSchema = z.strictObject({
  windowId: z.string().min(1).max(8192),
  line: z.int().positive().optional(),
  nodeId: z.string().min(1).max(200).optional(),
  edgeId: z.string().min(1).max(200).optional(),
  slideId: z.string().min(1).max(200).optional(),
  cellId: z.string().min(1).max(256).optional(),
});
export type AgentFocusTarget = z.infer<typeof agentFocusTargetSchema>;

const coordinate = z.literal([1, 2]);
const optionalWindowId = agentFocusTargetSchema.shape.windowId.optional();
// Only static rule text is safe to show in MCP diagnostics.
const layoutIssue = (message: string) => ({
  code: "custom" as const,
  message,
  params: { publicWindowRule: true },
});
const placement = z
  .strictObject({
    ...agentFocusTargetSchema.shape,
    windowId: optionalWindowId,
    target: agentObjectLinkInputSchema.optional(),
    column: coordinate,
    row: coordinate.optional(),
    focus: z.boolean().optional(),
  })
  .superRefine(({ windowId, target, line, nodeId, edgeId, slideId, cellId }, ctx) => {
    if (!!windowId === !!target) ctx.addIssue(layoutIssue("Choose either windowId or target."));
    if (target && (line || nodeId || edgeId || slideId || cellId))
      ctx.addIssue(layoutIssue("Put line or object IDs inside target."));
    if ((nodeId && edgeId) || [nodeId || edgeId || slideId, line, cellId].filter(Boolean).length > 1)
      ctx.addIssue(layoutIssue("Choose one location within a tab."));
  });
export type AgentArrangementWindow = z.infer<typeof placement>;

function documentKey({ windowId, target }: AgentArrangementWindow) {
  if (!target) return windowId;
  return JSON.stringify(
    "id" in target
      ? [target.kind, target.id]
      : [target.kind, "connectionId" in target ? target.connectionId : null, target.path],
  );
}

const divider = z.number().min(10).max(90).optional();
export const agentArrangementSchema = z
  .strictObject({
    windows: z.array(placement).min(1).max(4).optional(),
    leftPercent: divider,
    topLeftPercent: divider,
    topRightPercent: divider,
    moveWindowId: optionalWindowId,
    toWindowId: optionalWindowId,
    edge: z.enum(["left", "right", "top", "bottom"]).optional(),
    closeWindowId: optionalWindowId,
    restore: z.literal(true).optional(),
  })
  .superRefine((request, ctx) => {
    const {
      windows,
      leftPercent,
      topLeftPercent,
      topRightPercent,
      moveWindowId,
      toWindowId,
      edge,
      closeWindowId,
      restore,
    } = request;
    const issue = (message: string) => ctx.addIssue(layoutIssue(message));
    const layout = windows || leftPercent || topLeftPercent || topRightPercent;
    const move = moveWindowId || toWindowId || edge;
    if ([layout, move, closeWindowId, restore].filter(Boolean).length !== 1)
      issue("Choose one of layout/resize, move, close or restore.");
    if (move && (!moveWindowId || !toWindowId || moveWindowId === toWindowId))
      issue("Move requires distinct moveWindowId and toWindowId.");
    if (!windows) return;
    if (windows.filter((w) => w.focus).length > 1) issue("Choose at most one focused tab.");
    if (new Set(windows.map(documentKey)).size !== windows.length) issue("Use each tab only once.");
    const cells = new Set(windows.map((w) => w.column + "," + (w.row ?? 1)));
    if (cells.size !== windows.length || !cells.has("1,1") || (cells.has("2,2") && !cells.has("2,1")))
      issue("Give each tab a distinct cell. Start at column 1, row 1 and fill each column from the top.");
    if (
      (leftPercent && !cells.has("2,1")) ||
      (topLeftPercent && !cells.has("1,2")) ||
      (topRightPercent && !cells.has("2,2"))
    )
      issue("Resize only dividers in the requested layout.");
  });
export type AgentArrangement = z.infer<typeof agentArrangementSchema>;

const percentage = z.number().min(0).max(100).optional();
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
  gridColumn: coordinate.optional(),
  row: coordinate.optional(),
  widthPercent: percentage,
  heightPercent: percentage,
  selectedLine: z.int().positive().optional(),
  visible: z.boolean(),
  focused: z.boolean(),
  documentId: z.string().max(8192),
  queryId: z.string().max(200).optional(),
  path: z.string().max(4096).optional(),
  deleted: z.boolean().optional(),
  connectionId: z.string().max(200).optional(),
});
export type AgentWindow = z.infer<typeof agentWindowSchema>;

/** Use the same identity checks when resolving a link and verifying its receipt. */
export function findObjectWindow(windows: AgentWindow[], target: AgentObjectLink) {
  return windows.find((item) => {
    if (item.deleted) return false;
    switch (target.kind) {
      case "file":
        return ["sql", "markdown", "file"].includes(item.kind) && item.path === target.path;
      case "query":
        return item.kind === "sql" && item.queryId === target.id;
      case "board":
      case "presentation":
        return item.kind === target.kind && item.documentId === target.id;
      case "notebook":
      case "remote-file":
        return (
          item.kind === target.kind && item.path === target.path && item.connectionId === target.connectionId
        );
    }
  });
}

export const agentArrangementReceipt = z.strictObject({
  arranged: z.literal(true),
  // Four workspace cells and a possible floating chat.
  windows: z.array(agentWindowSchema).max(5),
  targets: z.array(agentFocusTargetSchema).max(4).optional(),
  closedWindowId: optionalWindowId,
  restored: z.literal(true).optional(),
  canRestore: z.boolean(),
});
export type AgentArrangementReceipt = z.infer<typeof agentArrangementReceipt>;

export function focusTargetError(
  windows: AgentWindow[],
  target: AgentFocusTarget,
) {
  const item = windows.find((entry) => entry.windowId === target.windowId);
  if (!item) return "Эта вкладка больше не открыта в рабочей области.";
  const canvas = item.kind === "board" || item.kind === "presentation";
  if (
    (target.nodeId && target.edgeId) ||
    (target.line && !["sql", "file", "markdown", "remote-file"].includes(item.kind)) ||
    ((target.nodeId || target.edgeId) && !canvas) ||
    (target.slideId && item.kind !== "presentation") ||
    (target.cellId && item.kind !== "notebook")
  )
    return "Выбранный объект не принадлежит этому типу вкладки.";
}
