import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import type { AgentModelSettings } from "../../shared/agents.js";
import type { AgentAdapterOptions } from "./adapter.js";
import { buildAgentCommand } from "./command.js";
import { AgentTransport } from "./transport.js";
import { createTurnMcpBridge, type TurnMcpBridge } from "./turn-mcp-bridge.js";

type Exit = Awaited<AgentTransport["closed"]>;
type State = {
  sessionId: string;
  model?: string;
  sessionPath?: string;
  claudeTotals?: unknown;
  codexTotals?: import("../../shared/agent-context.js").AgentTokenDetails;
  localContextSummary?: boolean;
};

// One parser per pipe, replaceable turn callbacks. Keeping old promise handlers
// here would also retain every turn's messages, attachments and permissions.
export class ProviderChannel {
  private onMessage?: (message: any) => void;
  private onError?: (error: Error) => void;
  onExit?: (exit: Exit) => void;
  onIdleExit?: () => void;
  stderr = "";
  nextId = 1;
  constructor(readonly io: AgentTransport) {
    io.child.stderr.setEncoding("utf8");
    io.child.stderr.on("data", (chunk) => {
      this.stderr = (this.stderr + chunk).slice(-8192);
    });
    io.json(
      (message) => {
        if (this.onMessage) this.onMessage(message);
        else if (
          message.id !== undefined ||
          message.type === "result" ||
          message.type === "control_request" ||
          message.method === "turn/started" ||
          // A child can wake after the parent result. Its process must not
          // receive a later turn's MCP credential.
          message.parent_tool_use_id ||
          message.agent_id ||
          message.subtype === "task_started" ||
          message.subtype === "task_progress" ||
          message.subtype === "task_notification" ||
          message.params?.thread?.source?.subAgent ||
          message.params?.item?.type === "collabAgentToolCall" ||
          message.params?.item?.type === "subAgentActivity" ||
          (message.method === "thread/status/changed" && message.params?.status?.type === "active")
        )
          this.onIdleExit?.();
      },
      (error) => {
        if (this.onError) this.onError(error);
        else this.onIdleExit?.();
      },
    );
    void io.closed.then((exit) => {
      if (this.onExit) this.onExit(exit);
      else this.onIdleExit?.();
    });
  }
  get alive() {
    return (
      this.io.child.exitCode === null &&
      this.io.child.signalCode === null &&
      this.io.child.stdin.writable &&
      !this.io.child.stdout.destroyed
    );
  }
  json(onMessage: (message: any) => void, onError: (error: Error) => void) {
    this.onMessage = onMessage;
    this.onError = onError;
  }
  detach() {
    this.onMessage = this.onError = this.onExit = this.onIdleExit = undefined;
    this.stderr = "";
  }
  send(data: unknown) {
    this.io.send(data);
  }
  stop(signal?: NodeJS.Signals) {
    return this.io.stop(signal);
  }
}

export interface SessionLease {
  bridge: TurnMcpBridge;
  previous?: State & {
    channel: ProviderChannel;
    resolved?: AgentModelSettings;
  };
  resolved?: AgentModelSettings;
  release(channel: ProviderChannel, state: State): boolean;
  discard(): void;
}

type Idle = State & {
  key: string;
  resolved?: AgentModelSettings;
  channel: ProviderChannel;
  bridge: TurnMcpBridge;
  timer: NodeJS.Timeout;
};

export function supportsLiveSession(options: AgentAdapterOptions) {
  if (!options.sessions || options.compact || options.workerMode) return false;
  const built = buildAgentCommand(options.provider, options.command);
  // A wrapper may speak a one-shot protocol or switch identities between turns.
  return (
    basename(built.executable) === options.provider &&
    !built.prefixArgs.length &&
    !built.args.some((a) => a === "--settings" || a.startsWith("--settings="))
  );
}

async function sessionKey(
  options: AgentAdapterOptions,
  compatibilityKey?: string,
) {
  if (!compatibilityKey || !supportsLiveSession(options)) return;
  const built = buildAgentCommand(options.provider, options.command);
  const env = { ...process.env, ...built.env };
  const home = env.HOME || homedir();
  const codex = env.CODEX_HOME || join(home, ".codex");
  const claude = env.CLAUDE_CONFIG_DIR || join(home, ".claude");
  const files =
    options.provider === "codex"
      ? [
          join(codex, "auth.json"),
          join(codex, "config.toml"),
          ".codex/config.toml",
        ]
      : [
          join(claude, "settings.json"),
          join(claude, ".credentials.json"),
          ".mcp.json",
        ];
  const stamps = await Promise.all(
    files.map(async (file) => {
      try {
        const s = await stat(resolve(options.cwd, file), { bigint: true });
        return [s.dev, s.ino, s.ctimeNs, s.mtimeNs, s.size].map(String);
      } catch (error) {
        return (error as NodeJS.ErrnoException).code;
      }
    }),
  );
  const review = options.assertClaudeProjectTrusted?.();
  return createHash("sha256")
    .update(
      JSON.stringify([
        compatibilityKey,
        stamps,
        review?.revision,
        options.allowClaudeHooks,
        options.nativeReads,
        options.permissionMode ?? "manual",
        options.modelSettings,
        options.model,
        options.reasoningEffort,
        options.mcpSettings,
        options.mcp.url,
      ]),
    )
    .digest("hex");
}

// Per project manager, never shared across chats, worktrees, workers or providers.
export class LiveAgentSessions {
  private idle = new Map<string, Idle>();
  private closing = false;
  constructor(
    private idleMs = 120_000,
    private limit = 3,
  ) {}

  async drop(chatId: string) {
    const old = this.idle.get(chatId);
    if (!old) return;
    this.idle.delete(chatId);
    clearTimeout(old.timer);
    old.channel.detach();
    old.bridge.close();
    await old.channel.stop();
  }

  async take(
    chatId: string,
    options: AgentAdapterOptions,
    compatibilityKey?: string,
  ): Promise<SessionLease | undefined> {
    const key = await sessionKey(options, compatibilityKey);
    const old = this.idle.get(chatId);
    let previous: Idle | undefined;
    if (
      key &&
      old?.key === key &&
      old.sessionId === options.resumeSessionId &&
      old.channel.alive &&
      old.bridge.connected
    ) {
      clearTimeout(old.timer);
      this.idle.delete(chatId);
      old.channel.detach();
      previous = old;
    } else await this.drop(chatId);
    if (this.closing) throw new Error("Сессия агента закрыта");
    // Even a one-shot wrapper can spawn native commands. Keep the MCP
    // credential in Miracle, out of the provider's inherited environment.
    const bridge = previous?.bridge ?? await createTurnMcpBridge({
      allowReaders: options.nativeReads && options.provider === "codex",
    });
    bridge.bind(options.mcp);
    const lease: SessionLease = {
      previous,
      bridge,
      discard: () => {
        bridge.close();
        if (previous) void previous.channel.stop().catch(() => {});
      },
      release: (channel, state) => {
        if (!key || this.closing || !channel.alive || !bridge.connected) return false;
        bridge.unbind();
        channel.detach();
        const evict = () => {
          if (this.idle.get(chatId)?.channel === channel)
            void this.drop(chatId).catch(() => {});
        };
        channel.onIdleExit = evict;
        const timer = setTimeout(evict, this.idleMs);
        timer.unref();
        if (this.idle.size >= this.limit)
          void this.drop(this.idle.keys().next().value!).catch(() => {});
        this.idle.set(chatId, {
          ...state,
          key,
          channel,
          bridge,
          timer,
          resolved: lease.resolved,
        });
        return true;
      },
    };
    return lease;
  }

  async close() {
    this.closing = true;
    await Promise.all([...this.idle.keys()].map((id) => this.drop(id)));
  }
}
