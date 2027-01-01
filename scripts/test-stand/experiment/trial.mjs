import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { tasks } from "./tasks.mjs";

// The CLI runs a single isolated chat per process. Track cumulative counters
// only, never provider payloads, private keys or thread identifiers.
async function measureTurn(run) {
  const { AgentTransport } = await import("../../../src/server/agents/transport.ts");
  const { AgentManager } = await import("../../../src/server/agents/manager.ts");
  const original = AgentTransport.prototype.json;
  const authorize = AgentManager.prototype.authorizeTool;
  const pages = {};
  AgentManager.prototype.authorizeTool = function (active, name, input) {
    const allowed = authorize.call(this, active, name, input);
    if (["read_board_items", "read_board_scene", "read_query", "read_project_file"].includes(name)) {
      const row = (pages[name] ??= { first: 0, continuations: 0, limits: {}, fieldFilters: 0 });
      const limit = Number.isSafeInteger(input?.limit) ? input.limit : "default";
      row.limits[limit] = (row.limits[limit] ?? 0) + 1;
      if (input?.offset > 0) row.continuations++;
      else row.first++;
      if (input?.dataFields) row.fieldFilters++;
    }
    return allowed;
  };
  const counters = new Map();
  AgentTransport.prototype.json = function (receive, ...rest) {
    return original.call(
      this,
      (event) => {
        if (event.method === "thread/tokenUsage/updated" && event.params?.tokenUsage?.total) {
          const { threadId, tokenUsage } = event.params;
          const { inputTokens: input, cachedInputTokens: cached, outputTokens: output } = tokenUsage.total;
          counters.set(threadId, { input, cached, output });
        }
        receive(event);
      },
      ...rest,
    );
  };
  try {
    const turn = await run();
    turn.pages = pages;
    if (counters.size) {
      turn.tokens = Object.fromEntries(
        ["input", "cached", "output"].map((key) => [
          key,
          [...counters.values()].reduce((s, c) => s + (c[key] ?? 0), 0),
        ]),
      );
      turn.threads = counters.size;
    }
    return turn;
  } finally {
    AgentTransport.prototype.json = original;
    AgentManager.prototype.authorizeTool = authorize;
  }
}

// The model and the scripted client use separate launches of the same
// project server. No auto-retry, follow-up, or model fallback.
export function play(ctx, task, options) {
  const run = () => execute(ctx, task, options);
  return options.live ? measureTurn(run) : run();
}
async function execute({ api, home, board }, task, { live, browserViewId }) {
  const script = resolve("tests/fixtures/agents/miracle-mcp-agent.mjs");
  const control = join(home, "control");
  if (!live) {
    await mkdir(control);
    await writeFile(join(control, "release"), "ok");
  }
  const profile = await api("agent-profiles", {
    name: live ? "E24" : "E24 · deterministic stdio peer",
    provider: live ? "codex" : "claude",
    command: live
      ? 'codex -c model_reasoning_effort=medium -c features.shell_tool=false -c features.unified_exec=false -c web_search="disabled"'
      : `FIXTURE_CONTROL='${control}' FIXTURE_WORKFLOW=e24 '${process.execPath}' '${script}'`,
  });
  const chat = await api("chats", {
    title: "E24 · " + (live ? task : "control"),
    profileId: profile.id,
    permissionMode: "auto",
    modelSettings: { economical: true },
  });
  if (!chat.modelSettings?.economical) throw Error("Economical mode is required");
  const started = Date.now();
  const turn = await api("chats/" + chat.id + "/messages", {
    clientRequestId: randomUUID(),
    content: tasks[task],
    context: { boardId: board.id, browserViewId },
  });
  let seen = 0,
    firstToolMs;
  while (true) {
    const { turns, messages } = await api("chats/" + chat.id);
    const state = turns.find((t) => t.id === turn.id);
    const events = messages.filter((m) => m.turnId === turn.id);
    const tools = events.filter((m) => m.details?.source === "miracle" && m.details.phase === "completed");
    const elapsed = Date.now() - started;
    const trace = tools.map((m) => m.details.tool + (m.details.status === "completed" ? "" : "!"));
    if (trace.length) firstToolMs ??= elapsed;
    if (trace.length > seen) console.error(Math.round(elapsed / 1000) + "s", trace.slice(seen).join(" "));
    seen = trace.length;
    const stop = state.status === "waiting" || (state.status === "running" && elapsed >= (live ? 900000 : 60000));
    if (stop) await api("agent-turns/" + turn.id + "/cancel", {});
    if (stop || state.status !== "running") {
      const status = stop && state.status === "running" ? "timeout" : state.status;
      if (!live && status !== "completed") {
        const failure = await readFile(join(control, "failure.txt"), "utf8").catch(() => "");
        throw Error("Control " + status + " " + String(state.error ?? "") + " " + failure.slice(0, 800));
      }
      const result = {
        status,
        elapsed,
        firstToolMs,
        trace,
        failures: trace.filter((t) => t.endsWith("!")),
        children: new Set(events.flatMap((m) => (m.details?.subagent?.id ? [m.details.subagent.id] : []))).size,
      };
      if (!live) result.receipt = JSON.parse(await readFile(join(control, "result.json"), "utf8"));
      if (live) {
        result.diagnostics = tools
          .filter((m) => m.details.status !== "completed")
          .map(({ details: d }) => [d.tool, d.summary]);
        result.answer = events.findLast((m) => m.role === "assistant")?.content;
        result.models = [...new Set(state.usage?.rows?.map((r) => r.model) ?? [])];
        if (state.error) result.error = String(state.error).slice(0, 250);
        if (stop)
          result.waiting = events.filter((e) => ["approval", "question"].includes(e.role)).map((e) => e.role);
      }
      return result;
    }
    await delay(live ? 500 : 80);
  }
}
