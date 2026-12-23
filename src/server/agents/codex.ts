import { mcpDecision, mcpElicitation } from "./mcp-elicitation.js";
import { SubagentStarts } from "./subagent-start.js";
import { codexMcpOverrides, profileMcpSecrets } from "./mcp-launch.js";
import { compactJobReferences, NativeBackgroundJobs } from "./background-work.js";
import type { AgentAdapterOptions, AgentProcess } from "./adapter.js";
import {
  buildAgentCommand,
  childAgentEnvironment,
  effectiveAgentEnvironment,
} from "./command.js";
import { codexQuestions } from "./interactions.js";
import { codexSessionInstructionTokens } from "./codex-session-header.js";
import { codexContextUsage, contextModel } from "./provider-context.js";
import {
  codexActivitySubagent,
  type AgentSubagent,
} from "../../shared/agent-interactions.js";
import {
  AgentTransport,
  agentError,
  sanitizeAgentText,
  sanitizeAgentEvent,
} from "./transport.js";

export function startCodexTurn(options: AgentAdapterOptions): AgentProcess {
  const command = buildAgentCommand("codex", options.command);
  const args = [
    ...command.args,
    ...codexMcpOverrides(options.mcpSettings, !!options.workerMode),
    ...(options.modelSettings?.economical
      ? ["-c", "features.multi_agent=false", "-c", "features.multi_agent_v2=false"]
      : []),
    "-c",
    'sandbox_mode="read-only"',
    // Writers use the parent's profile policy. A forced "never" also rejects
    // legitimate MCP confirmations before they can reach the chat.
    ...(options.workerMode === "read" ? ["-c", 'approval_policy="never"'] : []),
    ...(options.workerMode
      ? [
          "-c",
          "features.shell_tool=false",
          "-c",
          "features.unified_exec=false",
          "-c",
          "features.multi_agent=false",
          "-c",
          "features.multi_agent_v2=false",
          "-c",
          'web_search="disabled"',
        ]
      : []),
    "-c",
    `mcp_servers.miracle.url=${JSON.stringify(options.mcp.url)}`,
    "-c",
    'mcp_servers.miracle.bearer_token_env_var="MIRACLE_AGENT_MCP_TOKEN"',
    "-c",
    "mcp_servers.miracle.enabled=true",
    "-c",
    "mcp_servers.miracle.required=true",
  ];
  const env = {
    ...childAgentEnvironment(process.env, command.env),
    MIRACLE_AGENT_MCP_TOKEN: options.mcp.token,
  };
  const transport = new AgentTransport(
    command.executable,
    args,
    options.cwd,
    env,
    // App Server echoes image inputs in userMessage items and resumed history.
    32 * 1024 * 1024,
  );
  const secretValues = [
    options.mcp.token,
    ...profileMcpSecrets(options.mcpSettings, effectiveAgentEnvironment(command, env)),
    ...Object.entries(command.env)
      .filter(([key]) => /TOKEN|KEY|PASSWORD|SECRET/i.test(key))
      .map(([, value]) => value),
  ];
  const clean = (s: string) => sanitizeAgentText(s, secretValues);
  const emit = (event: Parameters<AgentAdapterOptions["onEvent"]>[0]) =>
    options.onEvent(sanitizeAgentEvent(event, secretValues));
  let settled = false,
    cancelled = false,
    sessionId: string | undefined,
    turnId: string | undefined,
    nextId = 1,
    stderr = "";
  let model: string | undefined;
  let sessionPath: string | undefined;
  let baseInstructionTokens: number | undefined;
  let usesCompactionItems = false;
  let compactTimer: ReturnType<typeof setTimeout> | undefined;
  let compacted = false;
  const background = new NativeBackgroundJobs();
  // A yielded PTY reports completion on its originating turn even when a
  // later turn has polled it. Retain the original item and thread identity.
  const commands = new Map<string, { turnId: string; itemId: string; offered: boolean; polled: boolean }>();
  const completedPolls = new Map<string, string>();
  let waitingForCommand = false;
  let nextTurn: Promise<void> | undefined;
  let startingTurn = false;
  let rootEnded = false;
  let steering = 0;
  let deferredCompletion: (() => void) | undefined;
  let ready!: () => void;
  let failReady!: (error: Error) => void;
  const initialized = new Promise<void>((resolve, reject) => {
    ready = resolve;
    failReady = reject;
  });
  void initialized.catch(() => {});
  const questions = new Map<
    string,
    {
      requestId: string | number;
      reply?: (
        answers: Record<string, string[]>,
      ) => ReturnType<typeof mcpDecision>;
    }
  >();
  const subagents = new Map<string, AgentSubagent>();
  let resumingThread = false;
  const earlyNotifications: { method: string; params: any }[] = [];
  const streamed = new Set<string>();
  const approvals = new Map<
    string,
    { id: string | number; method: string; params: any }
  >();
  const pending = new Map<
    number,
    {
      resolve: (result: any) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
      method: string;
    }
  >();
  const starts = new SubagentStarts(() => {
    finish(agentError("Саб-агент не запустился за 60 секунд. Повторите задачу.", "AGENT_SUBAGENT_TIMEOUT"));
  }, options.canContinue);
  let finish!: (error?: Error) => void;
  const completion = new Promise<{ sessionId?: string }>((resolve, reject) => {
    finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(compactTimer);
      starts.close();
      failReady(
        error || agentError("Задача агента завершена", "AGENT_TURN_ENDED"),
      );
      const failure = cancelled
        ? agentError("Agent turn stopped", "AGENT_CANCELLED")
        : resumingThread &&
            (error as { code?: string })?.code ===
              "AGENT_PROTOCOL_MESSAGE_LIMIT"
          ? agentError(
              "The saved Codex session exceeds the bounded resume history limit",
              "AGENT_SESSION_TOO_LARGE",
            )
          : error;
      for (const p of pending.values()) {
        clearTimeout(p.timer);
        p.reject(failure || agentError("Agent turn ended"));
      }
      pending.clear();
      approvals.clear();
      questions.clear();
      void transport
        .stop()
        .then(
          () => (failure ? reject(failure) : resolve({ sessionId })),
          reject,
        );
    };
  });
  function request(method: string, params: unknown): Promise<any> {
    if (settled)
      return Promise.reject(agentError("Agent process has already ended"));
    return new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(agentError(`Codex ${method} request timed out`));
      }, 30_000);
      pending.set(id, { resolve, reject, timer, method });
      transport.send({ id, method, params });
    });
  }
  transport.child.stderr.setEncoding("utf8");
  transport.child.stderr.on("data", (chunk) => {
    stderr = (stderr + chunk).slice(-8192);
  });
  transport.json((message) => {
    if (settled) return;
    if (message.id !== undefined && !message.method) {
      const p = pending.get(message.id);
      if (!p) return;
      pending.delete(message.id);
      clearTimeout(p.timer);
      if (message.error)
        p.reject(
          agentError(
            clean(String(message.error.message || "Codex request failed")),
            p.method === "turn/steer" && message.error.code === -32601
              ? "AGENT_STEER_UNSUPPORTED"
              : undefined,
          ),
        );
      else p.resolve(message.result);
      return;
    }
    const params = message.params || {};
    if (message.id !== undefined && message.method) {
      if (message.method === "mcpServer/elicitation/request" || message.method === "mcpServer/elication/request") {
        const id = String(message.id);
        try {
          const form = mcpElicitation(params);
          if (form.questions) {
            questions.set(id, { requestId: message.id, reply: form.reply });
            emit({ type: "question", id, questions: form.questions });
          } else {
            const method = "mcpServer/elicitation/request";
            approvals.set(id, { id: message.id, method, params: {} });
            emit({ type: "approval", id, message: form.approval, details: { method, serverName: params.serverName } });
          }
        } catch {
          transport.send({ id: message.id, result: mcpDecision("decline") });
          emit({ type: "notice", text: "Запрос MCP отклонён. Форма содержит неподдерживаемые поля или небезопасную ссылку." });
        }
      } else if (message.method === "item/tool/requestUserInput") {
        try {
          const normalized = codexQuestions(params.questions);
          const id = String(message.id);
          questions.set(id, { requestId: message.id });
          emit({ type: "question", id, questions: normalized });
        } catch {
          transport.send({
            id: message.id,
            error: { code: -32602, message: "Unsupported question format" },
          });
          emit({
            type: "notice",
            text: "Codex прислал вопрос в неподдерживаемом формате",
          });
        }
      } else if (
        [
          "item/commandExecution/requestApproval",
          "item/fileChange/requestApproval",
          "item/permissions/requestApproval",
          "execCommandApproval",
          "applyPatchApproval",
        ].includes(message.method)
      ) {
        const id = String(message.id);
        // An elevated native command or patch would bypass Miracle's file locks
        // and the per-chat record of writes, even in a read-only thread.
        if (options.managedFiles) {
          const result =
            message.method === "item/permissions/requestApproval"
              ? { permissions: {}, scope: "turn" }
              : {
                  decision: [
                    "execCommandApproval",
                    "applyPatchApproval",
                  ].includes(message.method)
                    ? "denied"
                    : "decline",
                };
          transport.send({ id: message.id, result });
          return;
        }
        approvals.set(id, { id: message.id, method: message.method, params });
        emit({
          type: "approval",
          id,
          message: clean(
            params.reason || params.command || "Codex requests permission",
          ),
          details: { method: message.method, ...params },
        });
      } else {
        transport.send({
          id: message.id,
          error: {
            code: -32601,
            message:
              "Miracle supports allow/deny approvals only; this client request is unsupported",
          },
        });
        emit({
          type: "notice",
          text: `Codex requested an unsupported client interaction: ${message.method}`,
        });
      }
      return;
    }
    handleNotification(message.method, params);
  }, finish);
  function handleNotification(method: string, params: any) {
    // App Server also broadcasts child-agent threads. Only the turn returned
    // by our own turn/start request owns this process's text and completion.
    if (settled || !sessionId) return;
    if (method === "thread/started") {
      const thread = params.thread;
      const parentId = thread?.source?.subAgent?.thread_spawn?.parent_thread_id;
      if (
        typeof thread?.id === "string" &&
        (parentId === sessionId || subagents.has(parentId))
      )
        updateSubagent({
          id: thread.id,
          parentId,
          name: thread.agentNickname || thread.agentRole || undefined,
          status: "pending",
        });
      return;
    }
    if (params.threadId !== sessionId) {
      const child = subagents.get(params.threadId);
      if (!child) return;
      options.meter?.child(child.id);
      if (method === "thread/tokenUsage/updated")
        options.meter?.codex(params.tokenUsage, undefined, child.id);
      if (method === "turn/started")
        updateSubagent({ ...child, status: "running" });
      else if (method === "turn/completed")
        updateSubagent({
          ...child,
          status:
            params.turn?.status === "completed"
              ? "completed"
              : params.turn?.status === "interrupted"
                ? "cancelled"
                : "failed",
          message: params.turn?.error?.message,
        });
      else if (method === "error" && params.willRetry !== true)
        updateSubagent({
          ...child,
          status: "failed",
          message: params.error?.message,
        });
      else if (method === "thread/status/changed") {
        const state = params.status;
        if (state?.type === "active")
          updateSubagent({
            ...child,
            status: state.activeFlags?.some((flag: string) =>
              /waiting/i.test(flag),
            )
              ? "waiting"
              : "running",
          });
      }
      return;
    }
    const item = params.item;
    if (method === "item/completed" && item?.type === "commandExecution" &&
        ["completed", "failed", "declined"].includes(item.status)) {
      const owned = commands.get(item.processId);
      if (owned && owned.turnId === params.turnId && owned.itemId === item.id) {
        commands.delete(item.processId);
        background.update(item.processId, false);
        if (owned.polled) completedPolls.set(item.processId, item.status);
        const previousTurn = params.turnId !== turnId;
        if (previousTurn) emit({
          type: "action",
          text: String(item.command || item.type),
          details: { ...item, phase: "completed" },
        });
        if (waitingForCommand) finishOrContinue();
        if (previousTurn) return;
      }
    }
    // Unlike turn/start, thread/compact/start returns no turn ID. It arrives
    // with turn/started (possibly before the RPC response).
    if (options.compact && !turnId && startingTurn) {
      if (method === "turn/started") turnId = params.turn?.id;
      else if (method === "thread/compacted" || item?.type === "contextCompaction")
        turnId = params.turnId;
      else if (method === "error" && !params.willRetry)
        return finish(agentError(clean(params.error?.message || "Codex не смог сжать контекст")));
    }
    if (!turnId) {
      if (startingTurn) earlyNotifications.push({ method, params });
      return;
    }
    if ((params.turnId ?? params.turn?.id) !== turnId) return;
    if (method === "item/commandExecution/terminalInteraction" && params.stdin === "") {
      const owned = commands.get(params.processId);
      if (owned?.offered && owned.itemId === params.itemId) owned.polled = true;
      return;
    }
    if (
      (method === "item/started" || method === "item/completed") &&
      params.item?.type === "contextCompaction"
    ) {
      usesCompactionItems = true;
      if (method === "item/completed") confirmCompaction();
      return;
    }
    if (method === "thread/compacted") {
      // Newer versions can broadcast both the item and its deprecated notification.
      if (!usesCompactionItems) confirmCompaction();
      return;
    }
    if (method === "turn/plan/updated") {
      if (!Array.isArray(params.plan)) return;
      const plan = params.plan
        .filter(
          (step: any) =>
            typeof step?.step === "string" &&
            step.step.trim().length > 0 &&
            ["pending", "inProgress", "completed"].includes(step.status),
        )
        .slice(0, 50)
        .map((step: any) => ({
          step: clean(step.step).slice(0, 2000),
          status: step.status,
        }));
      if (params.plan.length > 0 && plan.length === 0) return;
      emit({
        type: "action",
        text: "План работы",
        details: {
          id: `plan:${turnId}`,
          type: "plan",
          phase: "updated",
          plan,
          ...(typeof params.explanation === "string"
            ? { explanation: clean(params.explanation).slice(0, 4000) }
            : {}),
        },
      });
      return;
    }
    if (method === "model/rerouted") {
      // The session header describes the original model's instructions.
      sessionPath = undefined;
      baseInstructionTokens = undefined;
      model = contextModel(params.toModel);
      return;
    }
    if (method === "thread/tokenUsage/updated") {
      options.meter?.codex(params.tokenUsage, model && clean(model));
      const usage = codexContextUsage(params.tokenUsage, model);
      if (usage) {
        if (sessionPath) {
          baseInstructionTokens = codexSessionInstructionTokens(
            sessionPath,
            sessionId,
            options.cwd,
            env,
          );
          sessionPath = undefined;
        }
        emit({
          type: "context-usage",
          usage,
          ...(baseInstructionTokens === undefined
            ? {}
            : { codexBaseInstructionTokens: baseInstructionTokens }),
        });
      }
      return;
    }
    if (
      method === "item/agentMessage/delta" &&
      typeof params.delta === "string"
    ) {
      const messageStart = !streamed.has(params.itemId);
      streamed.add(params.itemId);
      emit({
        type: "message",
        text: params.delta,
        ...(messageStart ? { messageStart: true } : {}),
      });
    }
    if (
      (method === "item/started" || method === "item/completed") &&
      params.item
    ) {
      const item = params.item;
      if (method === "item/started" && item.type === "commandExecution" &&
          item.source === "unifiedExecStartup" && item.status === "inProgress" &&
          typeof item.processId === "string" && item.processId.length <= 512 &&
          !commands.has(item.processId)) {
        commands.set(item.processId, { turnId, itemId: item.id, offered: false, polled: false });
        background.update(item.processId, true);
      }
      if (item.type === "subAgentActivity") {
        const subagent = codexActivitySubagent(
          item,
          subagents.get(item.agentThreadId)?.status,
        );
        if (subagent && subagent.id !== sessionId)
          updateSubagent({
            ...subagents.get(subagent.id),
            ...subagent,
            parentId: sessionId,
          });
        return;
      }
      if (item.type === "collabAgentToolCall") {
        if (item.tool === "spawnAgent" && typeof item.id === "string") {
          if (method === "item/started") starts.begin("spawn:" + item.id);
          else starts.end("spawn:" + item.id);
        }
        for (const id of Array.isArray(item.receiverThreadIds)
          ? item.receiverThreadIds
          : []) {
          if (typeof id !== "string" || id === sessionId) continue;
          const previous = subagents.get(id);
          const state = item.agentsStates?.[id];
          const statuses: Record<string, AgentSubagent["status"]> = {
            pendingInit: "pending",
            running: "running",
            interrupted: "cancelled",
            completed: "completed",
            errored: "failed",
            shutdown: "closed",
            notFound: "unknown",
          };
          updateSubagent({
            ...previous,
            id,
            parentId: item.senderThreadId || sessionId,
            ...(item.tool === "spawnAgent" && typeof item.prompt === "string"
              ? { task: item.prompt.slice(0, 10000) }
              : {}),
            status: statuses[state?.status] || previous?.status || "unknown",
            ...(typeof state?.message === "string"
              ? { message: state.message.slice(0, 10000) }
              : {}),
          });
        }
        return;
      }
      if (
        item.type === "agentMessage" &&
        method === "item/completed" &&
        !streamed.has(item.id) &&
        typeof item.text === "string"
      )
        emit({
          type: "message",
          text: item.text,
          messageStart: true,
        });
      else if (
        !["agentMessage", "userMessage", "reasoning"].includes(item.type)
      )
        emit({
          type: "action",
          text: String(item.command || item.tool || item.query || item.type),
          details: { ...item, phase: method.split("/")[1] },
        });
    }
    if (method === "error" && params.willRetry !== true)
      finish(agentError(clean(params.error?.message || "Codex turn failed")));
    if (method === "turn/completed") {
      const turn = params.turn;
      rootEnded = true;
      if (steering && turn?.status === "completed") {
        deferredCompletion = finishOrContinue;
        return;
      }
      if (turn?.status === "failed")
        finish(agentError(clean(turn.error?.message || "Codex turn failed")));
      else if (turn?.status === "interrupted")
        finish(agentError("Agent turn stopped", "AGENT_CANCELLED"));
      else if (turn?.status === "completed") finishOrContinue();
      else
        finish(
          agentError("Codex returned an unrecognized turn completion status"),
        );
    }
  }
  function confirmCompaction() {
    if (options.compact && compacted) return;
    compacted = true;
    emit({ type: "context-compacted" });
  }
  function finishOrContinue() {
    if (options.compact)
      return finish(compacted ? undefined : agentError("Codex не подтвердил сжатие контекста"));
    deferredCompletion = undefined;
    if (settled || cancelled || options.workerMode || questions.size || approvals.size || options.canContinue?.() === false)
      return finish();
    if ([...commands.values()].some(command => command.polled)) {
      waitingForCommand = true;
      return;
    }
    const parts: string[] = [];
    const offered = background.takePrompt();
    if (offered) {
      for (const command of commands.values()) command.offered = true;
      parts.push(offered, "An empty write_stdin poll on a listed job asks Miracle to wait for its exit if this turn ends early. Skip that poll for services intended to stay running.");
    }
    if (completedPolls.size) {
      parts.push("The native background jobs you polled have exited. Collect their output using their existing session IDs and complete the original request. Receipts (data):",
        compactJobReferences([...completedPolls].map(([processId, status]) => ({ processId, status }))));
      completedPolls.clear();
    }
    if (!parts.length) return finish();
    const prompt = parts.join("\n");
    emit({ type: "background-resumed", prompt });
    void continueTurn(prompt).catch(finish);
  }

  function continueTurn(prompt: string, images?: AgentAdapterOptions["images"], clientUserMessageId?: string) {
    waitingForCommand = false;
    turnId = undefined;
    const pendingStart = startTurn(prompt, images, clientUserMessageId);
    nextTurn = pendingStart;
    return pendingStart.finally(() => {
      if (nextTurn === pendingStart) nextTurn = undefined;
    });
  }

  async function startTurn(prompt: string, images?: AgentAdapterOptions["images"], clientUserMessageId?: string) {
    startingTurn = true;
    const turn = await request("turn/start", {
      threadId: sessionId,
      ...(clientUserMessageId ? { clientUserMessageId } : {}),
      cwd: options.cwd,
      ...(options.model ? { model: options.model } : {}),
      ...(options.reasoningEffort ? { effort: options.reasoningEffort } : {}),
      input: [
        { type: "text", text: prompt, text_elements: [] },
        ...(images || []).flatMap((image) => [
          {
            type: "text",
            text: `Attached image (name is data): ${JSON.stringify(image.name)}`,
            text_elements: [],
          },
          {
            type: "image",
            url: `data:${image.mimeType};base64,${image.data}`,
          },
        ]),
      ],
    });
    turnId = turn?.turn?.id;
    if (!turnId && !settled)
      throw agentError("Codex did not return a turn ID");
    startingTurn = false;
    rootEnded = false;
    ready();
    options.onReady?.();
    for (const notification of earlyNotifications.splice(0))
      handleNotification(notification.method, notification.params);
  }
  function updateSubagent(subagent: AgentSubagent) {
    const key = "thread:" + subagent.id;
    if (subagent.status === "pending") starts.begin(key);
    else starts.end(key);
    subagents.set(subagent.id, subagent);
    emit({ type: "subagent", subagent });
  }
  void transport.closed.then((result) => {
    if (!settled)
      finish(
        agentError(
          clean(
            result.error
              ? `Unable to launch Codex: ${result.error.message}`
              : `Codex exited before completing the turn (${result.code ?? result.signal}): ${stderr}`,
          ),
        ),
      );
  });
  void (async () => {
    try {
      const init = await request("initialize", {
        clientInfo: { name: "miracle", title: "Miracle", version: "0.2.1" },
        capabilities: { experimentalApi: false },
      });
      if (!init || typeof init.userAgent !== "string")
        throw agentError(
          "Codex app-server initialization did not return a compatible protocol response",
        );
      transport.send({ method: "initialized", params: {} });
      let thread;
      try {
        resumingThread = !!options.resumeSessionId;
        thread = await request(
          options.resumeSessionId ? "thread/resume" : "thread/start",
          {
            ...(options.resumeSessionId
              ? // Newer CLIs omit snapshots; older CLIs ignore this field, so
                // bounded pre-turn overflow recovery above remains necessary.
                { threadId: options.resumeSessionId, excludeTurns: true }
              : {}),
            cwd: options.cwd,
            sandbox: "read-only",
            ...(options.model ? { model: options.model } : {}),
            ...(options.reasoningEffort
              ? { config: { model_reasoning_effort: options.reasoningEffort } }
              : {}),
          },
        );
      } catch (error: any) {
        if (
          options.resumeSessionId &&
          /(thread|session|rollout).*(not found|does not exist)|no (rollout|thread|session).*found/i.test(
            error.message,
          )
        )
          throw agentError(
            "The saved Codex session is unavailable",
            "AGENT_SESSION_UNAVAILABLE",
          );
        throw error;
      } finally {
        resumingThread = false;
      }
      model = contextModel(thread?.model);
      sessionId = thread?.thread?.id;
      sessionPath =
        typeof thread?.thread?.path === "string"
          ? thread.thread.path
          : undefined;
      if (!sessionId) throw agentError("Codex did not return a thread ID");
      emit({ type: "session", sessionId });
      if (options.compact) {
        startingTurn = true;
        compactTimer = setTimeout(() => finish(agentError("Истекло время сжатия контекста Codex")), 180_000);
        await request("thread/compact/start", { threadId: sessionId });
      } else await startTurn(options.prompt, options.images);
    } catch (error: any) {
      finish(
        error instanceof Error
          ? error
          : agentError("Codex protocol initialization failed"),
      );
    }
  })();
  return {
    completion,
    answerQuestion(id, answers) {
      const pending = questions.get(id);
      if (!pending || settled) {
        if (answers !== null)
          throw agentError(
            "Вопрос больше не активен",
            "AGENT_QUESTION_INACTIVE",
          );
        return;
      }
      if (pending.reply) {
        let result;
        try {
          result = answers === null ? mcpDecision("cancel")
            : Object.keys(answers).length ? pending.reply(answers) : mcpDecision("decline");
        } catch (error) {
          throw agentError("Проверьте значение поля «" + (error as Error).message + "»", "INVALID_QUESTION_ANSWERS");
        }
        transport.send({ id: pending.requestId, result });
        questions.delete(id);
        return;
      }
      questions.delete(id);
      transport.send({
        id: pending.requestId,
        result: {
          answers: Object.fromEntries(
            Object.entries(answers || {}).map(([id, answers]) => [
              id,
              { answers },
            ]),
          ),
        },
      });
    },
    async steer(input) {
      await initialized;
      if (nextTurn) await nextTurn;
      if (waitingForCommand && !settled && !cancelled) {
        // The user can change direction before the process exits, including
        // asking to leave a service running. A new explicit poll rejoins it.
        for (const command of commands.values()) command.polled = false;
        completedPolls.clear();
        try {
          await continueTurn(input.prompt, input.images, input.clientRequestId);
        } catch (error) {
          finish(error instanceof Error ? error : agentError("Codex failed to start the continuation"));
          throw error;
        }
        return;
      }
      if (settled || rootEnded || !sessionId || !turnId)
        throw agentError("Задача агента уже завершена", "AGENT_TURN_ENDED");
      steering++;
      try {
        const result = await request("turn/steer", {
          threadId: sessionId,
          expectedTurnId: turnId,
          clientUserMessageId: input.clientRequestId,
          input: [
            { type: "text", text: input.prompt, text_elements: [] },
            ...(input.images || []).flatMap((image) => [
              {
                type: "text",
                text: `Attached image (name is data): ${JSON.stringify(image.name)}`,
                text_elements: [],
              },
              {
                type: "image",
                url: `data:${image.mimeType};base64,${image.data}`,
              },
            ]),
          ],
        });
        if (result?.turnId !== turnId)
          throw agentError(
            "Codex не подтвердил доставку в текущую задачу",
            "AGENT_STEER_UNCONFIRMED",
          );
      } finally {
        steering--;
        if (!steering) deferredCompletion?.();
      }
    },
    respond(id, decision) {
      const approval = approvals.get(id);
      if (!approval || settled) return;
      approvals.delete(id);
      if (approval.method === "mcpServer/elicitation/request") {
        transport.send({ id: approval.id, result: decision === "allow" ? mcpDecision("accept", {}) : mcpDecision("decline") });
        return;
      }
      const result =
        approval.method === "item/permissions/requestApproval"
          ? {
              permissions:
                decision === "allow"
                  ? Object.fromEntries(
                      Object.entries(approval.params.permissions || {}).filter(
                        ([, value]) => value !== null,
                      ),
                    )
                  : {},
              scope: "turn",
            }
          : {
              decision:
                approval.method === "execCommandApproval" ||
                approval.method === "applyPatchApproval"
                  ? decision === "allow"
                    ? "approved"
                    : "denied"
                  : decision === "allow"
                    ? "accept"
                    : "decline",
            };
      transport.send({ id: approval.id, result });
    },
    async cancel() {
      if (settled) {
        await transport.stop();
        return;
      }
      cancelled = true;
      if (sessionId && turnId && !rootEnded) {
        transport.send({
          id: nextId++,
          method: "turn/interrupt",
          params: { threadId: sessionId, turnId },
        });
        await Promise.race([
          completion.catch(() => {}),
          new Promise<void>((resolve) => setTimeout(resolve, 500)),
        ]);
      }
      finish(agentError("Agent turn stopped", "AGENT_CANCELLED"));
      await transport.stop();
    },
  };
}
