import { randomUUID } from "node:crypto";
import type { AgentSubagent } from "../../shared/agent-interactions.js";

export const subagentIdPattern = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,99}$/;

type Target = {
  stopId: string;
  interrupt: () => Promise<void>;
  request?: Promise<void>;
};

// One registry per provider launch. A reused thread ID alone must never let
// a stale button interrupt its next turn or a different chat's child.
export class SubagentStops {
  private readonly targets = new Map<string, Target>();

  start(id: string, interrupt: Target["interrupt"]) {
    if (!subagentIdPattern.test(id)) return;
    this.targets.set(id, { stopId: randomUUID(), interrupt });
  }

  end(id: string) {
    this.targets.delete(id);
  }

  describe(child: AgentSubagent): AgentSubagent {
    if (child.status !== "running" && child.status !== "waiting") {
      this.end(child.id);
      return child;
    }
    const target = this.targets.get(child.id);
    return target ? { ...child, stopId: target.stopId } : child;
  }

  cancel(id: string, stopId: string) {
    const target = this.targets.get(id);
    if (!target || target.stopId !== stopId) return;
    return target.request ??= target.interrupt().catch(error => {
      target.request = undefined;
      throw error;
    });
  }
}
