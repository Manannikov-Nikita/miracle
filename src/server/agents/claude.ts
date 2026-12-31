import { ProviderChannel } from "./live-sessions.js";
import { SubagentStarts } from "./subagent-start.js";
import { SubagentStops } from "./subagent-stop.js";
import { claudeMcpOverrides, profileMcpSecrets } from "./mcp-launch.js";
import { NativeBackgroundJobs } from "./background-work.js";
import type { AgentAdapterOptions, AgentProcess } from "./adapter.js";
import { randomUUID } from "node:crypto";
import { claudeChatArgs, claudePermissionMode } from "../../shared/agent-launch.js";
import type { AgentSubagent } from "../../shared/agent-interactions.js";
import type { AgentProviderImage } from "./images.js";
import type { AgentContextUsage } from "../../shared/agent-context.js";
import {
  claudeContextReport,
  claudeContextUsage,
  claudeContextWindow,
  contextModel,
} from "./provider-context.js";
import { estimateContextText } from "./context-tokenizer.js";
import {
  buildAgentCommand,
  childAgentEnvironment,
  effectiveAgentEnvironment,
} from "./command.js";
import {
  AgentTransport,
  agentError,
  sanitizeAgentText,
  sanitizeAgentEvent,
} from "./transport.js";

interface RootRequest {
  id?: string;
  streaming: boolean;
  initial: Record<string, unknown>;
  corrections: Record<string, unknown>;
  usage?: AgentContextUsage;
}

const inputFields = [
  "input_tokens",
  "cache_read_input_tokens",
  "cache_creation_input_tokens",
] as const;
const usageFields = [...inputFields, "output_tokens"] as const;

// Never include thinking blocks, image payloads or arbitrary tool data.
function toolResultText(content: unknown): string {
  if (typeof content === "string") return content;
  return Array.isArray(content)
    ? content.flatMap(part => part?.type === "text" && typeof part.text === "string"
      ? [part.text] : []).join("\n")
    : "";
}

function updateRequestUsage(
  request: RootRequest,
  raw: Record<string, unknown> | undefined,
  delta: boolean,
  model: string | undefined,
) {
  if (!raw) return;
  // The CLI replays assistant blocks with initial counters even after the
  // final stream delta. Output-only updates can also contain all-zero input.
  const positiveInput = inputFields.some((field) => {
    const value = raw[field];
    return typeof value === "number" && value > 0;
  });
  let changed = false;
  for (const field of usageFields) {
    if (raw[field] == null) continue;
    let counters = delta ? request.corrections : request.initial;
    if (!positiveInput && field !== "output_tokens") {
      if (request.usage) continue;
      // Remember an explicit zero for a later cache-only update, but don't
      // let a placeholder delta override a subsequent measured replay.
      if (delta) {
        if (raw[field] !== 0 || request.initial[field] != null) continue;
        counters = request.initial;
      }
    }
    const previous = request.corrections[field] ?? request.initial[field];
    counters[field] = raw[field];
    if ((request.corrections[field] ?? request.initial[field]) !== previous)
      changed = true;
  }
  if (changed)
    return claudeContextUsage(
      { ...request.initial, ...request.corrections },
      model,
    );
}

export function claudeHooksHint(allowClaudeHooks: boolean | undefined, detail: unknown) {
  if (allowClaudeHooks === false && typeof detail === "string" && /disableAllHooks/i.test(detail))
    return "Claude Code не смог запуститься с отключёнными хуками (disableAllHooks). Если доверяете хукам и плагинам, включите «Разрешить хуки Claude Code» в профиле агента.";
}

export function startClaudeTurn(options: AgentAdapterOptions, version = ""): AgentProcess {
  const command = buildAgentCommand("claude", options.command, {
    model: options.model,
    reasoningEffort: options.reasoningEffort,
  });
  const { lease } = options;
  const previous = lease?.previous;
  const args = [
    ...command.args,
    ...claudeChatArgs(
      options.allowClaudeHooks,
      !!options.workerMode,
      options.modelSettings?.economical,
      options.workerMode || options.mcpSettings?.exclusive ? undefined : options.mcpSettings?.disabled,
      options.nativeReads,
      options.permissionMode,
    ),
    ...claudeMcpOverrides(options.mcp.url, options.mcpSettings, !!options.workerMode, lease?.bridge),
    ...(options.resumeSessionId ? ["--resume", options.resumeSessionId] : []),
  ];
  const env = {
    ...childAgentEnvironment(process.env, command.env),
    ...(!lease && { MIRACLE_AGENT_MCP_TOKEN: options.mcp.token }),
  };
  options.assertClaudeProjectTrusted?.();
  const transport = previous?.channel ?? new ProviderChannel(new AgentTransport(command.executable, args, options.cwd, env));
  const secrets = [
    options.mcp.token,
    ...profileMcpSecrets(options.mcpSettings, effectiveAgentEnvironment(command, env)),
    ...Object.entries(command.env)
      .filter(([key]) => /TOKEN|KEY|PASSWORD|SECRET/i.test(key))
      .map(([, value]) => value),
  ];
  const clean = (s: string) => sanitizeAgentText(s, secrets);
  const emit = (event: Parameters<AgentAdapterOptions["onEvent"]>[0]) =>
    options.onEvent(sanitizeAgentEvent(event, secrets));
  let textEmitted = false;
  const background = new NativeBackgroundJobs();
  // Claude automatically starts another model turn on task_notification while stdin is open.
  // A read/poll identifies work whose result the model is actively collecting.
  const shellTasks = new Map<string, { output?: string; polled: boolean }>();
  let notificationQueued = false;
  let sessionId: string | undefined,
    settled = false,
    cancelled = false,
    reusable = false,
    resultSeen = false,
    resultError: Error | undefined;
  const partialMessages = new Set<string>();
  let currentMessage = "initial";
  let lastMessageId: string | undefined;
  const emitText = (text: string, messageId: string) => {
    if (lastMessageId !== messageId) {
      lastMessageId = messageId;
      emit({ type: "message", text, messageStart: true });
    } else emit({ type: "message", text });
  };
  let currentModel: string | undefined;
  let contextUsage: AgentContextUsage | undefined;
  let knownContext = options.resumedClaudeContext;
  let unconfirmedReport: AgentContextUsage | undefined;
  let rootRequest: RootRequest | undefined;
  let contextRequestId: string | undefined;
  let contextTimeout: NodeJS.Timeout | undefined;
  let liveContextTimer: NodeJS.Timeout | undefined;
  let liveContextRequestId: string | undefined;
  let localContextSummary = previous?.localContextSummary ?? false;
  let claudeTotals: unknown;
  const tools = new Map<
    string,
    { name: string; input: unknown; completed: boolean }
  >();
  const subagents = new Map<string, AgentSubagent>();
  const stops = new SubagentStops();
  // Only advertise stop_task on a known stream-json CLI with correlated replies.
  const supportsStop = Number(/^2\.1\.(\d+) \(Claude Code\)$/u.exec(version)?.[1]) >= 163;
  const stopReplies = new Map<string, (accepted: boolean) => void>();
  function stopTask(taskId: string) {
    return new Promise<void>((resolve, reject) => {
      const requestId = randomUUID();
      const timer = setTimeout(() => reply(false), 10_000);
      function reply(accepted: boolean) {
        clearTimeout(timer);
        stopReplies.delete(requestId);
        if (accepted) resolve();
        else reject(agentError("Claude не подтвердил остановку помощника"));
      }
      stopReplies.set(requestId, reply);
      transport.send({
        type: "control_request",
        request_id: requestId,
        request: { subtype: "stop_task", task_id: taskId },
      });
    });
  }
  function updateSubagent(subagent: AgentSubagent) {
    subagents.set(subagent.id, subagent);
    emit({ type: "subagent", subagent: stops.describe(subagent) });
  }
  const taskTools = new Map<string, string>();
  const initialInputId = randomUUID();
  let supportsInputReceipts = false;
  let capabilitiesKnown!: () => void;
  let failCapabilities!: (error: Error) => void;
  const inputCapabilities = new Promise<void>((resolve, reject) => {
    capabilitiesKnown = resolve;
    failCapabilities = reject;
  });
  void inputCapabilities.catch(() => {});
  let ready!: () => void;
  let failReady!: (error: Error) => void;
  const initialized = new Promise<void>((resolve, reject) => {
    ready = resolve;
    failReady = reject;
  });
  void initialized.catch(() => {});
  const pendingInputs = new Map<
    string,
    { resolve: () => void; reject: (error: Error) => void }
  >();
  let compacted = false;
  let compactTimer: ReturnType<typeof setTimeout> | undefined;
  const starts = new SubagentStarts(() => {
    finish(agentError("Саб-агент не запустился за 60 секунд. Повторите задачу.", "AGENT_SUBAGENT_TIMEOUT"));
  }, options.canContinue);
  let finish!: (error?: Error) => void;
  const completion = new Promise<{ sessionId?: string }>((resolve, reject) => {
    finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(compactTimer);
      const childrenDone = starts.canReuse(subagents) &&
        [...tools].every(([id, tool]) =>
          (tool.name !== "Agent" && tool.name !== "Task") || taskTools.has(id));
      starts.close();
      if (options.compact && !compacted && !error) error = agentError("Claude не подтвердил сжатие контекста");
      clearTimeout(contextTimeout);
      clearTimeout(liveContextTimer);
      const ended =
        error ||
        agentError(
          "CLI завершился без подтверждения доставки сообщения",
          "AGENT_STEER_UNCONFIRMED",
        );
      failReady(ended);
      failCapabilities(ended);
      for (const pending of pendingInputs.values()) pending.reject(ended);
      pendingInputs.clear();
      const pendingStop = stopReplies.size > 0;
      for (const reply of stopReplies.values()) reply(false);
      if (!error && reusable && !pendingStop && sessionId && childrenDone && !shellTasks.size &&
          options.canContinue?.() !== false &&
          lease?.release(transport, { sessionId, claudeTotals, localContextSummary })) {
        resolve({ sessionId });
        return;
      }
      lease?.bridge.close();
      void transport
        .stop(cancelled ? "SIGINT" : "SIGTERM")
        .then(() => (error ? reject(error) : resolve({ sessionId })), reject);
    };
  });
  function providerError(text: string) {
    const hint = claudeHooksHint(options.allowClaudeHooks, text);
    if (hint) return agentError(hint);
    const unavailable =
      options.resumeSessionId &&
      /no (conversation|session) found|(?:session|conversation).*(?:not found|does not exist)/i.test(
        text,
      );
    return agentError(
      unavailable ? "The saved Claude session is unavailable" : clean(text),
      unavailable ? "AGENT_SESSION_UNAVAILABLE" : undefined,
    );
  }
  const onProtocolError = (error: Error) =>
    finish(contextRequestId ? undefined : error);
  function requestContextSummary() {
    const id = randomUUID();
    transport.send({
      type: "control_request",
      request_id: id,
      request: { subtype: "get_context_usage", detail: "summary" },
    });
    return id;
  }
  function scheduleLiveContextSummary() {
    clearTimeout(liveContextTimer);
    liveContextRequestId = undefined;
    unconfirmedReport = undefined;
    if (!localContextSummary || options.workerMode) return;
    // Short turns only need the final report. Long turns get one local probe
    // per active model while the stream and steering continue normally.
    liveContextTimer = setTimeout(() => {
      if (!knownContext?.contextWindow || knownContext.model !== currentModel)
        liveContextRequestId = requestContextSummary();
    }, 200);
  }
  function applyReportedWindow(model: string, contextWindow: number) {
    knownContext = { model, contextWindow };
    if (
      contextUsage?.model === model &&
      contextUsage.contextWindow !== contextWindow
    ) {
      contextUsage = { ...contextUsage, contextWindow };
      emit({ type: "context-usage", usage: contextUsage, refresh: true });
    }
  }
  transport.json((message) => {
    if (settled) return;
    const isChild = !!(message.parent_tool_use_id || message.agent_id);
    if (message.type === "control_response") {
      const response = message.response;
      if (isChild || !response?.request_id) return;
      const stopReply = stopReplies.get(response.request_id);
      if (stopReply) return stopReply(response.subtype === "success");
      const final = response.request_id === contextRequestId;
      if (!final && response.request_id !== liveContextRequestId) return;
      liveContextRequestId = undefined;
      const report =
        response.subtype === "success" &&
        claudeContextReport(response.response, rootRequest?.usage);
      if (
        report &&
        !final &&
        !rootRequest &&
        report.model &&
        currentModel &&
        report.model !== currentModel
      ) {
        // Init can announce an alias. Keep the report until the first root
        // message identifies the effective model.
        unconfirmedReport = report;
      } else if (
        report &&
        (final || !currentModel || report.model === currentModel)
      ) {
        if (report.usedTokens > 0 && (final || !contextUsage)) {
          contextUsage = report;
          if (report.model)
            knownContext = {
              model: report.model,
              contextWindow: report.contextWindow,
            };
          emit({ type: "context-usage", usage: report });
        } else if (report.model && report.contextWindow) {
          // A live report can arrive after a newer stream sample. Only its
          // capacity is timeless for the same model.
          applyReportedWindow(report.model, report.contextWindow);
        }
      }
      if (final) finish();
      return;
    }
    if (contextRequestId) {
      // The parent has already returned its result. Don't let late work
      // during the optional summary request leak into the next input.
      if (isChild || message.task_id || message.type === "assistant" || message.type === "result")
        reusable = false;
      return;
    }
    if (!isChild && message.type === "system" && message.subtype === "init") {
      // Some providers ignore unsupported modes or restore a previous one.
      // Never continue a session under a different reported policy.
      const actual = message.permissionMode === "manual" ? "default" : message.permissionMode;
      if (typeof actual === "string" && actual !== claudePermissionMode(options.permissionMode)) {
        finish(agentError(
          "Claude Code не применил выбранный режим разрешений. Проверьте поддержку режима в CLI, модели и настройках организации.",
          "AGENT_PERMISSION_MODE_UNAVAILABLE",
        ));
        return;
      }
      notificationQueued = false;
      currentModel = contextModel(message.model) ?? currentModel;
      const version =
        typeof message.claude_code_version === "string" &&
        /^(\d+)\.(\d+)\.(\d+)(?:$|[-+])/.exec(message.claude_code_version);
      if (version) {
        const [, major, minor, patch] = version.map(Number);
        // Earlier CLIs may perform network token counts when they ignore detail:summary.
        localContextSummary =
          major > 2 ||
          (major === 2 && (minor > 1 || (minor === 1 && patch >= 257)));
        if (!liveContextTimer) scheduleLiveContextSummary();
      }
      ready();
      options.onReady?.();
    }
    if (
      !isChild &&
      typeof message.session_id === "string" &&
      message.session_id !== sessionId
    ) {
      const expected = sessionId ?? options.resumeSessionId;
      if (expected && message.session_id !== expected) {
        knownContext = undefined;
        contextUsage = undefined;
        rootRequest = undefined;
        scheduleLiveContextSummary();
      }
      sessionId = message.session_id;
      emit({ type: "session", sessionId: message.session_id });
    }
    if (!isChild) {
      const answeredIds = Array.isArray(message.user_message_uuids)
        ? message.user_message_uuids
        : [message.user_message_uuid];
      if (answeredIds.includes(initialInputId)) supportsInputReceipts = true;
      if (
        message.type === "assistant" ||
        (message.type === "stream_event" && message.event?.type !== "ping")
      )
        capabilitiesKnown();
      for (const id of answeredIds) {
        const pending = pendingInputs.get(id);
        if (pending) {
          pendingInputs.delete(id);
          pending.resolve();
        }
      }
    }
    if (message.type === "system" && message.subtype === "task_started" &&
        ["local_agent", "remote_agent"].includes(message.task_type) &&
        (message.ambient === true || typeof message.task_id !== "string" || !message.task_id.trim()))
      starts.untracked();
    if (
      message.type === "system" &&
      typeof message.task_id === "string" &&
      message.ambient !== true
    ) {
      if (
        !isChild &&
        message.subtype === "task_started" &&
        message.task_type === "local_bash"
      ) {
        background.update(message.task_id, true);
        if (!shellTasks.has(message.task_id))
          shellTasks.set(message.task_id, { polled: false });
      }
      if (!isChild && message.subtype === "task_notification") {
        if (shellTasks.get(message.task_id)?.polled) notificationQueued = true;
        shellTasks.delete(message.task_id);
        background.update(message.task_id, false);
      }
      const previous = subagents.get(message.task_id);
      if (
        message.subtype === "task_started" &&
        ["local_agent", "remote_agent"].includes(message.task_type)
      ) {
        const subagent: AgentSubagent = {
          id: message.task_id,
          task: String(message.description || "").slice(0, 10000),
          model: contextModel(message.model),
          effort: contextModel(message.effort),
          status: "running",
          ...(message.parent_task_id
            ? { parentId: message.parent_task_id }
            : {}),
        };
        if (supportsStop && subagent.id !== sessionId && !shellTasks.has(subagent.id))
          stops.start(subagent.id, () => stopTask(subagent.id));
        if (message.tool_use_id) {
          starts.end(message.tool_use_id);
          taskTools.set(message.tool_use_id, subagent.id);
        }
        updateSubagent(subagent);
      } else if (
        previous &&
        ["task_progress", "task_notification", "task_updated"].includes(
          message.subtype,
        )
      ) {
        const states: Record<string, AgentSubagent["status"]> = {
          running: "running",
          waiting: "waiting",
          completed: "completed",
          failed: "failed",
          killed: "cancelled",
          stopped: "cancelled",
        };
        const subagent: AgentSubagent = {
          ...previous,
          status: states[message.status] || (message.subtype === "task_progress"
            ? "running" : message.status ? "unknown" : previous.status),
          ...(message.summary || message.description
            ? {
                message: String(message.summary || message.description).slice(
                  0,
                  10000,
                ),
              }
            : {}),
        };
        updateSubagent(subagent);
      }
    }
    // Child messages are observable activity only. They never belong to the root transcript.
    if (message.parent_tool_use_id) starts.end(message.parent_tool_use_id);
    if (isChild) {
      const owner = subagents.get(message.agent_id) ?? subagents.get(message.task_id) ??
        subagents.get(taskTools.get(message.parent_tool_use_id) ?? "");
      const model = message.type === "assistant" && contextModel(message.message?.model);
      if (owner && model && owner.model !== model) updateSubagent({ ...owner, model });
      if (!owner || (message.subtype === "task_started" && message.task_type === "local_bash") ||
          (owner.status === "completed" && message.type === "assistant")) starts.untracked();
      options.meter?.child("claude");
      return;
    }
    if (message.type === "system" && message.subtype === "compact_boundary") {
      contextUsage = undefined;
      rootRequest = undefined;
      scheduleLiveContextSummary();
      compacted = true;
      emit({ type: "context-compacted" });
    }
    const streamEvent =
      message.type === "stream_event" ? message.event : undefined;
    const rootMessage =
      message.type === "assistant"
        ? message.message
        : streamEvent?.type === "message_start"
          ? streamEvent.message
          : undefined;
    const isStart = streamEvent?.type === "message_start";
    const isDelta = streamEvent?.type === "message_delta";
    const synthetic = rootMessage?.model === "<synthetic>";
    if (
      rootRequest &&
      (streamEvent?.type === "message_stop" || (synthetic && isStart))
    )
      rootRequest.streaming = false;
    if ((rootMessage && !synthetic) || (isDelta && rootRequest?.streaming)) {
      let modelChanged = false;
      let confirmedReport: AgentContextUsage | undefined;
      if (rootMessage) {
        const id = contextModel(rootMessage.id);
        const explicitModel = contextModel(rootMessage.model);
        const model = explicitModel ?? currentModel;
        if (explicitModel && unconfirmedReport) {
          if (unconfirmedReport.model === explicitModel)
            confirmedReport = unconfirmedReport;
          else scheduleLiveContextSummary();
          unconfirmedReport = undefined;
        }
        const previousModel =
          contextUsage?.model ??
          knownContext?.model ??
          (rootRequest && currentModel);
        modelChanged = !!(
          previousModel &&
          explicitModel &&
          previousModel !== explicitModel
        );
        if (modelChanged) {
          contextUsage = undefined;
          knownContext = undefined;
          scheduleLiveContextSummary();
        }
        if (confirmedReport && explicitModel)
          knownContext = {
            model: explicitModel,
            contextWindow: confirmedReport.contextWindow,
          };
        if (
          !rootRequest ||
          !id ||
          rootRequest.id !== id ||
          model !== currentModel
        ) {
          rootRequest = { id, streaming: false, initial: {}, corrections: {} };
        }
        currentModel = model;
        if (isStart) rootRequest.streaming = true;
      }
      if (rootRequest) {
        const usage = updateRequestUsage(
          rootRequest,
          isDelta ? streamEvent.usage : rootMessage.usage,
          isDelta,
          currentModel,
        );
        if (usage) {
          if (
            knownContext?.contextWindow &&
            knownContext.model === currentModel
          )
            usage.contextWindow = knownContext.contextWindow;
          emit({
            type: "context-usage",
            usage,
            ...(rootRequest.usage ? { refresh: true } : {}),
          });
          contextUsage = usage;
          rootRequest.usage = usage;
          options.meter?.claudeRequest(rootRequest.id, currentModel && clean(currentModel), usage.tokenDetails);
        } else if (confirmedReport?.usedTokens && !contextUsage) {
          contextUsage = confirmedReport;
          emit({ type: "context-usage", usage: confirmedReport });
        } else if (modelChanged) {
          emit({ type: "context-invalidated" });
        }
      }
    }
    if (message.type === "user" && Array.isArray(message.message?.content)) {
      for (const block of message.message.content) {
        if (!block || typeof block !== "object") continue;
        const tool = tools.get(block.tool_use_id);
        if (block.type === "tool_result" && tool && !tool.completed) {
          tool.completed = true;
          starts.end(block.tool_use_id);
          if (tool.name === "Bash") {
            const result = message.tool_use_result;
            const task = shellTasks.get(result?.backgroundTaskId);
            if (task && typeof result.backgroundOutputPath === "string")
              task.output = result.backgroundOutputPath;
          }
          const text = toolResultText(block.content);
          const result = clean(text).slice(0, 4000);
          emit({
            type: "action",
            text: tool.name,
            details: {
              id: block.tool_use_id,
              type: "toolUse",
              phase: "completed",
              status: block.is_error === true ? "failed" : "completed",
              isError: block.is_error === true,
              ...(text
                ? { contextResultTokens: estimateContextText(text) }
                : {}),
              ...(result ? { result } : {}),
            },
          });
        }
        const id = taskTools.get(block.tool_use_id);
        const previous = id ? subagents.get(id) : undefined;
        if (
          block.type === "tool_result" &&
          previous && previous.status !== "cancelled" &&
          (block.is_error === true ||
            message.tool_use_result?.status === "completed")
        ) {
          const answer = !block.is_error &&
            (toolResultText(message.tool_use_result?.content) || toolResultText(block.content)).slice(0, 10000);
          updateSubagent({
            ...previous,
            status: block.is_error ? "failed" : "completed",
            ...(answer && { message: answer }),
          });
        }
      }
    }
    if (message.type === "stream_event") {
      const event = message.event;
      if (event?.type === "message_start")
        currentMessage = event.message?.id || currentMessage;
      if (
        event?.type === "content_block_delta" &&
        event.delta?.type === "text_delta" &&
        typeof event.delta.text === "string"
      ) {
        partialMessages.add(currentMessage);
        textEmitted = true;
        emitText(event.delta.text, currentMessage);
      }
    }
    if (
      message.type === "assistant" &&
      Array.isArray(message.message?.content)
    ) {
      const hasPartial = partialMessages.has(
        message.message.id || currentMessage,
      );
      for (const block of message.message.content) {
        if (!block || typeof block !== "object") continue;
        if (
          block.type === "text" &&
          !hasPartial &&
          typeof block.text === "string"
        ) {
          textEmitted = true;
          emitText(block.text, message.message.id || currentMessage);
        }
        if (
          block.type === "tool_use" &&
          typeof block.id === "string" &&
          block.id.length > 0 &&
          block.id.length <= 512 &&
          typeof block.name === "string" &&
          block.name.length > 0 &&
          !tools.has(block.id)
        ) {
          const name = block.name.slice(0, 512);
          if ((name === "Agent" || name === "Task") && !taskTools.has(block.id))
            starts.begin(block.id);
          if (name === "TaskOutput") {
            const task = shellTasks.get(block.input?.task_id);
            if (task) task.polled = true;
          } else if (
            name === "Read" &&
            typeof block.input?.file_path === "string"
          ) {
            for (const task of shellTasks.values())
              if (task.output === block.input.file_path) task.polled = true;
          }
          tools.set(block.id, { name, input: block.input, completed: false });
          emit({
            type: "action",
            text: name,
            details: {
              id: block.id,
              type: "toolUse",
              phase: "started",
              input: block.input,
            },
          });
        }
      }
    }
    if (
      message.type === "system" &&
      ["error", "warning", "permission_denied"].includes(message.subtype)
    )
      emit({
        type: "notice",
        text: clean(
          String(message.message || message.error || message.subtype),
        ),
      });
    if (message.type === "result") {
      resultSeen = true;
      claudeTotals = message.modelUsage;
      options.meter?.claudeResult(claudeTotals, clean, claudeContextUsage(message.usage)?.tokenDetails, previous?.claudeTotals);
      if (contextUsage) {
        // Result usage is accumulated spend; only its matching model's capacity
        // belongs with the latest root response's input measurement.
        const window = claudeContextWindow(
          message.modelUsage,
          contextUsage.model,
        );
        if (window !== undefined) {
          applyReportedWindow(contextUsage.model!, window);
        }
      }
      if (
        !textEmitted &&
        !message.is_error &&
        typeof message.result === "string"
      )
        emit({ type: "message", text: message.result, messageStart: true });
      if (message.is_error || message.subtype !== "success")
        resultError = providerError(
          (
            message.errors || [
              message.result || `Claude ended with ${message.subtype}`,
            ]
          ).join("\n"),
        );
      if (pendingInputs.size && !resultError) {
        // A queued no-stop input may become the next native turn. Preserve this process.
        if (
          typeof message.queued_turn_count === "number" &&
          message.queued_turn_count > 0
        ) {
          textEmitted = false;
          resultSeen = false;
          return;
        }
        finish(
          agentError(
            "Claude не подтвердил обработку дополнительного сообщения. Оно не отправлено повторно",
            "AGENT_STEER_UNCONFIRMED",
          ),
        );
        return;
      }
      if (
        !resultError &&
        !cancelled &&
        !options.workerMode &&
        options.canContinue?.() !== false
      ) {
        const continuation = background.takePrompt();
        if (continuation) {
          textEmitted = false;
          resultSeen = false;
          // Claude may already have queued the task notification as its next input.
          const alreadyQueued = message.queued_turn_count > 0;
          emit({
            type: "background-resumed",
            prompt: alreadyQueued ? undefined : continuation,
          });
          if (!alreadyQueued) sendUser(continuation, undefined, randomUUID());
          return;
        }
        if (
          notificationQueued ||
          [...shellTasks.values()].some((task) => task.polled)
        ) {
          textEmitted = false;
          resultSeen = false;
          emit({ type: "background-resumed" });
          return;
        }
      }
      reusable = !message.queued_turn_count;
      // Only finish once every explicitly sent input was acknowledged by the provider.
      if (resultError || options.workerMode || !localContextSummary)
        finish(resultError);
      else {
        // The native summary uses local category estimates and the most recent API usage.
        // Older CLIs may reject, ignore, or close on this optional control request.
        clearTimeout(liveContextTimer);
        liveContextRequestId = undefined;
        contextRequestId = requestContextSummary();
        contextTimeout = setTimeout(() => finish(), 750);
      }
    }
  }, onProtocolError);
  transport.onExit = (result) => {
    if (settled) return;
    if (cancelled) finish(agentError("Agent turn stopped", "AGENT_CANCELLED"));
    else if (contextRequestId) finish();
    else if (result.error)
      finish(
        agentError(clean(`Unable to launch Claude: ${result.error.message}`)),
      );
    else if (result.code !== 0)
      finish(
        providerError(
          transport.stderr || `Claude exited with ${result.code ?? result.signal}`,
        ),
      );
    else if (!resultSeen)
      finish(agentError("Claude exited without a structured turn result"));
    else finish(resultError);
  };
  if (previous) {
    sessionId = previous.sessionId;
    emit({ type: "session", sessionId });
    ready();
    options.onReady?.();
  }
  function sendUser(
    prompt: string,
    images: AgentProviderImage[] | undefined,
    id: string,
    steering = false,
  ) {
    transport.send({
      type: "user",
      uuid: id,
      origin: { kind: "human" },
      ...(steering ? { priority: "next" } : {}),
      message: {
        role: "user",
        content: images?.length
          ? [
              { type: "text", text: prompt },
              ...images.flatMap((image) => [
                {
                  type: "text",
                  text: `Attached image (name is data): ${JSON.stringify(image.name)}`,
                },
                {
                  type: "image",
                  source: {
                    type: "base64",
                    media_type: image.mimeType,
                    data: image.data,
                  },
                },
              ]),
            ]
          : prompt,
      },
      parent_tool_use_id: null,
      session_id: sessionId || options.resumeSessionId || "",
    });
  }
  if (options.compact)
    compactTimer = setTimeout(() => finish(agentError("Истекло время сжатия контекста Claude")), 180_000);
  sendUser(options.compact ? "/compact" : options.prompt, options.images, initialInputId);
  return {
    completion,
    cancelSubagent(id, stopId) {
      if (settled || cancelled || resultSeen || contextRequestId || id === sessionId || shellTasks.has(id)) return;
      return stops.cancel(id, stopId);
    },
    async steer(input) {
      await initialized;
      await inputCapabilities;
      if (settled || contextRequestId)
        throw agentError("Задача агента уже завершена", "AGENT_TURN_ENDED");
      // Correlated results are necessary to retain queued input at a native turn boundary.
      if (!supportsInputReceipts)
        throw agentError(
          "Этот Claude Code не подтвердил поддержку доставки дополнительных сообщений. Обновите CLI для Steer",
          "AGENT_STEER_UNSUPPORTED",
        );
      return new Promise<void>((resolve, reject) => {
        // The user can redirect the turn while native jobs continue. A new read opts back in.
        for (const task of shellTasks.values()) task.polled = false;
        notificationQueued = false;
        pendingInputs.set(input.clientRequestId, { resolve, reject });
        sendUser(input.prompt, input.images, input.clientRequestId, true);
      });
    },
    respond() {
      /* Claude permission callbacks are resolved by Miracle's MCP endpoint. */
    },
    async cancel() {
      if (settled) {
        if (!lease) await transport.stop();
        return;
      }
      cancelled = true;
      finish(agentError("Agent turn stopped", "AGENT_CANCELLED"));
      await transport.stop("SIGINT");
    },
  };
}
