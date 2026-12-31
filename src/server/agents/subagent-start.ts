import type { AgentSubagent } from "../../shared/agent-interactions.js";

// CLI-native children share their parent's transport. Only the launch phase
// is bounded here. A running tool may legitimately take much longer.
export const subagentStartTimeout = 60_000;

export class SubagentStarts {
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private ambiguous = false;

  constructor(
    private readonly timeout: (id: string) => void,
    private readonly canContinue?: () => boolean,
  ) {}

  begin(id: string) {
    if (!id || this.timers.has(id)) return;
    this.timers.set(id, setTimeout(() => {
      this.timers.delete(id);
      // A question or permission dialog can delay dispatch.
      if (this.canContinue?.() === false) this.begin(id);
      else this.timeout(id);
    }, subagentStartTimeout));
  }

  end(id: string) {
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
  }

  // An unidentifiable launch cannot be paired with a subsequent completion.
  untracked() {
    this.ambiguous = true;
  }

  // Check before close() clears the timers. A pending launch may not have
  // a thread/task ID yet. Failed or interrupted work can still emit events.
  canReuse(children: ReadonlyMap<string, AgentSubagent>) {
    if (this.ambiguous || this.timers.size) return false;
    for (const { status } of children.values())
      if (status !== "completed" && status !== "closed") return false;
    return true;
  }

  close() {
    for (const id of this.timers.keys()) this.end(id);
  }
}
