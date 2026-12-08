import { z } from "zod";
import { agentFocusTargetSchema } from "../../shared/agent-windows.js";
import type { AgentMessage, AgentTurn } from "../../shared/agents.js";
import type {
  AgentWalkthrough,
  AgentWalkthroughStep,
} from "../../shared/agent-walkthrough.js";
import { ProjectStore, problem } from "../project-store.js";

export const walkthroughInput = z.strictObject({
  messageId: z.uuid().optional(),
  steps: z
    .array(
      z.strictObject({
        target: agentFocusTargetSchema,
        text: z.string().trim().min(1).max(4000),
      }),
    )
    .min(1)
    .max(24),
});

const actionInput = z.strictObject({
  viewId: z.uuid(),
  revision: z.number().int().nonnegative(),
  action: z.enum(["next", "stop", "resume"]),
});

const selectMessage =
  "SELECT id,chat_id AS chatId,turn_id AS turnId,role,content,created_at AS createdAt,details_json FROM agent_messages WHERE role='walkthrough' AND ";
const isOpen = "json_extract(details_json,'$.walkthrough.status')='active'";

export class Walkthroughs {
  constructor(private store: ProjectStore) {}

  private find(where: string, args: string[]): AgentMessage | undefined {
    const row = this.store.db.query(selectMessage + where, args).rows[0];
    if (!row) return;
    const { details_json, ...message } = row;
    return { ...message, details: JSON.parse(details_json) } as AgentMessage;
  }

  hasActive(viewId: string | undefined, chatId: string) {
    return Boolean(
      viewId &&
      this.store.db.query(
        `SELECT 1 FROM agent_messages WHERE chat_id=?1 AND role='walkthrough' AND ${isOpen} AND json_extract(details_json,'$.walkthrough.viewId')=?2 LIMIT 1`,
        [chatId, viewId],
      ).rows.length,
    );
  }

  checkStart(
    turn: AgentTurn,
    sourceMessageId: string,
    steps: AgentWalkthroughStep[],
  ) {
    const previous = this.find(
      "chat_id=?1 AND turn_id=?2 AND json_extract(details_json,'$.walkthroughSourceMessageId')=?3",
      [turn.chatId, turn.id, sourceMessageId],
    );
    if (previous) {
      if (
        JSON.stringify(previous.details!.walkthrough!.steps) ===
        JSON.stringify(steps)
      )
        return this.receipt(previous);
      throw problem(
        409,
        "В этом запросе уже создан показ",
        "WALKTHROUGH_EXISTS",
      );
    }
    if (this.find("chat_id=?1 AND " + isOpen, [turn.chatId]))
      throw problem(
        409,
        "Сначала завершите текущий показ в чате",
        "WALKTHROUGH_ACTIVE",
      );
  }

  start(
    turn: AgentTurn,
    sourceMessageId: string,
    viewId: string,
    steps: AgentWalkthroughStep[],
  ) {
    // Two tool calls may have validated their targets in parallel.
    const previous = this.checkStart(turn, sourceMessageId, steps);
    if (previous) return previous;
    const walkthrough: AgentWalkthrough = {
      steps,
      index: 0,
      revision: 0,
      status: "active",
      viewId,
    };
    return this.receipt(
      this.store.message(turn.chatId, turn.id, "walkthrough", steps[0].text, {
        walkthrough,
        walkthroughSourceMessageId: sourceMessageId,
      }),
    );
  }

  private receipt(message: AgentMessage) {
    const { index, status, steps } = message.details!.walkthrough!;
    return { messageId: message.id, index, stepCount: steps.length, status };
  }

  private save(message: AgentMessage, walkthrough: AgentWalkthrough) {
    const content = walkthrough.steps[walkthrough.index].text;
    const details = {
      ...message.details,
      walkthrough: { ...walkthrough, revision: walkthrough.revision + 1 },
    };
    this.store.db.query(
      "UPDATE agent_messages SET content=?2,details_json=?3 WHERE id=?1",
      [message.id, content, JSON.stringify(details)],
    );
    const updated = { ...message, content, details };
    this.store.publish("agent.event", message.chatId, updated);
    return updated;
  }

  interact(chatId: string, messageId: string, input: unknown) {
    const { viewId, action, revision } = actionInput.parse(input);
    const message = this.find("chat_id=?1 AND id=?2", [chatId, messageId]);
    if (!message)
      throw problem(404, "Показ не найден", "WALKTHROUGH_NOT_FOUND");
    const walkthrough = message.details!.walkthrough!;
    // Clicks from two tabs or a retried request must never skip a step.
    if (walkthrough.status !== "active" || walkthrough.revision !== revision)
      return message;
    if (action === "resume")
      return walkthrough.viewId === viewId
        ? message
        : this.save(message, { ...walkthrough, viewId });
    if (walkthrough.viewId !== viewId)
      throw problem(
        409,
        "Сначала откройте показ в этом окне",
        "WALKTHROUGH_OTHER_VIEW",
      );
    if (action === "stop")
      return this.save(message, { ...walkthrough, status: "stopped" });
    if (walkthrough.index + 1 === walkthrough.steps.length)
      return this.save(message, { ...walkthrough, status: "completed" });
    return this.save(message, { ...walkthrough, index: walkthrough.index + 1 });
  }

  stopTurn(chatId: string, turnId: string) {
    const message = this.find("chat_id=?1 AND turn_id=?2 AND " + isOpen, [
      chatId,
      turnId,
    ]);
    if (message)
      this.save(message, {
        ...message.details!.walkthrough!,
        status: "stopped",
      });
  }
}
