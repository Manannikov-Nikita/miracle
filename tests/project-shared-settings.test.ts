import { randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { writeAgentFile } from "../src/server/agents/project-tools";
import { buildApp } from "../src/server/app";
import { Database, migrate } from "../src/server/db";
import { ProjectStore } from "../src/server/project-store";
import { SecretBox } from "../src/server/secrets";
import { readProjectSettings } from "../src/server/shared-settings";
import { MAX_SHARED_SETTINGS_BYTES } from "../src/shared/shared-settings";
import { defaultFonts } from "../src/shared/font-preferences";

const host = "127.0.0.1:5178";
const encryptionKey = Buffer.alloc(32, 1);
const sqlFormat = { general: { keywordCase: "lower" } };
const palettes = {
  colors: [{ id: "ink", name: "Чернила", color: "#123ABC" }],
  sets: [{ id: "sky", name: "Небо", colors: ["#123abc", "#abcdef"] }],
};
const settings = { version: 1, sqlFormat, palettes };
let dir: string, projectRoot: string, dataDir: string, file: string;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "miracle-shared-settings-")));
  vi.stubEnv("MIRACLE_INSTALL_ROOT", join(dir, "install"));
  projectRoot = join(dir, "project");
  dataDir = join(projectRoot, ".miracle");
  mkdirSync(dataDir, { recursive: true });
  file = join(projectRoot, ".mir");
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

async function openProject(storage = dataDir) {
  const app = await buildApp({
    projectRoot,
    dataDir: storage,
    encryptionKey,
    serveStatic: false,
    appOrigin: "http://" + host,
  });
  const session = await app.inject({ url: "/api/session", headers: { host } });
  const cookie = String(session.headers["set-cookie"]).split(";")[0]!;
  const shared = async () => {
    const res = await app.inject({
      url: "/api/settings/shared",
      headers: { host, cookie },
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json();
  };
  const post = (
    payload: object,
    headers: Record<string, string> = {
      cookie,
      "x-csrf-token": session.json().csrfToken,
    },
  ) =>
    app.inject({
      method: "POST",
      url: "/api/settings/shared",
      headers: { host, ...headers },
      payload,
    });
  return { app, session, shared, post, cookie };
}

it("reads only the root .mir in the session and requires a session to refresh settings", async () => {
  for (const path of [
    join(dataDir, "settings.json"),
    join(projectRoot, ".miracle.json"),
    join(dataDir, ".mir"),
  ])
    writeFileSync(path, JSON.stringify(settings));
  const { app, session, shared } = await openProject(join(dir, "storage"));
  try {
    expect(session.statusCode, session.body).toBe(200);
    expect(session.json().sharedSettings).toEqual({});
    expect(await shared()).toEqual({});
    const anonymous = await app.inject({
      url: "/api/settings/shared",
      headers: { host },
    });
    expect(anonymous.statusCode).toBe(401);
    writeFileSync(file, JSON.stringify({ version: 1, palettes }));
    expect(await shared()).toEqual({
      source: ".mir",
      settings: { version: 1, palettes },
    });
  } finally {
    await app.close();
  }
});

it("preserves project role overrides when adding personal sections to .mir", async () => {
  const colorRoles = { accent: "#12AbCD", themes: { miracle: { card: "#223344" } } };
  writeFileSync(file, JSON.stringify({ version: 1, colorRoles }));
  const { app, session, post } = await openProject();
  try {
    expect(session.json().sharedSettings.settings).toEqual({ version: 1, colorRoles });
    const result = await post(settings);
    expect(result.statusCode, result.body).toBe(200);
    expect(result.json().settings).toEqual({ ...settings, colorRoles });
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ ...settings, colorRoles });
    expect((await post({ version: 1, colorRoles })).statusCode).toBe(409);
  } finally {
    await app.close();
  }
});

it("creates .mir for an authorized request and announces only its file metadata", async () => {
  const { app, post, cookie, shared } = await openProject();
  try {
    expect((await post(settings, {})).statusCode).toBe(401);
    expect((await post(settings, { cookie })).statusCode).toBe(403);
    for (const invalid of [
      { version: 1 },
      { ...settings, path: "other.json" },
      { ...settings, palettes: { ...palettes, charts: [] } },
      { ...settings, fonts: { code: "unknown" } },
      { ...settings, sqlFormat: { general: { data: [] } } },
    ])
      expect((await post(invalid)).statusCode).toBe(400);
    expect(existsSync(file)).toBe(false);
    expect(existsSync(join(projectRoot, "other.json"))).toBe(false);

    const res = await post(settings);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ source: ".mir", settings });
    expect(await shared()).toEqual(res.json());
    const text = readFileSync(file, "utf8");
    expect(text).toBe(JSON.stringify(settings, null, 2) + "\n");
    const events = app.miracle.db.query(
      "SELECT payload FROM project_events WHERE type='project.file.changed'",
    ).rows;
    expect(events.map((row) => JSON.parse(row.payload))).toEqual([
      {
        path: ".mir",
        revision: expect.stringMatching(/^[a-f0-9]{64}$/),
        size: Buffer.byteLength(text),
      },
    ]);
  } finally {
    await app.close();
  }
});

it("appends only absent sections, preserving sparse values and rejecting mixed conflicts atomically", async () => {
  const fonts = { code: "fira" };
  const original = { version: 1, fonts };
  const raw = "\uFEFF" + JSON.stringify(original);
  writeFileSync(file, raw);
  const { app, post, shared } = await openProject();
  try {
    const mixed = await post({ version: 1, fonts: defaultFonts, sqlFormat });
    expect(mixed.statusCode).toBe(409);
    expect(readFileSync(file, "utf8")).toBe(raw);
    const res = await post(settings);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({
      source: ".mir",
      settings: { ...settings, fonts: { ...defaultFonts, ...fonts } },
    });
    expect(await shared()).toEqual(res.json());
    const updated = readFileSync(file, "utf8");
    expect(JSON.parse(updated)).toEqual({ ...settings, fonts });
    for (const section of [{ sqlFormat }, { palettes }])
      expect((await post({ version: 1, ...section })).statusCode).toBe(409);
    expect(readFileSync(file, "utf8")).toBe(updated);
  } finally {
    await app.close();
  }
});

it("refuses to replace a broken file, symlink or directory and checks the final formatted size", async () => {
  const { app, post } = await openProject();
  try {
    const addition = { version: 1, sqlFormat };
    writeFileSync(file, "private-marker {");
    const broken = await post(addition);
    expect(broken.statusCode).toBe(409);
    expect(broken.body).not.toContain("private-marker");
    expect(readFileSync(file, "utf8")).toBe("private-marker {");
    const sets = Array.from({ length: 900 }, (_, i) => ({
      id: String(i),
      name: "Set",
      colors: Array(64).fill("#123456"),
    }));
    const compact = JSON.stringify({
      version: 1,
      palettes: { colors: [], sets },
    });
    writeFileSync(file, compact);
    expect((await post(addition)).statusCode).toBe(413);
    expect(readFileSync(file, "utf8")).toBe(compact);
    unlinkSync(file);
    const outside = join(dir, "outside.json");
    const raw = JSON.stringify({ version: 1, palettes });
    writeFileSync(outside, raw);
    symlinkSync(outside, file);
    expect((await post(addition)).statusCode).toBe(403);
    expect(lstatSync(file).isSymbolicLink()).toBe(true);
    expect(readFileSync(outside, "utf8")).toBe(raw);
    unlinkSync(file);
    mkdirSync(file);
    expect((await post(addition)).statusCode).toBe(400);
    expect(lstatSync(file).isDirectory()).toBe(true);
  } finally {
    await app.close();
  }
});

it("reports atomic replacements and removal without copying settings into the event log", async () => {
  writeFileSync(file, JSON.stringify(settings));
  const { app, session, shared } = await openProject();
  const notifications = () =>
    app.miracle.db
      .query(
        "SELECT payload FROM project_events WHERE type='settings.shared.changed' ORDER BY id",
      )
      .rows.map((row) => JSON.parse(row.payload));
  try {
    expect(session.json().sharedSettings).toEqual({ source: ".mir", settings });
    expect(await shared()).toEqual({ source: ".mir", settings });

    const next = { version: 1, sqlFormat };
    writeFileSync(file + ".tmp", JSON.stringify(next));
    renameSync(file + ".tmp", file);
    await vi.waitFor(() => expect(notifications()).toEqual([{}]), {
      timeout: 3000,
    });
    expect(await shared()).toEqual({ source: ".mir", settings: next });

    unlinkSync(file);
    await vi.waitFor(() => expect(notifications()).toEqual([{}, {}]), {
      timeout: 3000,
    });
    expect(await shared()).toEqual({});
  } finally {
    await app.close();
  }
});

it("keeps the project usable without leaking malformed content or applying partial settings", async () => {
  writeFileSync(file, "private-marker {");
  const { app, session, shared } = await openProject();
  try {
    expect(session.statusCode).toBe(200);
    const rejected = { source: ".mir", error: expect.any(String) };
    expect(session.json().sharedSettings).toEqual(rejected);
    expect(session.body).not.toContain("private-marker");
    writeFileSync(
      file,
      JSON.stringify({ ...settings, sqlFormat: { "private-marker": {} } }),
    );
    const invalid = await shared();
    expect(invalid).toEqual(rejected);
    expect(invalid.error).not.toContain("private-marker");
    writeFileSync(file, JSON.stringify(settings));
    expect(await shared()).toEqual({ source: ".mir", settings });
  } finally {
    await app.close();
  }
});

it("rejects links, directories and oversized .mir files even with valid JSON", () => {
  const outside = join(dir, "outside.json");
  const json = JSON.stringify(settings);
  const rejected = { source: ".mir", error: expect.any(String) };
  writeFileSync(outside, json);
  symlinkSync(outside, file);
  expect(readProjectSettings({ projectRoot, dataDir })).toEqual(rejected);
  unlinkSync(file);
  writeFileSync(
    file,
    json + " ".repeat(MAX_SHARED_SETTINGS_BYTES - Buffer.byteLength(json) + 1),
  );
  expect(readProjectSettings({ projectRoot, dataDir })).toEqual(rejected);
  unlinkSync(file);
  mkdirSync(file);
  expect(readProjectSettings({ projectRoot, dataDir })).toEqual(rejected);
});

it("rechecks the project's SQL rules on every agent write and keeps personal rules for palettes alone", () => {
  const db = new Database(dataDir);
  migrate(db, () => {});
  const store = new ProjectStore(db, new SecretBox(encryptionKey), {
    projectRoot,
    dataDir,
    workspaceId: randomUUID(),
    instanceId: randomUUID(),
  });
  try {
    const profile = store.saveProfile({
      name: "Test",
      provider: "codex",
      command: "codex",
    });
    const actor = {
      chatId: store.createChat({ profileId: profile.id }).id,
      turnId: randomUUID(),
      isActive: () => true,
    };
    const personal = { general: { keywordCase: "preserve" } } as const;
    const write = (path: string) => {
      store.work.runAs(actor, () =>
        writeAgentFile(
          store,
          { path, baseRevision: null, content: "SeLeCt 1" },
          personal,
        ),
      );
      return readFileSync(join(projectRoot, path), "utf8");
    };
    expect(write("personal.sql")).toBe("SeLeCt 1");
    writeFileSync(file, JSON.stringify(settings));
    expect(write("project.sql")).toBe("select 1");
    writeFileSync(file, JSON.stringify({ version: 1, palettes }));
    expect(write("palettes.sql")).toBe("SeLeCt 1");
  } finally {
    store.close();
    db.close();
  }
});
