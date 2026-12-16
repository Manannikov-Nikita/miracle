import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { createInterface } from "node:readline";

const provider = process.env.FIXTURE_PROVIDER;
if (process.argv.includes("--version")) {
  console.log(
    provider === "codex" ? "codex-cli 0.167.0" : "2.1.200 (Claude Code)",
  );
  process.exit(0);
}
if (process.argv.includes("--help")) {
  console.log(
    provider === "codex"
      ? "--stdio --listen app-server"
      : "--input-format --output-format --verbose --include-partial-messages --permission-prompt-tool --mcp-config --resume",
  );
  process.exit(0);
}
const fixture = JSON.parse(readFileSync(process.env.FIXTURE_MESSAGES, "utf8"));
const sessionId = fixture.sessionId || "root-session";
const rolloutPath = fixture.localHeader
  ? join(
      process.env.CODEX_HOME,
      "sessions",
      "2026",
      "12",
      "04",
      `rollout-2026-12-04T12-00-05-${sessionId}.jsonl`,
    )
  : undefined;
const emit = (value) =>
  process.stdout.write(
    (typeof value === "string" ? value : JSON.stringify(value)) + "\n",
  );
let finishClaudeTurn;
let liveFallback;
createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (provider === "claude") {
    if (request.type === "control_request") {
      if (
        request.request.subtype !== "get_context_usage" ||
        request.request.detail !== "summary"
      )
        process.exit(10);
      const live = fixture.liveContext && finishClaudeTurn;
      const context = live ? fixture.liveContext.report : fixture.context;
      if (context === "silent") return;
      if (context === "exit") process.exit(10);
      if (live) {
        clearTimeout(liveFallback);
        for (const message of fixture.liveContext.beforeResponse || [])
          emit(message);
      }
      const response = {
        subtype: context ? "success" : "error",
        request_id: request.request_id,
        response: context,
      };
      emit({
        type: "control_response",
        response: {
          ...response,
          request_id: "unrelated",
          response: { totalTokens: 9999, maxTokens: 20000 },
        },
      });
      emit({ type: "control_response", response });
      if (live) finishClaudeTurn();
      return;
    }
    if (request.type !== "user") process.exit(10);
    if (fixture.compact && request.message.content !== "/compact") process.exit(11);
    emit({
      type: "system",
      subtype: "init",
      session_id: "root-session",
      claude_code_version:
        fixture.claudeVersion === undefined ? "2.1.336" : fixture.claudeVersion,
    });
    for (const message of fixture.messages || []) emit(message);
    if (fixture.liveContext?.delayedMessages)
      setTimeout(() => {
        if (finishClaudeTurn)
          for (const message of fixture.liveContext.delayedMessages)
            emit(message);
      }, 350);
    finishClaudeTurn = () => {
      finishClaudeTurn = undefined;
      for (const message of fixture.liveContext?.afterResponse || [])
        emit(message);
      emit({
        type: "result",
        subtype: "success",
        is_error: false,
        session_id: "root-session",
        result: "Finished",
        ...fixture.result,
      });
    };
    if (fixture.liveContext) liveFallback = setTimeout(finishClaudeTurn, 1000);
    else finishClaudeTurn();
    return;
  }
  if (request.method === "initialize")
    emit({ id: request.id, result: { userAgent: "fixture/0.167.0" } });
  if (request.method === "config/read")
    emit({ id: request.id, result: { config: {} } });
  if (["thread/start", "thread/resume"].includes(request.method))
    emit({
      id: request.id,
      result: {
        model: fixture.model,
        thread: { id: sessionId, path: rolloutPath, cwd: process.cwd() },
      },
    });
  if (request.method === "thread/compact/start") {
    if (!fixture.compact || request.params.threadId !== sessionId || request.params.input) process.exit(11);
    const turn = { id: "compact-turn", status: "inProgress" };
    emit({ method: "turn/started", params: { threadId: sessionId, turn } });
    emit({ id: request.id, result: {} });
    emit({ method: "item/completed", params: { threadId: sessionId, turnId: turn.id, item: { type: "contextCompaction" } } });
    emit({ method: "turn/completed", params: { threadId: sessionId, turn: { ...turn, status: "completed" } } });
    return;
  }
  if (request.method === "turn/start") {
    if (fixture.compact) process.exit(12);
    if (rolloutPath) {
      mkdirSync(dirname(rolloutPath), { recursive: true });
      const header = {
        type: "session_meta",
        payload: {
          id: sessionId,
          cwd: process.cwd(),
          base_instructions: { text: "hello" },
        },
      };
      writeFileSync(
        rolloutPath,
        JSON.stringify(header) +
          "\n" +
          JSON.stringify({
            type: "response_item",
            text: "LOCAL_PRIVATE_TRANSCRIPT".repeat(10000),
          }) +
          "\n",
      );
    }
    for (const message of fixture.beforeStart || []) emit(message);
    emit({
      id: request.id,
      result: { turn: { id: "root-turn", status: "inProgress" } },
    });
    for (const message of fixture.messages || []) emit(message);
    emit({
      method: "turn/completed",
      params: {
        threadId: sessionId,
        turn: { id: "root-turn", status: "completed" },
      },
    });
  }
});
