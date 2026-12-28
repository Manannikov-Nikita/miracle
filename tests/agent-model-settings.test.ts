import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Database, migrate, WORKSPACE_SCHEMA_VERSION } from "../src/server/db";
import { SecretBox } from "../src/server/secrets";
import { hash, ProjectStore } from "../src/server/project-store";
import { WorkspaceOperations } from "../src/server/workspace-operations";
import {
  AgentManager,
  type AgentToolServices,
} from "../src/server/agents/manager";
import { startAgentTurn } from "../src/server/agents/adapter";
import Fastify from "fastify";
import { registerProjectRoutes } from "../src/server/project-routes";
import { discoverCodexModels } from "../src/server/agents/codex-models";
import { discoverMcpSources } from "../src/server/agents/mcp-sources";
import { mcpSettingsKey } from "../src/server/agents/mcp-settings";

vi.mock("../src/server/agents/adapter", () => ({ startAgentTurn: vi.fn() }));
vi.mock("../src/server/agents/mcp-sources", () => ({
  discoverMcpSources: vi.fn(),
}));
vi.mock("../src/server/agents/codex-models", () => ({
  discoverCodexModels: vi.fn(),
}));
let root: string, db: Database, store: ProjectStore, manager: AgentManager;
const settings = { model: "test-model", reasoningEffort: "high" };
beforeEach(() => {
  vi.mocked(discoverMcpSources).mockReset();
  vi.mocked(discoverCodexModels).mockReset();
  root = realpathSync(mkdtempSync(join(tmpdir(), "miracle-model-settings-")));
  vi.stubEnv("MIRACLE_INSTALL_ROOT", join(root, "install"));
  const dataDir = join(root, ".miracle");
  db = new Database(dataDir);
  migrate(db, () => {});
  store = new ProjectStore(db, new SecretBox(Buffer.alloc(32, 1)), {
    projectRoot: root,
    dataDir,
    workspaceId: randomUUID(),
    instanceId: randomUUID(),
  });
  manager = new AgentManager(
    store,
    new WorkspaceOperations(store, async () => {}),
    {} as AgentToolServices,
    () => "http://127.0.0.1:3001",
  );
  vi.mocked(startAgentTurn)
    .mockReset()
    .mockImplementation(() => ({
      completion: Promise.resolve({ sessionId: "native" }),
      cancel: async () => {},
      respond: () => {},
    }));
});
afterEach(async () => {
  await manager.close();
  store.close();
  db.close();
  rmSync(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
});
function chat(
  provider: "codex" | "claude" = "codex",
  modelSettings?: typeof settings,
) {
  const profile = store.saveProfile({
    name: "Test",
    provider,
    command: provider,
  });
  return store.createChat({ profileId: profile.id, modelSettings });
}
async function run(chatId: string) {
  manager.start(chatId, { content: "Hello", clientRequestId: randomUUID() });
  await manager.active!.completion;
  return vi.mocked(startAgentTurn).mock.calls.at(-1)![0];
}

it("persists choices per chat and keeps approval and profile command independent", () => {
  const first = chat("codex", settings);
  const second = store.createChat({ profileId: first.profileId });
  expect(store.chat(first.id).modelSettings).toEqual(settings);
  expect(store.chat(second.id).modelSettings).toBeUndefined();
  store.updateChat(first.id, { autoApprove: true });
  expect(store.chat(first.id).modelSettings).toEqual(settings);
  store.updateChat(first.id, { modelSettings: {} });
  expect(store.chat(first.id)).toMatchObject({
    autoApprove: true,
    modelSettings: {},
  });
  expect(store.profile(first.profileId).command).toBe("codex");
});

it("keeps economical settings readable by the strict 0.25.3 chat parser", () => {
  const first = chat();
  const create = (modelSettings: unknown) =>
    store.createChat({ profileId: first.profileId, modelSettings });
  const plain = create({ economical: true });
  const customised = create({ ...settings, economical: true });
  const persisted = (id: string) =>
    db.query("SELECT model_settings_json FROM agent_chats WHERE id=?1", [id])
      .rows[0].model_settings_json;
  expect(persisted(plain.id)).toBeNull();
  expect(JSON.parse(persisted(customised.id))).toEqual(settings);
  expect(store.chat(first.id).modelSettings).toBeUndefined();
  expect(store.chats().find(c => c.id === plain.id)?.modelSettings).toEqual({ economical: true });
  store.updateChat(plain.id, { autoApprove: true });
  expect(store.chat(plain.id).modelSettings).toEqual({ economical: true });
  store.updateChat(plain.id, { modelSettings: {} });
  expect(store.chat(plain.id).modelSettings).toBeUndefined();
  expect(persisted(plain.id)).toBeNull();
  store.updateChat(customised.id, { modelSettings: settings });
  expect(store.chat(customised.id).modelSettings).toEqual(settings);
  store.updateChat(customised.id, { modelSettings: {} });
  expect(persisted(customised.id)).toBe("{}");
  expect(db.query("SELECT key FROM app_settings WHERE key LIKE 'agent-economical:%'").rows).toEqual([]);
});

it("separates economical from pre-beta chat JSON without resetting native sessions", () => {
  const first = chat();
  const second = store.createChat({ profileId: first.profileId });
  for (const [id, model] of [[first.id, settings], [second.id, {}]] as const) {
    db.query(
      "UPDATE agent_chats SET model_settings_json=?2,native_session_id='native' WHERE id=?1",
      [id, { ...model, economical: true }],
    );
  }
  for (let i = 0; i < 2; i++) {
    const reopened = new ProjectStore(db, store.box, store.context);
    try {
      expect(reopened.chat(first.id).modelSettings).toEqual({ ...settings, economical: true });
      expect(reopened.chat(second.id).modelSettings).toEqual({ economical: true });
      expect(db.query("SELECT model_settings_json,native_session_id FROM agent_chats ORDER BY rowid").rows).toEqual([
        { model_settings_json: JSON.stringify(settings), native_session_id: "native" },
        { model_settings_json: null, native_session_id: "native" },
      ]);
    } finally {
      reopened.close();
    }
  }
});

it("validates settings without restricting future provider reasoning values", () => {
  const first = chat();
  expect(
    store.updateChat(first.id, {
      modelSettings: { model: "model-v2", reasoningEffort: "ultra" },
    }).modelSettings?.reasoningEffort,
  ).toBe("ultra");
  for (const value of [
    { model: "" },
    { model: "a\nb" },
    { model: "x".repeat(513) },
    { reasoningEffort: 3 },
    { unknown: true },
  ])
    expect(() =>
      store.updateChat(first.id, { modelSettings: value }),
    ).toThrow();
  expect(() => store.updateChat(first.id, {})).toThrow();
});

it("passes saved choices to the adapter and preserves Codex resume", async () => {
  const first = chat("codex", settings);
  db.query("UPDATE agent_chats SET native_session_id='previous' WHERE id=?1", [
    first.id,
  ]);
  const options = await run(first.id);
  expect(options).toMatchObject({
    modelSettings: settings,
    resumeSessionId: "previous",
  });
  expect((await run(chat().id)).modelSettings).toBeUndefined();
});

it("refuses model changes during a turn while still allowing approval changes", async () => {
  let finish!: () => void;
  vi.mocked(startAgentTurn).mockImplementationOnce(() => ({
    completion: new Promise<any>((resolve) => {
      finish = () => resolve({});
    }),
    cancel: async () => finish(),
    respond: () => {},
  }));
  const first = chat();
  manager.start(first.id, { content: "Wait", clientRequestId: randomUUID() });
  await Promise.resolve();
  expect(() => store.updateChat(first.id, { modelSettings: settings })).toThrow(
    /завершения/,
  );
  expect(() =>
    store.saveProfile(
      { ...store.profile(first.profileId), mcpSettings: { ...mcp } },
      first.profileId,
    ),
  ).toThrow(/завершения/);
  expect(store.updateChat(first.id, { autoApprove: true }).autoApprove).toBe(
    true,
  );
  finish();
  await manager.active!.completion;
});

it("starts Claude with saved history after changing settings, preserving the chat", async () => {
  const first = chat("claude", settings);
  store.message(first.id, undefined, "user", "Keep this context");
  db.query("UPDATE agent_chats SET native_session_id='previous' WHERE id=?1", [
    first.id,
  ]);
  store.updateChat(first.id, { modelSettings: {} });
  const options = await run(first.id);
  expect(options.resumeSessionId).toBeUndefined();
  expect(options.modelSettings).toEqual({});
  expect(options.prompt).toContain("Keep this context");
  expect(options.prompt).toContain("begin_entity_work");
  expect(options.prompt).toContain("end_entity_work");
  expect(
    store
      .conversation(first.id)
      .messages.some((m) => m.content.includes("Настройки модели изменены")),
  ).toBe(true);
});

it("does not restart Claude when saving unchanged choices", async () => {
  const first = chat("claude", settings);
  db.query("UPDATE agent_chats SET native_session_id='previous' WHERE id=?1", [
    first.id,
  ]);
  store.updateChat(first.id, { modelSettings: settings });
  expect((await run(first.id)).resumeSessionId).toBe("previous");
});

it("explicitly resets a legacy Claude session to its profile defaults", async () => {
  const first = chat("claude");
  db.query("UPDATE agent_chats SET native_session_id='previous' WHERE id=?1", [
    first.id,
  ]);
  store.updateChat(first.id, { modelSettings: {} });
  expect((await run(first.id)).resumeSessionId).toBeUndefined();
});

it.each(["claude", "codex"] as const)(
  "preserves a legacy %s session when only toggling helpers",
  async (provider) => {
    const first = chat(provider);
    db.query(
      "UPDATE agent_chats SET native_session_id='previous' WHERE id=?1",
      [first.id],
    );
    store.updateChat(first.id, { modelSettings: { economical: true } });
    expect(await run(first.id)).toMatchObject({
      resumeSessionId: "previous",
      modelSettings: { economical: true },
    });
    db.query("UPDATE agent_chats SET native_session_id='next' WHERE id=?1", [
      first.id,
    ]);
    store.updateChat(first.id, { modelSettings: {} });
    expect((await run(first.id)).resumeSessionId).toBe("next");
  },
);

it("keeps the legacy Codex launch path when no override was ever chosen", async () => {
  const first = chat();
  store.updateChat(first.id, { modelSettings: {} });
  expect(store.chat(first.id).modelSettings).toBeUndefined();
  expect((await run(first.id)).modelSettings).toBeUndefined();
  expect(
    store.createChat({ profileId: first.profileId, modelSettings: {} })
      .modelSettings,
  ).toBeUndefined();
});

it("migrates v6 chats without changing their history or defaults", () => {
  const first = chat();
  store.message(first.id, undefined, "user", "Preserved");
  db.sqlite.exec(
    "ALTER TABLE connections DROP COLUMN jdbc_options_encrypted; DROP TABLE markdown_result_refs; DROP TABLE connection_metadata_pages; DROP TABLE project_documents; ALTER TABLE agent_chats DROP COLUMN model_settings_json; ALTER TABLE agent_chats DROP COLUMN native_session_reset; PRAGMA user_version=6;",
  );
  migrate(db);
  migrate(db);
  expect(db.sqlite.prepare("PRAGMA user_version").get()!.user_version).toBe(
    WORKSPACE_SCHEMA_VERSION,
  );
  expect(store.chat(first.id).modelSettings).toBeUndefined();
  expect(store.conversation(first.id).messages[0].content).toBe("Preserved");
});

const mcp = {
  servers: [
    {
      name: "docs",
      type: "http",
      url: "https://docs.example.test/mcp",
      tokenEnv: "DOCS_TOKEN",
      enabled: true,
    },
  ],
  disabled: ["legacy"],
};

it("inherits Claude hooks by default and preserves explicit opt-out across MCP edits", () => {
  const fields = { name: "Claude", provider: "claude", command: "claude" };
  const first = store.saveProfile(fields);
  const second = store.saveProfile({ ...fields, allowClaudeHooks: true });
  expect(first).toMatchObject({ trusted: true, allowClaudeHooks: true });
  expect(second).toMatchObject({ trusted: true, allowClaudeHooks: true });
  store.saveProfile({ ...fields, allowClaudeHooks: false }, first.id);
  expect(
    db.query("SELECT value FROM app_settings WHERE key=?1", [
      "agent-claude-hooks:" + first.id,
    ]).rows,
  ).toEqual([{ value: "0" }]);
  store.saveProfile({ ...fields, mcpSettings: mcp }, first.id);
  expect(store.profiles().find((p) => p.id === first.id)).toMatchObject({
    allowClaudeHooks: false,
    mcpSettings: mcp,
    trusted: true,
  });
  const reset = store.saveProfile({ ...fields, allowClaudeHooks: true }, first.id);
  expect(reset).toMatchObject({
    trusted: true,
    allowClaudeHooks: true,
    mcpSettings: mcp,
  });
  expect(store.profile(second.id)).toEqual(second);
});

it("requires one new local confirmation before inheriting hooks for a 0.28.0 Claude profile", () => {
  const fields = { name: "Claude", provider: "claude", command: "claude" };
  const id = randomUUID();
  db.query("INSERT INTO agent_profiles VALUES(?1,?2,?3,?4,?5)", [
    id,
    fields.name,
    fields.provider,
    store.box.encrypt(fields.command),
    new Date().toISOString(),
  ]);
  const trustDir = join(root, "install", "agent-trust");
  mkdirSync(trustDir, { recursive: true });
  const legacy = hash(
    JSON.stringify([root, store.context.dataDir, id, fields.provider, fields.command]),
  );
  writeFileSync(join(trustDir, legacy), "Configured locally\n");
  expect(store.profile(id)).toMatchObject({ allowClaudeHooks: true, trusted: false });
  expect(() => store.saveProfile({ ...fields, name: "Renamed" }, id)).toThrow(/хуки/i);
  expect(store.profile(id)).toMatchObject({ name: fields.name, trusted: false });
  store.trustProfile(id);
  expect(store.profile(id)).toMatchObject({ allowClaudeHooks: true, trusted: true });
  expect(store.saveProfile({ ...fields, name: "Renamed" }, id)).toMatchObject({
    allowClaudeHooks: true,
    trusted: true,
    name: "Renamed",
  });
});

it("honors saved Claude hook values and fails closed on malformed settings", () => {
  const fields = { name: "Claude", provider: "claude", command: "claude" };
  const { id } = store.saveProfile({ ...fields, allowClaudeHooks: false });
  const key = "agent-claude-hooks:" + id;
  db.query("UPDATE app_settings SET value='invalid' WHERE key=?1", [key]);
  expect(store.profile(id).allowClaudeHooks).toBe(false);
  db.query("UPDATE app_settings SET value='1' WHERE key=?1", [key]);
  expect(store.profile(id)).toMatchObject({ allowClaudeHooks: true, trusted: false });
  expect(store.saveProfile({ ...fields, allowClaudeHooks: false }, id)).toMatchObject({
    allowClaudeHooks: false,
    trusted: true,
  });
  store.deleteProfile(id);
  expect(db.query("SELECT value FROM app_settings WHERE key=?1", [key]).rows).toEqual([]);
});

it("rejects Claude hooks on Codex and clears them when switching provider", () => {
  const codex = { name: "Codex", provider: "codex", command: "codex" };
  expect(() => store.saveProfile({ ...codex, allowClaudeHooks: true })).toThrow();
  const claude = { name: "Claude", provider: "claude", command: "claude" };
  const { id } = store.saveProfile({ ...claude, allowClaudeHooks: false });
  expect(store.saveProfile(codex, id)).not.toHaveProperty("allowClaudeHooks");
  expect(store.profile(id).trusted).toBe(true);
  expect(store.saveProfile(claude, id).allowClaudeHooks).toBe(true);
});

it("keeps MCP settings encrypted and applies them to the selected profile only", async () => {
  const first = chat();
  const id = first.profileId;
  const profile = store.profile(id);
  const encrypted = () =>
    db.query("SELECT value FROM app_settings WHERE key=?1", [
      mcpSettingsKey(id),
    ]).rows[0]?.value;
  store.saveProfile({ ...profile, mcpSettings: mcp }, id);
  expect(encrypted()).toEqual(expect.any(String));
  expect(encrypted()).not.toMatch(/docs|DOCS_TOKEN|legacy/);
  expect(store.profiles()[0]).toMatchObject({
    trusted: true,
    mcpSettings: mcp,
  });
  store.saveProfile({ ...profile, name: "Renamed" }, id);
  expect((await run(first.id)).mcpSettings).toEqual(mcp);
  expect((await run(chat().id)).mcpSettings).toBeUndefined();
  store.saveProfile(
    { ...profile, mcpSettings: { servers: [], disabled: [] } },
    id,
  );
  expect(encrypted()).toBeUndefined();
  expect((await run(first.id)).mcpSettings).toBeUndefined();
});

it("requires local trust for the exact MCP configuration before CLI discovery", async () => {
  const profile = store.saveProfile({
    name: "Test",
    provider: "codex",
    command: "codex",
    mcpSettings: mcp,
  });
  const key = mcpSettingsKey(profile.id);
  const box = new SecretBox(Buffer.alloc(32, 1));
  const changed = {
    ...mcp,
    servers: [
      {
        name: "local",
        type: "stdio",
        enabled: true,
        command: "node server.js",
      },
    ],
  };
  db.query("UPDATE app_settings SET value=?2 WHERE key=?1", [
    key,
    box.encrypt(JSON.stringify(changed)),
  ]);
  expect(store.profile(profile.id).trusted).toBe(false);
  const app = Fastify();
  const need = vi.fn();
  registerProjectRoutes(app, store, need);
  const url = `/api/agent-profiles/${profile.id}/mcp-sources`;
  try {
    expect((await app.inject({ url })).statusCode).toBe(403);
    expect(discoverMcpSources).not.toHaveBeenCalled();
    store.trustProfile(profile.id);
    const servers = [{ name: "legacy", type: "stdio" as const, enabled: true }];
    vi.mocked(discoverMcpSources).mockResolvedValue(servers);
    const response = await app.inject({ url });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ servers });
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(need).toHaveBeenCalledTimes(2);
    expect(discoverMcpSources).toHaveBeenCalledWith(
      "codex",
      "codex",
      root,
      expect.any(AbortSignal),
    );
    store.deleteProfile(profile.id);
    expect(
      db.query("SELECT value FROM app_settings WHERE key=?1", [key]).rows,
    ).toHaveLength(0);
  } finally {
    await app.close();
  }
});

it("discovers models through the trusted profile command without returning it", async () => {
  const first = chat();
  const app = Fastify();
  const need = vi.fn();
  registerProjectRoutes(app, store, need);
  const catalog = {
    models: [
      {
        id: "test-model",
        name: "Test model",
        reasoningEfforts: [{ id: "high" }],
      },
    ],
  };
  vi.mocked(discoverCodexModels).mockResolvedValue(catalog);
  try {
    const response = await app.inject({
      url: `/api/agent-profiles/${first.profileId}/models`,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(catalog);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(need).toHaveBeenCalledOnce();
    expect(discoverCodexModels).toHaveBeenCalledWith(
      "codex",
      root,
      expect.any(AbortSignal),
    );
  } finally {
    await app.close();
  }
});

it("never launches discovery for an untrusted profile", async () => {
  const first = chat();
  const profile = store.profile(first.profileId);
  const spy = vi
    .spyOn(store, "profile")
    .mockReturnValue({ ...profile, trusted: false });
  const app = Fastify();
  registerProjectRoutes(app, store, () => {});
  try {
    const response = await app.inject({
      url: `/api/agent-profiles/${first.profileId}/models`,
    });
    expect(response.statusCode).toBe(403);
    expect(discoverCodexModels).not.toHaveBeenCalled();
  } finally {
    spy.mockRestore();
    await app.close();
  }
});

it("rejects a catalog if its profile was edited while discovery was running", async () => {
  const first = chat();
  const app = Fastify();
  registerProjectRoutes(app, store, () => {});
  vi.mocked(discoverCodexModels).mockImplementation(async () => {
    store.saveProfile(
      { name: "Changed", provider: "codex", command: "codex -c changed=true" },
      first.profileId,
    );
    return { models: [] };
  });
  try {
    const response = await app.inject({
      url: `/api/agent-profiles/${first.profileId}/models`,
    });
    expect(response.statusCode).toBe(409);
    expect(response.json().code).toBe("AGENT_PROFILE_CHANGED");
  } finally {
    await app.close();
  }
});

it("binds local Claude project consent to the reviewed revision and stops stale launches", async () => {
  const app = Fastify();
  registerProjectRoutes(app, store, () => {});
  const claude = chat("claude");
  const other = chat("claude");
  const codex = chat("codex");
  const base = "/api/agent-profiles";
  const url = base + "/" + claude.profileId;
  const settingsDir = join(root, ".claude");
  const settingsFile = join(settingsDir, "settings.json");
  const review = async () => (await app.inject({ url: base + "/claude-project" })).json();
  const confirm = (revision: string) => app.inject({
    method: "POST",
    url: url + "/trust",
    payload: { claudeProjectRevision: revision },
  });
  const put = (command: string) => writeFileSync(settingsFile, JSON.stringify({
    hooks: { PreToolUse: [{ hooks: [{ type: "command", command }] }] },
  }));
  try {
    const before = await review();
    expect(before.trusted).toBe(true);
    const previous = store.profile(claude.profileId);
    mkdirSync(settingsDir);
    put("private-hook-command");
    const first = await review();
    expect(first.trusted).toBe(false);
    expect(first.revision).not.toBe(before.revision);
    expect(JSON.stringify(first)).not.toContain("private-hook-command");
    expect(store.profile(codex.profileId).trusted).toBe(true);
    expect(store.profile(other.profileId).trusted).toBe(false);
    expect(() => store.assertClaudeProjectTrusted(previous)).toThrow(/настройки проекта/);
    expect(() => manager.start(claude.id, {content:"Hello", clientRequestId: randomUUID()})).toThrow(/настройки проекта/);
    expect(startAgentTurn).not.toHaveBeenCalled();
    for (const [method, suffix] of [["GET", "models"], ["GET", "mcp-sources"], ["POST", "validate"]] as const) {
      const result = await app.inject({ method, url: url + "/" + suffix });
      expect(result.statusCode).toBe(409);
      expect(result.json().code).toBe("AGENT_CLAUDE_PROJECT_CHANGED");
    }
    const fields = { name: "Changed", provider: "claude", command: "claude", allowClaudeHooks: true };
    expect(() => store.saveProfile(fields)).toThrow(/настройки проекта/);
    expect(store.profiles()).toHaveLength(3);
    put("different-command");
    expect((await confirm(first.revision)).statusCode).toBe(409);
    expect(() => store.saveProfile({ ...fields, claudeProjectRevision: first.revision }, claude.profileId))
      .toThrow(/настройки проекта/);
    expect(store.profile(claude.profileId).name).toBe("Test");
    const second = await review();
    expect(second.trusted).toBe(false);
    expect((await confirm(second.revision)).json().trusted).toBe(true);
    expect(store.profile(other.profileId).trusted).toBe(true);
    expect(() => store.assertClaudeProjectTrusted(previous)).toThrow(/настройки проекта/);
    expect((await review()).trusted).toBe(true);
    const options = await run(claude.id);
    expect(options.assertClaudeProjectTrusted).toBeTypeOf("function");
    options.assertClaudeProjectTrusted!();
    put("private-hook-command");
    expect(() => options.assertClaudeProjectTrusted!()).toThrow(/настройки проекта/);
    expect((await review()).trusted).toBe(false);
    rmSync(settingsFile);
    expect((await review()).trusted).toBe(false);
  } finally {
    await app.close();
  }
});

it.skipIf(process.platform === "win32")(
  "binds Claude launches to the confirmed destination and its reviewed settings",
  async () => {
    const claude = chat("claude");
    const command = store.profile(claude.profileId);
    const dir = join(root, ".claude");
    const link = join(dir, "settings.json");
    const first = join(root, "first");
    const second = join(root, "second");
    const settings = '{"hooks":{"PreToolUse":[{"command":"secret"}]}}';
    mkdirSync(dir);
    writeFileSync(first, settings);
    writeFileSync(second, settings);
    symlinkSync(first, link);
    const preview = store.claudeProjectTrust();
    expect(preview.trusted).toBe(false);
    expect(preview.files).toEqual([]);
    expect(preview.links).toEqual([{ path: ".claude/settings.json", target: first }]);
    expect(() => store.trustProfile(command.id)).toThrow(/настройки проекта/);
    expect(() => store.assertClaudeProjectTrusted(command)).toThrow(/настройки проекта/);
    rmSync(link);
    symlinkSync(second, link);
    expect(() => store.trustProfile(command.id, preview.revision)).toThrow(/настройки проекта/);
    const confirm = () => store.trustProfile(command.id, store.claudeProjectTrust().revision);
    const saved = confirm();
    expect(saved.trusted).toBe(true);
    expect(store.claudeProjectTrust()).toMatchObject({
      trusted: true, revision: saved.claudeProjectRevision,
      files: [{ path: ".claude/settings.json", hooks: ["PreToolUse"] }],
    });
    const options = await run(claude.id);
    options.assertClaudeProjectTrusted!();
    writeFileSync(second, '{"hooks":{"SessionStart":[]}}');
    expect(store.profile(command.id).trusted).toBe(false);
    expect(() => options.assertClaudeProjectTrusted!()).toThrow(/настройки проекта/);
    writeFileSync(second, settings);
    rmSync(link);
    symlinkSync(first, link);
    expect(store.profile(command.id).trusted).toBe(false);
    expect(store.claudeProjectTrust().files).toEqual([]);
    const current = confirm();
    rmSync(first);
    expect(() => store.assertClaudeProjectTrusted(current)).toThrow(/\.claude\/settings\.json.*не найдена/);
    expect(store.claudeProjectTrust().trusted).toBe(false);
  },
);

it.skipIf(process.platform === "win32")(
  "requires review of newly discovered links inside a trusted directory before saving a profile",
  () => {
    const shared = join(root, "shared");
    mkdirSync(shared);
    symlinkSync(shared, join(root, ".claude"));
    symlinkSync(join(root, "settings"), join(shared, "settings.json"));
    writeFileSync(join(root, "settings"), '{"hooks":{"PreToolUse":[]}}');
    const save = () => store.saveProfile({
      name: "Claude", command: "claude", provider: "claude",
      claudeProjectRevision: store.claudeProjectTrust().revision,
    });
    expect(() => save()).toThrow(/настройки проекта/);
    expect(store.profiles()).toEqual([]);
    const next = store.claudeProjectTrust();
    expect(next.trusted).toBe(false);
    expect(next.links).toHaveLength(2);
    expect(next.files).toEqual([]);
    expect(startAgentTurn).not.toHaveBeenCalled();
    const profile = save();
    expect(profile.trusted).toBe(true);
    expect(store.profiles()).toEqual([profile]);
    store.assertClaudeProjectTrusted(profile);
  },
);
