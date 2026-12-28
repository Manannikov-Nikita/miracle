import { randomUUID } from "node:crypto";
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { Database, migrate } from "../src/server/db.js";
import { SecretBox } from "../src/server/secrets.js";
import { ProjectStore } from "../src/server/project-store.js";
import { registerProjectRoutes } from "../src/server/project-routes.js";
import { discoverMcpSources } from "../src/server/agents/mcp-sources.js";
import { validateAgentCommand } from "../src/server/agents/adapter.js";
import { resolveProfileMcp } from "../src/server/agents/mcp-launch.js";
import {
  claudeLinkKey,
  readClaudeProject,
} from "../src/server/agents/claude-project.js";

let base: string, home: string, project: string;
const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "miracle-mcp-sources-")));
  home = join(base, "home");
  project = join(base, "project");
  mkdirSync(home);
  mkdirSync(project);
  vi.stubEnv("HOME", home);
  vi.stubEnv("CODEX_HOME", join(home, ".codex"));
  vi.stubEnv("CLAUDE_CONFIG_DIR", undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(base, { recursive: true, force: true });
});

function fixture(code: string) {
  const path = join(base, "fake cli.mjs");
  writeFileSync(path, code);
  return quote(process.execPath) + " " + quote(path);
}
const unavailable = { code: "AGENT_MCP_SOURCES_UNAVAILABLE", statusCode: 400 };

it("uses the Codex launcher only for mcp list and returns only safe names, transports and enabled state", async () => {
  vi.stubEnv("MIRACLE_AGENT_MCP_TOKEN", "private");
  vi.stubEnv("MIRACLE_CONTROL_TOKEN", "private");
  const cli = fixture(`
    import assert from "node:assert/strict";
    assert.equal(process.env.FIXTURE,"yes");
    assert.equal(process.env.MIRACLE_AGENT_MCP_TOKEN,undefined);
    assert.equal(process.env.MIRACLE_CONTROL_TOKEN,undefined);
    assert.equal(process.cwd(),${JSON.stringify(project)});
    assert.deepEqual(process.argv.slice(2), ["shim", "mcp", "list", "--json", "-c", "mcp_servers.data.enabled=false", "-c", "model=\\"small\\""]);
    console.log(JSON.stringify([
      {name:"data",enabled:false,transport:{type:"stdio",command:"confidential",args:["dummy-token"]}},
      {name:"docs",enabled:true,transport:{type:"streamable_http",url:"https://example.test?token=dummy-token",http_headers:{"Authorization":"Bearer dummy-token"}}},
      {name:"archive",enabled:true,transport:{type:"unsupported"}},
      ...["MIRACLE","__proto__","prototype","constructor","not.valid","x".repeat(65),"bad name"].map(name=>({name,enabled:true}))
    ]));
  `);
  const result = await discoverMcpSources(
    "codex",
    "FIXTURE=yes " +
      cli +
      " shim --config=mcp_servers.data.enabled=false -m small --strict-config",
    project,
  );
  expect(result).toEqual([
    { name: "archive", enabled: true, type: "other" },
    { name: "data", enabled: false, type: "stdio" },
    { name: "docs", enabled: true, type: "http" },
  ]);
});

it.each([
  "process.stderr.write('some-private-value'); process.exitCode = 1",
  "console.log('some-private-value')",
  "console.log(JSON.stringify({message:'some-private-value'}))",
  "console.log(JSON.stringify([{name:'ok',payload:'x'.repeat(2*1024*1024)}]))",
  "console.log(JSON.stringify(Array.from({length:1025},(_,i)=>({name:'server'+i,enabled:true}))))",
])("bounds invalid output and hides CLI diagnostics %s", async (code) => {
  const result = discoverMcpSources(
    "codex",
    "API_TOKEN=some-private-value " + fixture(code),
    project,
  );
  await expect(result).rejects.toMatchObject(unavailable);
  await expect(result).rejects.not.toThrow(
    /some-private-value|fake cli|payload/,
  );
});

it("never echoes a failing executable, invalid command or cancellation reason", async () => {
  for (const suffix of ["", " --config=private-value"]) {
    const result = discoverMcpSources(
      "codex",
      quote(join(base, "private-value")) + suffix,
      project,
    );
    await expect(result).rejects.toMatchObject(unavailable);
    await expect(result).rejects.not.toThrow(/private-value/);
  }
  const stopped = AbortSignal.abort(new Error("private-value"));
  for (const provider of ["codex", "claude"] as const) {
    await expect(
      discoverMcpSources(provider, "broken", project, stopped),
    ).rejects.toMatchObject({
      code: "AGENT_CANCELLED",
      message: "Запрос отменён",
    });
  }
});

it.each(["signal", "timeout"])("stops a hanging CLI on %s", async (cause) => {
  const cli = fixture(`
   import {writeFileSync} from "node:fs";
   process.on("SIGTERM",()=>{writeFileSync("stopped","");process.exit(0)});
   writeFileSync("started","");
   setInterval(()=>{},100);
 `);
  const controller = new AbortController();
  const timeout = new AbortController();
  vi.spyOn(AbortSignal, "timeout").mockImplementation(() => timeout.signal);
  const result = discoverMcpSources("codex", cli, project, controller.signal);
  try {
    await vi.waitFor(
      () => expect(existsSync(join(project, "started"))).toBe(true),
      { timeout: 2500 },
    );
    (cause === "signal" ? controller : timeout).abort();
    await expect(result).rejects.toMatchObject(
      cause === "signal" ? { code: "AGENT_CANCELLED" } : unavailable,
    );
    if (process.platform !== "win32")
      expect(existsSync(join(project, "stopped"))).toBe(true);
  } finally {
    controller.abort();
    await result.catch(() => {});
  }
});

it("reads Claude user, project and local metadata in precedence order without executing Claude or MCP", async () => {
  const marker = join(project, "started");
  const cli = fixture(
    "import {writeFileSync} from 'node:fs'; writeFileSync(" +
      JSON.stringify(marker) +
      ",'')",
  );
  writeFileSync(
    join(home, ".claude.json"),
    JSON.stringify({
      oauthAccount: { token: "fixture-secret" },
      mcpServers: {
        local: { command: "hidden" },
        docs: { command: "hidden" },
        support: { type: "sse", url: "https://example.test" },
      },
      projects: {
        [project]: {
          disabledMcpServers: ["support"],
          mcpServers: {
            local: {
              type: "streamable-http",
              url: "https://example.test",
              headers: { "X-Auth": "fixture-secret" },
            },
          },
        },
      },
    }),
  );
  mkdirSync(join(home, ".claude"));
  writeFileSync(
    join(home, ".claude", "settings.json"),
    JSON.stringify({
      enabledMcpjsonServers: ["docs", "blocked"],
      deniedMcpServers: [{ serverName: "blocked" }],
    }),
  );
  writeFileSync(
    join(project, ".mcp.json"),
    JSON.stringify({
      mcpServers: {
        local: { command: "hidden" },
        docs: { type: "http", url: "https://example.test" },
        blocked: { command: "fake-bin" },
        untrusted: { command: process.execPath, args: ["fake-cli"] },
        miracle: { command: "ignored" },
      },
    }),
  );
  mkdirSync(join(project, ".claude"));
  writeFileSync(
    join(project, ".claude", "settings.json"),
    JSON.stringify({ enableAllProjectMcpServers: true }),
  );
  expect(await discoverMcpSources("claude", cli, project)).toEqual([
    { name: "blocked", enabled: false, type: "stdio" },
    { name: "docs", enabled: true, type: "http" },
    { name: "local", enabled: true, type: "http" },
    { name: "support", enabled: false, type: "sse" },
    { name: "untrusted", enabled: false, type: "stdio" },
  ]);
  expect(existsSync(marker)).toBe(false);
});

it("isolates custom Claude homes including env-prefixed commands and honors explicit rejections", async () => {
  const dir = join(base, "other home");
  mkdirSync(dir);
  writeFileSync(join(home, ".claude.json"), "must not be read");
  writeFileSync(
    join(dir, ".claude.json"),
    JSON.stringify({
      mcpServers: { data: { command: "fake", env: { token: "private" } } },
    }),
  );
  writeFileSync(
    join(dir, "settings.json"),
    JSON.stringify({ enableAllProjectMcpServers: true }),
  );
  writeFileSync(
    join(project, ".mcp.json"),
    JSON.stringify({
      mcpServers: { ignored: { type: "http", url: "https://example.test" } },
    }),
  );
  mkdirSync(join(project, ".claude"));
  writeFileSync(
    join(project, ".claude", "settings.local.json"),
    JSON.stringify({ disabledMcpjsonServers: ["ignored"] }),
  );
  for (const prefix of [
    "",
    "env -u EXAMPLE ",
    "/usr/bin/env CLAUDE_CONFIG_DIR=invalid env --unset=CLAUDE_CONFIG_DIR -- ",
  ]) {
    const result = await discoverMcpSources(
      "claude",
      prefix + "CLAUDE_CONFIG_DIR=" + quote(dir) + " fake",
      project,
    );
    expect(result).toEqual([
      { name: "data", enabled: true, type: "stdio" },
      { name: "ignored", enabled: false, type: "http" },
    ]);
  }
});

it("does not accept symbolic links, hard links, over-size files or invalid JSON as Claude declarations", async () => {
  const original = join(base, "private.json");
  writeFileSync(
    original,
    JSON.stringify({ mcpServers: { secret: { command: "sensitive" } } }),
  );
  const config = join(project, ".mcp.json");
  const read = () => discoverMcpSources("claude", "fake", project);
  expect(await read()).toEqual([]);
  symlinkSync(original, config);
  await expect(read()).rejects.toMatchObject(unavailable);
  rmSync(config);
  linkSync(original, config);
  await expect(read()).rejects.toMatchObject(unavailable);
  rmSync(config);
  writeFileSync(config, "sensitive");
  const malformed = read();
  await expect(malformed).rejects.toMatchObject(unavailable);
  await expect(malformed).rejects.not.toThrow(/private.json|sensitive|secret/);
  truncateSync(config, 2 * 1024 * 1024 + 1);
  await expect(read()).rejects.toMatchObject(unavailable);
  rmSync(config);
  symlinkSync(home, join(project, ".claude"), "junction");
  await expect(read()).rejects.toMatchObject(unavailable);
});

it.skipIf(process.platform === "win32")(
  "uses only approved Claude project links for MCP policies and rejects retargeting",
  async () => {
    const config = join(base, "shared");
    const target = join(base, "policy");
    mkdirSync(config);
    symlinkSync(config, join(project, ".claude"));
    writeFileSync(
      join(home, ".claude.json"),
      JSON.stringify({
        mcpServers: { docs: { command: "secret" }, api: { command: "secret" } },
      }),
    );
    writeFileSync(
      join(config, "settings.json"),
      JSON.stringify({ disabledMcpServers: ["docs"] }),
    );
    writeFileSync(
      target,
      JSON.stringify({ disabledMcpServers: ["api"], token: "secret" }),
    );
    const local = join(config, "settings.local.json");
    symlinkSync(target, local);
    const preview = readClaudeProject(project);
    const review = readClaudeProject(
      project,
      new Set(preview.links!.map(claudeLinkKey)),
    );
    const read = (links?: typeof preview.links) =>
      discoverMcpSources("claude", "fake", project, undefined, links);
    await expect(read()).rejects.toMatchObject(unavailable);
    await expect(read(preview.links)).rejects.toMatchObject(unavailable);
    await expect(read(review.links)).resolves.toEqual([
      { name: "api", enabled: false, type: "stdio" },
      { name: "docs", enabled: false, type: "stdio" },
    ]);
    const replacement = join(base, "other");
    writeFileSync(replacement, "{}");
    rmSync(local);
    symlinkSync(replacement, local);
    await expect(read(review.links)).rejects.toMatchObject(unavailable);
    rmSync(join(project, ".claude"));
    symlinkSync(home, join(project, ".claude"));
    await expect(read(review.links)).rejects.toMatchObject(unavailable);
  },
);

it.skipIf(process.platform === "win32")(
  "does not extend Claude project consent to .mcp.json or user settings",
  async () => {
    const target = join(base, "config.json");
    writeFileSync(target, "{}");
    mkdirSync(join(home, ".claude"));
    mkdirSync(join(project, ".claude"));
    symlinkSync(target, join(project, ".claude", "settings.json"));
    const { links } = readClaudeProject(project);
    const read = () =>
      discoverMcpSources("claude", "fake", project, undefined, links);
    await expect(read()).resolves.toEqual([]);
    for (const file of [
      join(home, ".claude.json"),
      join(home, ".claude", "settings.json"),
      join(project, ".mcp.json"),
    ]) {
      symlinkSync(target, file);
      await expect(read()).rejects.toMatchObject(unavailable);
      rmSync(file);
    }
  },
);

it.skipIf(process.platform === "win32")(
  "passes fresh project trust to Claude MCP launch and command validation",
  async () => {
    const target = join(base, "policy.json");
    writeFileSync(target, "{}");
    mkdirSync(join(project, ".claude"));
    symlinkSync(target, join(project, ".claude", "settings.json"));
    const grants = new Set(
      readClaudeProject(project).links!.map(claudeLinkKey),
    );
    const review = {
      ...readClaudeProject(project, grants),
      trusted: true,
      root: project,
    };
    const cli =
      fixture(`console.log(process.argv.includes("--version") ? "test-version" :
    "--input-format --output-format --include-partial-messages --permission-prompt-tool --mcp-config --resume")`);
    const settings = {
      servers: [
        {
          name: "docs",
          type: "stdio" as const,
          command: "fixture",
          enabled: true,
        },
      ],
      disabled: [],
    };
    await expect(
      resolveProfileMcp("claude", cli, project, settings, undefined, () => ({
        ...review,
        trusted: false,
      })),
    ).rejects.toMatchObject(unavailable);
    await expect(
      resolveProfileMcp(
        "claude",
        cli,
        project,
        settings,
        undefined,
        () => review,
      ),
    ).resolves.toMatchObject(settings);
    await expect(
      validateAgentCommand("claude", cli, project, settings, () => review),
    ).resolves.toMatchObject({ version: "test-version" });
  },
);

it.skipIf(process.platform === "win32")(
  "gates the Claude MCP inventory route on the currently trusted destination",
  async () => {
    vi.stubEnv("MIRACLE_INSTALL_ROOT", join(base, "install"));
    const dataDir = join(base, "data");
    const db = new Database(dataDir);
    migrate(db, () => {});
    const store = new ProjectStore(db, new SecretBox(Buffer.alloc(32, 1)), {
      projectRoot: project,
      dataDir,
      workspaceId: randomUUID(),
      instanceId: randomUUID(),
    });
    const app = Fastify();
    try {
      registerProjectRoutes(app, store, () => {});
      mkdirSync(join(project, ".claude"));
      const path = join(project, ".claude", "settings.json");
      const target = join(base, "settings.json");
      writeFileSync(
        target,
        JSON.stringify({ disabledMcpServers: ["docs"], token: "secret" }),
      );
      writeFileSync(
        join(home, ".claude.json"),
        JSON.stringify({ mcpServers: { docs: { command: "secret" } } }),
      );
      symlinkSync(target, path);
      const profile = store.saveProfile({
        name: "Claude",
        command: "fake",
        provider: "claude",
        claudeProjectRevision: store.claudeProjectTrust().revision,
      });
      const url = `/api/agent-profiles/${profile.id}/mcp-sources`;
      const ok = await app.inject({ url });
      expect(ok.statusCode).toBe(200);
      expect(ok.json()).toEqual({
        servers: [{ name: "docs", enabled: false, type: "stdio" }],
      });
      rmSync(path);
      const other = join(base, "other.json");
      writeFileSync(other, "{}");
      symlinkSync(other, path);
      const changed = await app.inject({ url });
      expect(changed.statusCode).toBe(409);
      expect(changed.json().code).toBe("AGENT_CLAUDE_PROJECT_CHANGED");
    } finally {
      await app.close();
      store.close();
      db.close();
    }
  },
);
