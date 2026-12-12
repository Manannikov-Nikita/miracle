// Explicit, live Codex runs on the checkout's synthetic stand only. No test suite invokes this.
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { realpathSync } from "node:fs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const [scenario, model = "gpt-6-sol"] = process.argv.slice(2);
if (!["board", "research"].includes(scenario))
  throw Error("Specify board or research and optionally a Codex model");
const { origin, phase } = JSON.parse(
  execFileSync(
    process.execPath,
    ["scripts/test-stand.mjs", "status", "--json"],
    { cwd: root, encoding: "utf8" },
  ),
);
if (phase !== "ready" || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))
  throw Error("Start npm run stand first");
const session = await fetch(origin + "/api/session", { redirect: "error" });
const info = await session.json();
const headers = {
  origin,
  cookie: session.headers.get("set-cookie").split(";")[0],
  "x-csrf-token": info.csrfToken,
  "x-miracle-workspace": info.workspaceId,
  "x-miracle-instance": info.instanceId,
  "content-type": "application/json",
};
async function api(path, body) {
  const response = await fetch(origin + "/api/" + path, {
    headers,
    redirect: "error",
    method: body === undefined ? "GET" : "POST",
    body: JSON.stringify(body),
  });
  const value = await response.json();
  if (!response.ok)
    throw Error(
      path + " " + response.status + " " + String(value.error).slice(0, 320),
    );
  return value;
}
const expected = realpathSync(root + ".local/test-stand/project");
if (
  realpathSync(info.projectRoot ?? (await api("project")).projectRoot) !==
  expected
)
  throw Error("Synthetic stand only");
const command =
  'codex -c sandbox_mode="read-only" -c features.shell_tool=false -c features.unified_exec=false -c web_search="disabled"';
const name = "Codex · стенд (MCP)";
const profile =
  (await api("agent-profiles")).find(
    (p) =>
      p.name === name &&
      p.command === command &&
      p.provider === "codex" &&
      p.trusted,
  ) ?? (await api("agent-profiles", { name, provider: "codex", command }));
const key = randomUUID().slice(0, 8);
const title = "Bench " + scenario + " " + key;
const context = {};
if (scenario === "board") {
  const facts = [
    "Север • 120 сделок • цена 190 тыс/м²",
    "Юг • 100 сделок • цена 165 тыс/м²",
    "Студия • экспозиция 27 дн • скидка 2%",
    "Двушка • экспозиция 45 дн • скидка 5%",
  ];
  const board = await api("boards", {
    name: title,
    document: {
      schemaVersion: 1,
      edges: [],
      nodes: facts.map((text, i) => ({
        id: ["north", "south", "studio", "two"][i],
        type: "artifact",
        position: { x: (i % 2) * 480, y: Math.floor(i / 2) * 310 },
        width: 400,
        height: 200,
        data: { title: "Черновик", kind: "text", text },
      })),
    },
  });
  context.boardId = board.id;
}
const content =
  scenario === "board"
    ? "Доработай эту доску через Miracle. В первой независимой группе (north и south) сравни районы, во второй (studio и two) сравни типы квартир. Для каждой из четырёх карточек замени заголовок и текст на осмысленные, сохрани все исходные числа, добавь конкретное численное сравнение с парой и улучши типографику. Независимые группы можно делать одновременно. Оставь геометрию и состав доски как есть. В конце проверь результат."
    : "Проведи ресерч по квартирам тестового проекта через инструменты Miracle. Как различаются первичный и вторичный рынки по сроку экспозиции и скидке? Начни с EDA в SQL на apartments в DuckDB, проверь охват и пропуски. Сохрани запросы. В Jupyter сопоставь результаты с data/apartments.sqlite на том же синтетическом стенде, выполни и сохрани полный ноутбук с методом, проверками, выводами и ограничениями. На доске для аналитика нужны нативный график и таблица, пояснение и переход к исходным SQL и ячейке. Затем сделай презентацию для руководителя из 2–3 слайдов с главным выводом, цифрами, иллюстрацией и рекомендацией. Проверяй артефакты. Ссылки на них дай в ответе. Используй только новые документы с префиксом " +
      key +
      ". Разрешаю перенести только агрегированный результат этого исследования в тестовый Jupyter этого проекта.";
const chat = await api("chats", {
  title,
  profileId: profile.id,
  modelSettings: { model, reasoningEffort: "medium" },
});
const started = Date.now();
const turn = await api("chats/" + chat.id + "/messages", {
  content,
  context,
  clientRequestId: randomUUID(),
});
console.log(
  JSON.stringify({ title, chat: chat.id, turn: turn.id, model, context }),
);
let count = 0;
let waiting = false;
for (;;) {
  const { messages, turns } = await api("chats/" + chat.id);
  const state = turns.find((t) => t.id === turn.id);
  const events = messages.filter(
    (m) => m.details?.source === "miracle" && m.details.phase === "completed",
  );
  const seconds = Math.round((Date.now() - started) / 1000);
  if (events.length > count)
    console.log(
      seconds,
      events
        .slice(count)
        .map((m) => m.details.tool + (m.details.status === "failed" ? "!" : ""))
        .join(" "),
    );
  count = events.length;
  if (state.status === "waiting") {
    if (!waiting) console.log("Awaiting user decision in chat", chat.id);
    waiting = true;
    await delay(8000);
  } else waiting = false;
  if (!["running", "waiting"].includes(state.status)) {
    const usage = messages.find((m) => m.role === "user").details?.contextUsage;
    console.log(
      JSON.stringify({
        seconds,
        status: state.status,
        error: state.error,
        calls: count,
        failed: events.filter((m) => m.details.status === "failed").length,
        workers: new Set(
          messages.flatMap((m) =>
            m.details?.subagent ? [m.details.subagent.id] : [],
          ),
        ).size,
        usage,
        answer: messages
          .filter((m) => m.role === "assistant")
          .at(-1)
          ?.content.slice(-1800),
      }),
    );
    if (state.status !== "completed") process.exitCode = 1;
    else
      process.exitCode =
        spawnSync(
          process.execPath,
          ["scripts/test-stand/score-agent.mjs", key],
          { cwd: root, stdio: "inherit" },
        ).status ?? 1;
    break;
  }
  await delay(2000);
}
