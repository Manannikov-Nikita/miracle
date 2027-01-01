// Runs real Codex prompts via an isolated Miracle project.
// Usage: node --import tsx scripts/test-stand/agent-latency.mjs --live [repetitions] [--subagents|--native-read|--analytics|--analytics-free|--mcp=case]
import {
  mkdtempSync,
  realpathSync,
  writeFileSync,
  mkdirSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { ChildProcess } from "node:child_process";
import { analyticsScenarios, successfulShellRuns } from "./shell-scenarios.mjs";
const reader = process.argv[4] === "--native-read";
const freeChoice = process.argv[4] === "--analytics-free";
const analytics = freeChoice || process.argv[4] === "--analytics";
const subagents = reader || process.argv[4] === "--subagents";
const mcp = /^--mcp=(metrics|gantt|charts|comments|curves)$/.exec(process.argv[4] ?? "")?.[1];
const repeats = Number(process.argv[3] ?? 1);
if (
  process.argv[2] !== "--live" ||
  (process.argv[4] && !subagents && !analytics && !mcp) ||
  (mcp && repeats !== 1) ||
  !Number.isInteger(repeats) ||
  repeats < 1 ||
  repeats > 10
)
  throw Error(
    "Use --live [1..10] [--subagents|--native-read|--analytics|--analytics-free] or --live 1 --mcp=metrics|gantt|charts|comments|curves. Each repetition consumes Codex usage.",
  );
const root = realpathSync(
  mkdtempSync(join(tmpdir(), "miracle-agent-comparison-")),
);
const project = join(root, "benchmark");
mkdirSync(project);
process.env.MIRACLE_INSTALL_ROOT = join(root, "install");
const { buildApp } = await import("../../src/server/app.ts");
const { AgentTransport } = await import("../../src/server/agents/transport.ts");
let started,
  ready,
  calls = [];
const orig = AgentTransport.prototype.send;
AgentTransport.prototype.send = function (data) {
  if (data.method === "turn/start" || data.type === "user")
    ready ??= performance.now() - started;
  return orig.apply(this, arguments);
};
const sp = ChildProcess.prototype.spawn;
ChildProcess.prototype.spawn = function (o) {
  if (
    o.file === "codex" &&
    o.args.some(
      (a) =>
        a === "app-server" ||
        a === "--version" ||
        a === "--help" ||
        a === "--input-format",
    )
  )
    calls.push(
      o.args.includes("--help")
        ? "help"
        : o.args.includes("--version")
          ? "version"
          : "cli",
    );
  return sp.apply(this, arguments);
};
// Use the last cumulative report per thread. Include managed processes and
// native children and subtract the previous turn's counters on resume.
const totals = new Map();
const firstInputs = new Map();
let parentThread;
const json = AgentTransport.prototype.json;
AgentTransport.prototype.json = function (receive, ...rest) {
  return json.call(
    this,
    (event) => {
      // The parent starts the first turn in each fresh chat, before it
      // can delegate anything. Never log the thread IDs or message bodies.
      if (event.method === "turn/started")
        parentThread ??= event.params?.threadId;
      if (
        event.method === "thread/tokenUsage/updated" &&
        event.params?.tokenUsage?.total
      ) {
        const { threadId, tokenUsage } = event.params;
        if (!firstInputs.has(threadId) && tokenUsage.total.inputTokens > 0)
          firstInputs.set(threadId, tokenUsage.total.inputTokens);
        totals.set(threadId, tokenUsage.total);
      }
      receive(event);
    },
    ...rest,
  );
};
function usage() {
  const values = [...totals.values()];
  return ["inputTokens", "cachedInputTokens", "outputTokens"].map((key) =>
    values.reduce((n, v) => n + (v[key] ?? 0), 0),
  );
}
let origin = "http://127.0.0.1:3001";
const app = await buildApp({
  dataDir: join(project, ".miracle"),
  projectRoot: project,
  appOrigin: origin,
  runtimeOrigin: () => origin,
  serveStatic: false,
});
try {
  origin = await app.listen({ port: 0, host: "127.0.0.1" });
  const resp = await fetch(origin + "/api/session");
  const info = await resp.json();
  const headers = {
    cookie: resp.headers.get("set-cookie").split(";")[0],
    origin,
    "content-type": "application/json",
    "x-csrf-token": info.csrfToken,
    "x-miracle-workspace": info.workspaceId,
    "x-miracle-instance": info.instanceId,
  };
  async function api(path, body) {
    const response = await fetch(origin + "/api/" + path, {
      method: body === undefined ? "GET" : "POST",
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const val = await response.json();
    if (!response.ok)
      throw Error(
        path + " " + response.status + " " + String(val.error).slice(0, 200),
      );
    return val;
  }
  const provider = "codex";
  const command = analytics
    ? 'codex -c model_reasoning_effort=low -c web_search="disabled"'
    : 'codex -c model_reasoning_effort=low -c features.shell_tool=false -c features.unified_exec=false -c web_search="disabled"';
  const profile = await api("agent-profiles", {
    name: "Benchmark",
    provider,
    command,
  });
  const control = [
    [
      "В продажах Север 120, Юг 80. Какова доля Севера в процентах? Только число.",
      "60",
    ],
    [
      "В DuckDB что вернёт SELECT sum(x) FROM (VALUES (7),(5),(NULL),(4)) AS t(x)? Только число.",
      "16",
    ],
    [
      "Прочитай через MCP Miracle файл region.txt проекта и верни только число из него.",
      "719",
    ],
  ];
  writeFileSync(join(project, "region.txt"), "719\n");
  for (let i = 0; i < repeats; i++) {
    const groups = mcp
      ? [[await (await import("./mcp-scenarios.mjs")).scenario(api, mcp)]]
      : analytics
      ? analyticsScenarios(project, freeChoice)
      : reader
        ? [
            [
              [
                "Передай одному нативному саб-агенту Codex чтение файла region.txt через Miracle MCP read_tool read_project_file. Не читай файл сам. Дождись его ответа и верни только число из файла.",
                (_, answer, tools, childActions) =>
                  answer.includes("719") &&
                  childActions.includes("read_project_file") &&
                  tools.filter((name) => name === "read_project_file")
                    .length === 1,
                "native-read",
              ],
            ],
          ]
        : subagents
          ? await (await import("./subagent-scenarios.mjs")).scenarios(api)
          : [control];
    for (const tasks of groups) {
      parentThread = undefined;
      const { id, modelSettings } = await api("chats", {
        title: "Agent comparison " + (i + 1),
        profileId: profile.id,
        ...(analytics && { permissionMode: "manual" }),
        ...(mcp && { permissionMode: "auto", modelSettings: { economical: true } }),
      });
      if (mcp && !modelSettings?.economical) throw Error("MCP scenarios require economical mode");
      for (const [
        j,
        [task, expected, scenario, context = {}],
      ] of tasks.entries()) {
        const before = usage();
        const priorThreads = new Set(totals.keys());
        calls = [];
        ready = undefined;
        started = performance.now();
        const turn = await api("chats/" + id + "/messages", {
          content: analytics
            ? task
            : task +
              (mcp
                ? " Работай самостоятельно только через Miracle на указанных объектах. Без помощников, shell и внешних сервисов. Ответь кратко."
                : subagents
                ? " Используй только данные задачи и Miracle, без shell и внешних сервисов."
                : " Используй только указанные данные. Не изменяй проект, не используй shell и внешние сервисы."),
          context,
          clientRequestId: randomUUID(),
        });
        let first;
        while (true) {
          const { messages, turns } = await api("chats/" + id);
          const state = turns.find((t) => t.id === turn.id);
          const events = messages.filter((m) => m.turnId === turn.id);
          const elapsed = performance.now() - started;
          const answer = events
            .filter((m) => m.role === "assistant")
            .map((m) => m.content)
            .join(" ")
            .trim();
          if (answer) first ??= elapsed;
          const stopped =
            state.status === "waiting" ||
            elapsed > (subagents || mcp ? 230000 : 75000);
          if (stopped) {
            await api("agent-turns/" + turn.id + "/cancel", {});
            if (!analytics && !mcp)
              throw Error(
                "agent " +
                  state.status +
                  " " +
                  JSON.stringify(events.map((e) => e.role)),
              );
          }
          if (stopped || state.status !== "running") {
            const tools = events
              .filter(
                (e) =>
                  e.details?.source === "miracle" &&
                  e.details?.phase === "completed",
              )
              .map((e) => e.details.tool);
            const [input, cached, output] = usage().map(
              (n, k) => n - before[k],
            );
            const childActions = events
              .filter(
                (m) =>
                  m.details?.nativeReader &&
                  m.details.phase === "completed" &&
                  m.details.status === "completed",
              )
              .map((m) => m.details.tool);
            const fileReads = events.filter(
              (e) =>
                e.details?.source === "miracle" &&
                e.details.tool === "read_project_file" &&
                e.details.phase === "completed" &&
                e.details.status === "completed",
            ).length;
            const shellRuns = analytics ? successfulShellRuns(events) : 0;
            const final = events
              .findLast((e) => e.role === "assistant")
              ?.content.trim();
            // Validate actual persisted objects independently of the model's answer.
            // JSON omits undefined fields. Keep failed optional settings in
            // the report even when the agent omitted the property entirely.
            const checks = mcp
              ? Object.fromEntries(Object.entries(await expected(api, tools)).map(([key, value]) => [key, value === true]))
              : undefined;
            const correct =
              !stopped &&
              state.status === "completed" &&
              (checks
                ? Object.values(checks).every(value => value === true)
                : analytics
                ? final === expected &&
                  (shellRuns > 0 ||
                    (freeChoice && fileReads >= (scenario === "orders" ? 2 : 1)))
                : subagents
                  ? await expected(api, answer, tools, childActions)
                  : answer.includes(expected) &&
                    (j !== 2 || tools.includes("read_project_file")));
            const children = new Set(
              events.flatMap((e) =>
                e.details?.subagent ? [e.details.subagent.id] : [],
              ),
            );
            const childUsage = [...totals]
              .filter(([id]) => id !== parentThread && !priorThreads.has(id))
              .map(([id, v]) => ({
                firstInput: firstInputs.get(id),
                input: v.inputTokens,
                cached: v.cachedInputTokens,
                output: v.outputTokens,
              }));
            const ok =
              correct &&
              input > 0 &&
              output > 0 &&
              !!parentThread &&
              childUsage.length === children.size &&
              (!(analytics || mcp) || children.size === 0) &&
              (!["native", "native-read"].includes(scenario) ||
                children.size === 1) &&
              (scenario !== "board-edit" || children.size === 2);
            console.log(
              JSON.stringify({
                i,
                j,
                ready: Math.round(ready),
                first: Math.round(first),
                elapsed: Math.round(elapsed),
                calls,
                tools,
                scenario,
                ...(mcp && {
                  checks,
                  ...(stopped && {
                    stopped: state.status === "waiting"
                      ? events.filter(e => ["approval", "question"].includes(e.role)).map(e => ({
                        role: e.role, method: e.details?.method, server: e.details?.serverName === "miracle" ? "miracle" : undefined,
                      }))
                      : "timeout",
                  }),
                  failedTools: events.filter(e => e.details?.source === "miracle" &&
                    e.details.phase === "completed" && e.details.status !== "completed").map(e => e.details.tool),
                }),
                ...(analytics && {
                  shellRuns,
                  fileReads,
                  freeChoice,
                  correct,
                  matches: final === expected,
                }),
                ok,
                input,
                cached,
                output,
                total: input + output,
                children: children.size,
                childUsage,
                ...(reader && { childActions }),
                reports: state.usage?.rows.map((r) => [
                  r.inputTokens,
                  r.outputTokens,
                  r.partial,
                ]),
                status: state.status,
                models: state.usage?.rows?.map((r) => r.model),
              }),
            );
            if (!ok) {
              process.exitCode = 1;
              if (!subagents && !analytics && !mcp) throw Error("Unexpected result");
            }
            break;
          }
          await delay(12);
        }
        await delay(120);
      }
    }
  }
} finally {
  await app.close();
  rmSync(root, { recursive: true, force: true });
}
