import type { AgentAdapterOptions, AgentProcess } from "./adapter.js";
import { randomUUID } from "node:crypto";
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
import { buildAgentCommand, childAgentEnvironment } from "./command.js";
import {
  AgentTransport,
  agentError,
  sanitizeAgentText,
  sanitizeAgentValue,
} from "./transport.js";

export function startClaudeTurn(options: AgentAdapterOptions): AgentProcess {
  const command = buildAgentCommand("claude", options.command, {
    model: options.model,
    reasoningEffort: options.reasoningEffort,
  });
  const mcp = JSON.stringify({
    mcpServers: {
      miracle: {
        type: "http",
        url: options.mcp.url,
        headers: { Authorization: "Bearer ${MIRACLE_AGENT_MCP_TOKEN}" },
      },
    },
  });
  const args = [
    ...command.args,
    ...(options.boardOnly
      ? ["--tools", "AskUserQuestion", "--strict-mcp-config"]
      : []),
    "--mcp-config",
    mcp,
    ...(options.resumeSessionId ? ["--resume", options.resumeSessionId] : []),
  ];
  const transport = new AgentTransport(command.executable, args, options.cwd, {
    ...childAgentEnvironment(process.env, command.env),
    MIRACLE_AGENT_MCP_TOKEN: options.mcp.token,
  });
  const secrets = [
    options.mcp.token,
    ...Object.entries(command.env)
      .filter(([key]) => /TOKEN|KEY|PASSWORD|SECRET/i.test(key))
      .map(([, value]) => value),
  ];
  const clean = (s: string) => sanitizeAgentText(s, secrets);
  const emit = (event: Parameters<AgentAdapterOptions["onEvent"]>[0]) =>
    options.onEvent(sanitizeAgentValue(event, secrets));
  let textEmitted = false;
  let sessionId: string | undefined,
    settled = false,
    cancelled = false,
    stderr = "",
    resultSeen = false,
    resultError: Error | undefined;
  const partialMessages = new Set<string>();
  let currentMessage = "initial";
  let lastWorkerMessage: string | undefined;
  const emitText = (text: string, messageId: string) => {
    if (options.boardOnly && lastWorkerMessage !== messageId) {
      lastWorkerMessage = messageId;
      emit({ type: "message", text, messageStart: true });
    } else emit({ type: "message", text });
  };
  let currentModel: string | undefined;
  let contextUsage: AgentContextUsage | undefined;
  let rootRequest:
    | {
        id?: string;
        streaming: boolean;
        initial: Record<string, unknown>;
        corrections: Record<string, unknown>;
      }
    | undefined;
  let contextRequestId: string | undefined;
  let contextTimeout: NodeJS.Timeout | undefined;
  let localContextSummary = false;
  const tools = new Map<
    string,
    { name: string; input: unknown; completed: boolean }
  >();
  const subagents = new Map<string, AgentSubagent>();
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
  let finish!: (error?: Error) => void;
  const completion = new Promise<{ sessionId?: string }>((resolve, reject) => {
    finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(contextTimeout);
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
      void transport
        .stop(cancelled ? "SIGINT" : "SIGTERM")
        .then(() => (error ? reject(error) : resolve({ sessionId })), reject);
    };
  });
  function providerError(text: string) {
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
  transport.child.stderr.setEncoding("utf8");
  transport.child.stderr.on("data", (chunk) => {
    stderr = (stderr + chunk).slice(-8192);
  });
  const onProtocolError = (error: Error) =>
    finish(contextRequestId ? undefined : error);
  transport.json((message) => {
    if (settled) return;
    if (contextRequestId) {
      const response = message.response;
      if (
        message.type !== "control_response" ||
        response?.request_id !== contextRequestId
      )
        return;
      if (response.subtype === "success") {
        const usage = claudeContextReport(response.response, contextUsage);
        if (usage) emit({ type: "context-usage", usage });
      }
      finish();
      return;
    }
    const isChild = !!(message.parent_tool_use_id || message.agent_id);
    if (!isChild && message.type === "system" && message.subtype === "init") {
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
      }
      ready();
    }
    if (
      !isChild &&
      typeof message.session_id === "string" &&
      message.session_id !== sessionId
    ) {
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
    if (
      message.type === "system" &&
      typeof message.task_id === "string" &&
      message.ambient !== true
    ) {
      const previous = subagents.get(message.task_id);
      if (
        message.subtype === "task_started" &&
        ["local_agent", "remote_agent"].includes(message.task_type)
      ) {
        const subagent: AgentSubagent = {
          id: message.task_id,
          task: String(message.description || "").slice(0, 10000),
          status: "running",
          ...(message.parent_task_id
            ? { parentId: message.parent_task_id }
            : {}),
        };
        subagents.set(subagent.id, subagent);
        if (message.tool_use_id)
          taskTools.set(message.tool_use_id, subagent.id);
        emit({ type: "subagent", subagent });
      } else if (
        previous &&
        ["task_progress", "task_notification", "task_updated"].includes(
          message.subtype,
        )
      ) {
        const states: Record<string, AgentSubagent["status"]> = {
          completed: "completed",
          failed: "failed",
          stopped: "cancelled",
        };
        const subagent: AgentSubagent = {
          ...previous,
          status: states[message.status] || previous.status,
          ...(message.summary || message.description
            ? {
                message: String(message.summary || message.description).slice(
                  0,
                  10000,
                ),
              }
            : {}),
        };
        subagents.set(subagent.id, subagent);
        emit({ type: "subagent", subagent });
      }
    }
    // Child messages are observable activity only. They never belong to the root transcript.
    if (isChild) return;
    if (message.type === "system" && message.subtype === "compact_boundary") {
      contextUsage = undefined;
      rootRequest = undefined;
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
      const previousUsage = contextUsage;
      if (rootMessage) {
        const id = contextModel(rootMessage.id);
        const model = contextModel(rootMessage.model) ?? currentModel;
        if (
          !rootRequest ||
          !id ||
          rootRequest.id !== id ||
          model !== currentModel
        ) {
          contextUsage = undefined;
          rootRequest = { id, streaming: false, initial: {}, corrections: {} };
        }
        currentModel = model;
        if (isStart) rootRequest.streaming = true;
      }
      if (rootRequest) {
        // The CLI replays assistant content blocks with the request's initial usage.
        // Final stream counters take precedence even when that replay arrives later.
        const raw = isDelta ? streamEvent.usage : rootMessage.usage;
        const counters = isDelta
          ? rootRequest.corrections
          : rootRequest.initial;
        for (const field of [
          "input_tokens",
          "cache_read_input_tokens",
          "cache_creation_input_tokens",
          "output_tokens",
        ]) {
          if (raw?.[field] != null) counters[field] = raw[field];
        }
        const usage = claudeContextUsage(
          { ...rootRequest.initial, ...rootRequest.corrections },
          currentModel,
        );
        if (usage) {
          emit({
            type: "context-usage",
            usage,
            ...(contextUsage ? { refresh: true } : {}),
          });
          contextUsage = usage;
        } else if (previousUsage && !contextUsage) {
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
          // Only text content belongs in the activity summary. Image/document
          // payloads and arbitrary tool result objects must not enter the log.
          const text =
            typeof block.content === "string"
              ? block.content
              : Array.isArray(block.content)
                ? block.content
                    .filter(
                      (item: any) =>
                        item?.type === "text" && typeof item.text === "string",
                    )
                    .map((item: any) => item.text)
                    .join("\n")
                : "";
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
          previous &&
          (block.is_error === true ||
            message.tool_use_result?.status === "completed")
        ) {
          const subagent: AgentSubagent = {
            ...previous,
            status: block.is_error ? "failed" : "completed",
          };
          subagents.set(subagent.id, subagent);
          emit({ type: "subagent", subagent });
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
      if (contextUsage) {
        // Result usage is accumulated spend; only its matching model's capacity
        // belongs with the latest root response's input measurement.
        const window = claudeContextWindow(
          message.modelUsage,
          contextUsage.model,
        );
        if (window !== undefined) {
          contextUsage = { ...contextUsage, contextWindow: window };
          emit({ type: "context-usage", usage: contextUsage, refresh: true });
        }
      }
      if (
        !textEmitted &&
        !message.is_error &&
        typeof message.result === "string"
      )
        emit({ type: "message", text: message.result });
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
      // Only finish once every explicitly sent input was acknowledged by the provider.
      if (resultError || options.boardOnly || !localContextSummary)
        finish(resultError);
      else {
        // The native summary uses local category estimates and the most recent API usage.
        // Older CLIs may reject, ignore, or close on this optional control request.
        contextRequestId = randomUUID();
        contextTimeout = setTimeout(() => finish(), 750);
        transport.send({
          type: "control_request",
          request_id: contextRequestId,
          request: { subtype: "get_context_usage", detail: "summary" },
        });
      }
    }
  }, onProtocolError);
  void transport.closed.then((result) => {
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
          stderr || `Claude exited with ${result.code ?? result.signal}`,
        ),
      );
    else if (!resultSeen)
      finish(agentError("Claude exited without a structured turn result"));
    else finish(resultError);
  });
  // Keep the bidirectional stream alive while the turn or a permission callback is pending.
  // The structured result is the one-turn boundary; finish owns closing the process.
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
  sendUser(options.prompt, options.images, initialInputId);
  return {
    completion,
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
        pendingInputs.set(input.clientRequestId, { resolve, reject });
        sendUser(input.prompt, input.images, input.clientRequestId, true);
      });
    },
    respond() {
      /* Claude permission callbacks are resolved by Miracle's MCP endpoint. */
    },
    async cancel() {
      if (settled) {
        await transport.stop();
        return;
      }
      cancelled = true;
      finish(agentError("Agent turn stopped", "AGENT_CANCELLED"));
      await transport.stop("SIGINT");
    },
  };
}
