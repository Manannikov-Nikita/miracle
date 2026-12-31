import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Database, ensureAgentIndexes, migrate } from "../src/server/db";
import { SecretBox } from "../src/server/secrets";
import { ProjectStore } from "../src/server/project-store";
import { restoreWidgetPins } from "../src/server/agents/widget-pins";
import { appendAgentText } from "../src/shared/agents";
import { AgentTurnMeter } from "../src/server/agents/usage-meter";

let root: string, db: Database, store: ProjectStore, chatId: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "miracle-deltas-"));
  vi.stubEnv("MIRACLE_INSTALL_ROOT", join(root, "install"));
  db = new Database(root);
  migrate(db, () => {});
  ensureAgentIndexes(db);
  store = new ProjectStore(db, new SecretBox(Buffer.alloc(32, 1)), {
    projectRoot: root,
    dataDir: root,
    workspaceId: randomUUID(),
    instanceId: randomUUID(),
  });
  const profile = store.saveProfile({
    name: "Test",
    provider: "codex",
    command: "codex",
  });
  chatId = store.createChat({ profileId: profile.id }).id;
});
afterEach(() => {
  store.close();
  db.close();
  rmSync(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

it("preserves pre-beta widget snapshots for 0.25.3 cleanup and releases only the removed message", () => {
  for (const id of ["shared", "other", "temporary"])
    db.query("INSERT INTO result_sets VALUES(?1,'[]',1,5,'{}','2000-01-01')", [id]);
  const details = (id: string) => ({ widget: { resultSetId: id, view: "table" } });
  // Pre-beta projects have no compatibility pins. Older missing results
  // must not prevent startup or manufacture an invalid reference.
  for (const id of ["shared", "unavailable"])
    db.query("INSERT INTO agent_messages VALUES(?1,?2,NULL,'assistant','Title',?3,'now')",
      [id, chatId, details(id)]);
  restoreWidgetPins(db);
  restoreWidgetPins(db);
  const pins = () => db.query("SELECT result_set_id FROM markdown_result_refs ORDER BY 1")
    .rows.map(row => row.result_set_id);
  expect(pins()).toEqual(["shared"]);
  const second = store.message(chatId, undefined, "assistant", "Second", details("shared"));
  expect(pins()).toEqual(["shared", "shared"]);
  expect(() => store.message(chatId, undefined, "assistant", "Broken", details("missing")))
    .toThrow(/FOREIGN KEY/i);
  expect(pins()).toEqual(["shared", "shared"]);
  db.query("UPDATE agent_messages SET details_json=?2 WHERE id=?1", [second.id, details("other")]);
  expect(pins()).toEqual(["other", "shared"]);
  db.query("INSERT INTO markdown_result_refs VALUES('report.md','shared')");
  db.query("DELETE FROM agent_messages WHERE id='shared'");
  expect(pins()).toEqual(["other", "shared"]);
  // This fixture has no running queries. Use the stable release's pin check.
  const cleanup = () => db.query(`DELETE FROM result_sets
    WHERE NOT EXISTS (SELECT 1 FROM board_result_refs WHERE result_set_id=result_sets.id)
    AND NOT EXISTS (SELECT 1 FROM markdown_result_refs WHERE result_set_id=result_sets.id)`);
  cleanup();
  expect(db.query("SELECT id FROM result_sets ORDER BY id").rows).toEqual([{ id: "other" }, { id: "shared" }]);
  db.query("DELETE FROM agent_messages WHERE chat_id=?1", [chatId]);
  db.query("DELETE FROM agent_chats WHERE id=?1", [chatId]);
  cleanup();
  expect(db.query("SELECT path FROM markdown_result_refs").rows).toEqual([{ path: "report.md" }]);
  expect(db.query("SELECT id FROM result_sets").rows).toEqual([{ id: "shared" }]);
  expect(db.query("PRAGMA foreign_key_check").rows).toEqual([]);
});

it("persists only text deltas, rehydrates partial snapshots and finalizes an interrupted reply", () => {
  const message = store.message(chatId, undefined, "assistant", "Привет 🌎");
  const after = store.eventCursor();
  const running = store.appendAssistant(message, " ещё", false);
  const next = store.appendAssistant(running, " текст", false);
  expect(store.since(after, 64, 1)).toHaveLength(1);
  const events = store.since(after);
  expect(events.map((e) => e.type)).toEqual(["agent.delta", "agent.delta"]);
  expect(events[1].data).toEqual({
    id: message.id,
    chatId,
    offset: running.content.length,
    text: " текст",
  });
  expect(store.conversation(chatId).messages[0]).toEqual(next);
  expect(db.query("SELECT content FROM agent_messages").rows[0].content).toBe(
    message.content,
  );
  store.recoverAssistantStreams();
  store.recoverAssistantStreams();
  expect(
    db.query("SELECT content,details_json FROM agent_messages").rows[0],
  ).toEqual({ content: next.content, details_json: null });
});

it("replays only the tail after a checkpoint and rolls a failed append back with its event", () => {
  let message = store.message(chatId, undefined, "assistant", "one");
  message = store.appendAssistant(message, " two", true);
  message = store.appendAssistant(message, " three", false);
  const cursor = store.eventCursor();
  expect(() =>
    db.transaction(() => {
      store.appendAssistant(message, " wrong", true);
      throw Error("rollback");
    }),
  ).toThrow("rollback");
  expect(store.eventCursor()).toBe(cursor);
  expect(store.conversation(chatId).messages[0].content).toBe("one two three");
  const delta = { id: message.id, chatId, offset: 3, text: " two" };
  expect(appendAgentText("one two", delta)).toBe("one two");
  expect(appendAgentText("on", delta)).toBeUndefined();
  expect(appendAgentText("one four", delta)).toBeUndefined();
});

it("pages complete turns from newest to oldest and leaves the full API available", () => {
  for (let i = 0; i < 13; i++) {
    const id = randomUUID();
    db.query(
      "INSERT INTO agent_turns(id,chat_id,request_id,status,context_json,created_at) VALUES(?1,?2,?3,'completed','{}','now')",
      [id, chatId, randomUUID()],
    );
    store.message(chatId, id, "user", String(i));
    if (i === 2) {
      for (const status of ["running", "completed"] as const)
        store.message(chatId, id, "action", "Helper", {
          subagent: { id: "worker", status },
        });
    }
    if (i === 3)
      store.message(chatId, id, "action", "Bash", {
        phase: "completed",
        exitCode: 0,
      });
    store.message(chatId, id, "assistant", "done");
  }
  const recent = store.conversation(chatId, {});
  expect(recent.messages).toHaveLength(24);
  expect(recent.messages[0].content).toBe("1");
  expect(recent.turns[1].activitySummary).toMatchObject({ count: 1, subagentCount: 1 });
  expect(recent.turns[2].activitySummary).toEqual({
    count: 1,
    hasFailures: false,
  });
  expect(store.turnActions(chatId, recent.turns[2].id)).toHaveLength(1);
  const old = store.conversation(chatId, { before: recent.earlierThan });
  expect(old.messages.map((m) => m.content)).toEqual(["0", "done"]);
  expect(old.earlierThan).toBeUndefined();
  expect(store.conversation(chatId).messages).toHaveLength(29);
});

it("preserves economy mode per chat without resetting an unchanged model", () => {
  store.updateChat(chatId, { modelSettings: { economical: true } });
  expect(store.chat(chatId).modelSettings).toEqual({ economical: true });
  const settings = { model: "test", reasoningEffort: "high", economical: true };
  store.updateChat(chatId, { modelSettings: settings });
  expect(store.chat(chatId).modelSettings).toEqual(settings);
});

it("deduplicates process counters, accounts for workers and excludes earlier resumed turns", () => {
  const meter = new AgentTurnMeter("codex");
  const root = meter.start(undefined, true);
  const sample = {
    total: { inputTokens: 100, cachedInputTokens: 50, outputTokens: 20 },
    last: { inputTokens: 20, cachedInputTokens: 8, outputTokens: 2 },
  };
  root.codex(sample, "main");
  root.codex(sample, "main");
  root.codex(
    { total: { inputTokens: 120, cachedInputTokens: 56, outputTokens: 24 } },
    "main",
  );
  meter
    .start("Сверка")
    .codex({ total: { inputTokens: 4, outputTokens: 1 } }, "worker");
  expect(meter.report()).toMatchObject({
    launches: 2,
    restarts: 0,
    partial: true,
    rows: [
      {
        model: "main",
        inputTokens: 40,
        outputTokens: 6,
        cachedInputTokens: 14,
      },
      { model: "worker", inputTokens: 4, outputTokens: 1 },
    ],
  });
});

it("attributes both partial and complete totals by worker ID even for identical display names", () => {
  const meter = new AgentTurnMeter("claude");
  meter.start("Сверка", false, "one").claudeRequest("a", "m", { inputTokens: 10 });
  meter.start("Сверка", false, "two").claudeResult({ m: { inputTokens: 13, outputTokens: 4 } }, s => s);
  meter.start("Сверка", false, "three");
  expect(meter.report().rows).toMatchObject([
    { subagentId: "one", inputTokens: 10, partial: true },
    { subagentId: "two", inputTokens: 13, outputTokens: 4 },
    { subagentId: "three", partial: true },
  ]);
});

it("uses the last aggregate Claude report instead of adding stream and repeated totals", () => {
  const meter = new AgentTurnMeter("claude");
  const run = meter.start();
  run.claudeRequest("a", "m", { inputTokens: 10 });
  const totals = {
    m: {
      inputTokens: 11,
      outputTokens: 4,
      cacheReadInputTokens: 5,
      cacheCreationInputTokens: 3,
    },
  };
  run.claudeResult(totals, (text) => text);
  run.claudeResult(totals, (text) => text);
  expect(meter.report().rows[0]).toMatchObject({
    inputTokens: 19,
    outputTokens: 4,
    cachedInputTokens: 5,
  });
});

it("reports only the current Claude turn when an existing CLI returns cumulative totals", () => {
  const meter = new AgentTurnMeter("claude");
  const run = meter.start(undefined, true);
  const old = { m: { inputTokens: 11, outputTokens: 4, cacheReadInputTokens: 5 } };
  run.claudeResult(
    { m: { inputTokens: 18, outputTokens: 7, cacheReadInputTokens: 7 } },
    text => text, undefined, old,
  );
  expect(meter.report().rows[0]).toMatchObject({
    inputTokens: 9, outputTokens: 3, cachedInputTokens: 2,
  });
});

it("accounts for a warm root after native children or managed task delivery without counting the previous answer", () => {
  const meter = new AgentTurnMeter("codex");
  const root = meter.start();
  const total = { inputTokens: 200, outputTokens: 44, cachedInputTokens: 113 };
  root.codex({ total }, "main");
  root.codex({ total: { inputTokens: 31, outputTokens: 12 } }, "child", "thread");
  const resume = meter.start(undefined, true);
  resume.resumeCodex(root.codexTotals());
  resume.codex({ total, last: { inputTokens: 100, outputTokens: 24 } }, "main");
  resume.codex({ total: { inputTokens: 252, outputTokens: 53, cachedInputTokens: 144 } }, "main");
  expect(meter.report()).toMatchObject({
    partial: false,
    rows: [
      { inputTokens: 200, outputTokens: 44 },
      { subagentId: "thread", inputTokens: 31, outputTokens: 12 },
      { inputTokens: 52, outputTokens: 9, cachedInputTokens: 31 },
    ],
  });
});
