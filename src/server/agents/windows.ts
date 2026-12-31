import type { AgentObjectLink } from "../../shared/agent-object-link.js";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  agentArrangementReceipt,
  agentFocusTargetSchema,
  agentPanelSchema,
  agentWindowSchema,
  agentNodeObservation,
  findObjectWindow,
  focusTargetError,
  type AgentArrangement,
  type AgentArrangementReceipt,
  type AgentFocusTarget,
  type AgentPanel,
  type AgentWindow,
} from "../../shared/agent-windows.js";
import { problem } from "../project-store.js";

export function requireAgentWindowTarget(
  windows: AgentWindow[],
  target: AgentFocusTarget,
) {
  const error = focusTargetError(windows, target);
  if (error) throw problem(409, error, "WINDOW_TARGET_UNAVAILABLE");
}

type Action =
  | { kind: "list" }
  | { kind: "inspect"; id: string; nodeIds: string[]; turnId: string; revision?: number }
  | { kind: "open"; target: AgentObjectLink; turnId: string }
  | { kind: "panel"; target: AgentPanel; turnId: string }
  | { kind: "arrange"; target: AgentArrangement; turnId: string }
  | { kind: "focus"; target: AgentFocusTarget; turnId: string };
const replySchema = z.union([
  z.strictObject({
    nodes: z.array(agentNodeObservation).min(1).max(4),
    revision: z.int().nonnegative().optional(),
  }),
  z.strictObject({ windows: z.array(agentWindowSchema).max(10000) }),
  agentArrangementReceipt,
  z.strictObject({
    focused: z.boolean(),
    window: agentWindowSchema.optional(),
    target: agentFocusTargetSchema.optional(),
    panel: agentPanelSchema.optional(),
  }),
  z.strictObject({ error: z.string().min(1).max(1000) }),
]);
type Result = Exclude<z.infer<typeof replySchema>, { error: string }>;

function matchesLocation(target: AgentFocusTarget, requested: Omit<AgentFocusTarget, "windowId">) {
  return (["line", "slideId", "cellId", "nodeId", "edgeId"] as const).every(
    (key) => target[key] === requested[key],
  );
}

function matchesArrangement(request: AgentArrangement, result: AgentArrangementReceipt) {
  const { windows, targets, closedWindowId, restored } = result;
  const ids = new Set(windows.map((w) => w.windowId));
  if (
    request.closeWindowId !== closedWindowId ||
    request.restore !== restored ||
    ids.size !== windows.length ||
    windows.some((w) => !w.visible || w.windowId === closedWindowId) ||
    targets?.some((t) => focusTargetError(windows, t))
  )
    return false;
  if (request.moveWindowId) return ids.has(request.moveWindowId);
  if (!request.windows) return !targets?.length;
  if (targets && targets.length !== request.windows.length) return false;
  return request.windows.every((cell, index) => {
    const item = cell.target
      ? findObjectWindow(windows, cell.target)
      : windows.find((w) => w.windowId === cell.windowId);
    if (!item || item.gridColumn !== cell.column || item.row !== (cell.row ?? 1)) return false;
    const target = targets?.[index];
    return !target || (target.windowId === item.windowId && matchesLocation(target, cell.target ?? cell));
  });
}

function matchesAction(action: Action, result: Result) {
  if ("nodes" in result)
    return (
      action.kind === "inspect" &&
      (result.revision === action.revision || (result.revision === undefined && result.nodes.every(n => !n.observed))) &&
      result.nodes.length === action.nodeIds.length &&
      result.nodes.every((node, i) => node.nodeId === action.nodeIds[i])
    );
  if ("arranged" in result) return action.kind === "arrange" && matchesArrangement(action.target, result);
  if ("windows" in result) return action.kind === "list";
  if (action.kind === "panel")
    return (
      result.focused && !result.window && !result.target && (!result.panel || result.panel === action.target)
    );
  if (result.panel || (action.kind !== "focus" && action.kind !== "open")) return false;
  const { window, target } = result;
  // Older pages only acknowledge success with {focused:true}.
  if (!window) return result.focused && !target;
  if (
    !window.visible ||
    window.focused !== result.focused ||
    (target && (focusTargetError([window], target) || !matchesLocation(target, action.target)))
  )
    return false;
  if (action.kind === "focus") return window.windowId === action.target.windowId;
  return !!findObjectWindow([window], action.target);
}

/** UI state belongs to the browser page that submitted this chat turn. */
export class AgentWindows {
  private pending = new Map<
    string,
    {
      viewId: string;
      action: Action;
      expiresAt: number;
      active: () => boolean;
      finish: (result?: Result, error?: Error) => void;
    }
  >();
  constructor(
    private publish: (
      viewId: string,
      requestId: string,
      turnId?: string,
    ) => void,
    private timeout = 10000,
  ) {}

  async list(viewId?: string, active = () => true) {
    const result = await this.request(viewId, { kind: "list" }, active);
    if ("windows" in result) return result.windows;
    throw new Error("Не получен список вкладок.");
  }
  async inspect(
    viewId: string | undefined,
    id: string,
    nodeIds: string[],
    turnId: string,
    active: () => boolean,
    revision?: number,
  ) {
    const result = await this.request(
      viewId,
      { kind: "inspect", id, nodeIds, turnId, revision },
      active,
    );
    if ("nodes" in result) return result;
    throw new Error("Не получены размеры блоков.");
  }
  focus(
    viewId: string | undefined,
    target: AgentFocusTarget,
    turnId: string,
    active: () => boolean,
  ) {
    return this.request(viewId, { kind: "focus", target, turnId }, active);
  }
  navigate(
    viewId: string | undefined,
    action: Extract<Action, { kind: "open" | "panel" | "arrange" }>,
    active: () => boolean,
  ) {
    return this.request(viewId, action, active);
  }
  private request(
    viewId: string | undefined,
    action: Action,
    active: () => boolean,
  ): Promise<Result> {
    if (!viewId)
      throw problem(
        409,
        "Отправьте сообщение из окна Miracle, которое хотите показать.",
        "WINDOW_VIEW_UNAVAILABLE",
      );
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const finish = (result?: Result, error?: Error) => {
        clearTimeout(timer);
        this.pending.delete(id);
        if (result) resolve(result);
        else reject(error);
      };
      const timeout = action.kind === "inspect" && action.revision !== undefined
        ? Math.min(this.timeout, 2500) : this.timeout;
      const timer = setTimeout(
        () =>
          finish(
            undefined,
            problem(
              408,
              "Окно Miracle не ответило. Вернитесь в него и повторите запрос.",
              "WINDOW_VIEW_UNAVAILABLE",
            ),
          ),
        timeout,
      );
      this.pending.set(id, {
        viewId,
        action,
        active,
        expiresAt: Date.now() + timeout,
        finish,
      });
      try {
        this.publish(
          viewId,
          id,
          action.kind !== "list" ? action.turnId : undefined,
        );
      } catch (error) {
        finish(undefined, error as Error);
      }
    });
  }
  private get(viewId: string, id: string) {
    const entry = this.pending.get(id);
    if (
      entry?.viewId !== viewId ||
      !entry.active() ||
      entry.expiresAt <= Date.now()
    )
      throw problem(404, "Запрос к окну уже завершён.", "WINDOW_REQUEST_GONE");
    return entry;
  }
  action(viewId: string, id: string) {
    const { action, expiresAt } = this.get(viewId, id);
    return { ...action, remainingMs: expiresAt - Date.now() };
  }
  reply(viewId: string, id: string, body: unknown) {
    const entry = this.get(viewId, id);
    const result = replySchema.parse(body);
    if ("error" in result)
      entry.finish(
        undefined,
        problem(409, result.error, "WINDOW_TARGET_UNAVAILABLE"),
      );
    else {
      if (!matchesAction(entry.action, result))
        throw problem(400, "Ответ не соответствует запросу к окну.");
      entry.finish(result);
    }
  }
}
