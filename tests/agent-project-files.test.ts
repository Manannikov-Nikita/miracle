import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import Fastify from "fastify";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Database, migrate } from "../src/server/db";
import { SecretBox } from "../src/server/secrets";
import { ProjectStore } from "../src/server/project-store";
import { registerProjectRoutes } from "../src/server/project-routes";
import {
  listAgentFiles,
  readAgentFile,
  writeAgentFile,
} from "../src/server/agents/project-tools";
import { startAgentTurn } from "../src/server/agents/adapter";

let root: string, store: ProjectStore, db: Database;
function actor() {
  const profile = store.saveProfile({
    name: randomUUID(),
    provider: "codex",
    command: "codex",
  });
  return {
    chatId: store.createChat({ profileId: profile.id }).id,
    turnId: randomUUID(),
    isActive: () => true,
  };
}
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "miracle-agent-files-")));
  const dataDir = join(root, ".miracle");
  mkdirSync(dataDir);
  vi.stubEnv("MIRACLE_INSTALL_ROOT", join(dataDir, "install"));
  db = new Database(dataDir);
  migrate(db, () => {});
  store = new ProjectStore(db, new SecretBox(Buffer.alloc(32, 1)), {
    projectRoot: root,
    dataDir,
    workspaceId: randomUUID(),
    instanceId: randomUUID(),
  });
});
afterEach(() => {
  store.close();
  db.close();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

it("keeps an exclusive file through end_entity_work, but lets another chat read and work elsewhere", async () => {
  const a = actor(),
    b = actor(),
    path = "Сделки.sql";
  const file = { kind: "file" as const, id: path };
  const created = store.work.runAs(a, () =>
    writeAgentFile(store, { path, baseRevision: null, content: "select 1" }),
  );
  store.work.runAs(a, () => store.work.end([file]));
  expect(
    store.work.runAs(b, () => readAgentFile(store, { path })),
  ).toMatchObject({ content: "SELECT 1", revision: created.revision });
  const edit = { path, baseRevision: created.revision, content: "select 2" };
  expect(() =>
    store.work.runAs(b, () => writeAgentFile(store, edit)),
  ).toThrow();
  const app = Fastify();
  registerProjectRoutes(app, store, () => {});
  try {
    const save = () =>
      app.inject({
        method: "PUT",
        url: "/api/project/file?path=" + encodeURIComponent(path),
        payload: edit,
      });
    expect((await save()).statusCode).toBe(423);
    store.work.runAs(b, () =>
      writeAgentFile(store, {
        path: "другое.md",
        baseRevision: null,
        content: "B",
      }),
    );
    expect(store.work.fileChanges()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          chatId: a.chatId,
          path,
          before: null,
          after: created.revision,
        }),
        expect.objectContaining({
          chatId: b.chatId,
          path: "другое.md",
          before: null,
        }),
      ]),
    );
    store.work.releaseTurn(a.turnId);
    expect((await save()).statusCode).toBe(200);
    expect(() =>
      store.work.check([{ kind: "file", id: "другое.md" }]),
    ).toThrow();
    expect(store.work.fileChanges().find((c) => c.path === path)?.after).toBe(
      created.revision,
    );
  } finally {
    await app.close();
  }
});

it("credits successful saves only, combines turns and drops reverted content", () => {
  const a = actor(),
    path = "note.md";
  writeFileSync(join(root, path), "old");
  const original = readAgentFile(store, { path }).revision;
  const edit = (content: string, baseRevision: string | null) =>
    store.work.runAs(a, () =>
      writeAgentFile(store, { path, content, baseRevision }),
    );
  expect(() => edit("fail", "f".repeat(64))).toThrow();
  expect(store.work.fileChanges()).toEqual([]);
  const first = edit("one", original);
  store.work.releaseTurn(a.turnId);
  a.turnId = randomUUID();
  const second = edit("two", first.revision);
  expect(store.work.fileChanges()).toMatchObject([
    { before: original, after: second.revision, chatId: a.chatId },
  ]);
  edit("old", second.revision);
  expect(store.work.fileChanges()).toEqual([]);
  writeFileSync(join(root, path), "outside");
  store.work.releaseTurn(a.turnId);
  expect(store.work.fileChanges()).toEqual([]);
});

it("does not grant ambient write access or expose private files", async () => {
  writeFileSync(join(root, "credentials.json"), "{}");
  expect(() =>
    writeAgentFile(store, {
      path: "attempt.sql",
      baseRevision: null,
      content: "select 1",
    }),
  ).toThrow();
  for (const path of [
    ".miracle/workspace.db",
    "../other",
    "credentials.json",
    "secrets/token",
    "id_ed25519",
    ".env",
    "key.pem",
  ])
    expect(() => readAgentFile(store, { path })).toThrow();
  expect(
    (await listAgentFiles(store, {})).entries.map((e) => e.path),
  ).not.toContain("credentials.json");
});

it("rejects native write permission in a managed Codex session", async () => {
  const trace = join(root, "trace.jsonl");
  const command = `FIXTURE_PROVIDER=codex FIXTURE_SCENARIO=permissions FIXTURE_TRACE='${trace}' '${process.execPath}' '${resolve("tests/fixtures/agents/provider.mjs")}'`;
  const events: string[] = [];
  const agent = startAgentTurn({
    command,
    cwd: root,
    prompt: "edit",
    provider: "codex",
    managedFiles: true,
    mcp: { url: "http://127.0.0.1/mcp", token: "fixture" },
    onEvent(event) {
      events.push(event.type);
    },
  });
  await agent.completion;
  expect(events).not.toContain("approval");
  const wire = readFileSync(trace, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line).wire);
  expect(wire.find((v) => v?.method === "thread/start").params.sandbox).toBe(
    "read-only",
  );
  for (const id of [101, "approval-file"])
    expect(wire.find((v) => v?.id === id && v.result).result).toEqual({
      decision: "decline",
    });
  expect(wire.find((v) => v?.id === "permissions" && v.result).result).toEqual({
    permissions: {},
    scope: "turn",
  });
});
