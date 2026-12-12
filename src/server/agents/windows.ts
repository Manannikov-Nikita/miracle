import type { AgentObjectLink } from "../../shared/agent-object-link.js";
import type { AgentPanel } from "../../shared/agent-windows.js";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  agentWindowSchema,
  agentNodeObservation,
  type AgentNodeObservation,
  focusTargetError,
  type AgentFocusTarget,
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
  | { kind: "inspect"; id: string; nodeIds: string[]; turnId: string }
  | { kind: "open"; target: AgentObjectLink; turnId: string }
  | { kind: "panel"; target: AgentPanel; turnId: string }
  | { kind: "focus"; target: AgentFocusTarget; turnId: string };
type Result =
  | { windows: AgentWindow[] }
  | { focused: true }
  | { nodes: AgentNodeObservation[] };
const replySchema = z.union([
  z.strictObject({ nodes: z.array(agentNodeObservation).min(1).max(4) }),
  z.object({ windows: z.array(agentWindowSchema).max(10000) }),
  z.object({ focused: z.literal(true) }),
  z.object({ error: z.string().min(1).max(1000) }),
]);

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
  ) {
    const result = await this.request(
      viewId,
      { kind: "inspect", id, nodeIds, turnId },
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
    action: Extract<Action, { kind: "open" | "panel" }>,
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
        this.timeout,
      );
      this.pending.set(id, {
        viewId,
        action,
        active,
        expiresAt: Date.now() + this.timeout,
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
      const { action } = entry;
      const matches =
        action.kind === "list"
          ? "windows" in result
          : action.kind === "inspect"
            ? "nodes" in result &&
              result.nodes.length === action.nodeIds.length &&
              result.nodes.every((node, i) => node.nodeId === action.nodeIds[i])
            : "focused" in result;
      if (!matches)
        throw problem(400, "Ответ не соответствует запросу к окну.");
      entry.finish(result);
    }
  }
}
