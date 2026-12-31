import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentProviderDiscovery } from "../src/server/agents/provider-discovery";
import { registerProjectRoutes } from "../src/server/project-routes";
import type { ProjectStore } from "../src/server/project-store";
import { parseCommandWords } from "../src/shared/agent-command";

// Never probe the developer's locally installed agents.
vi.mock("../src/server/agents/executable", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/server/agents/executable")>()),
  agentInstallDirectories: () => [join(process.env.HOME!, ".local/bin")],
}));

describe.skipIf(process.platform === "win32")("agent quick setup", () => {
  let home: string, root: string, bin: string, fallback: string;
  const codex = `
    if [ "$1" = "--version" ]; then echo "codex-cli 0.167.0"; exit 0; fi
    [ "$*" = "login status" ] || exit 5
    echo "Logged in using an API key - fixture-secret" >&2
  `;
  const claude = `
    if [ "$1" = "--version" ]; then echo "2.1.200 (Claude Code)"; exit 0; fi
    if [ "$*" = "auth status" ]; then
      echo "warning: fixture-secret" >&2
      echo '{"loggedIn":false,"email":"private@example.test"}'
      exit 1
    fi
    echo '--input-format --output-format --include-partial-messages --permission-prompt-tool --mcp-config --resume'
  `;
  function install(provider: string, script: string, directory = bin) {
    const file = join(directory, provider);
    writeFileSync(
      file,
      `#!/bin/sh
echo "$*" >> "$HOME/${provider}.log"
${script}
`,
      { mode: 0o755 },
    );
    return file;
  }
  function calls(provider: string) {
    return readFileSync(join(home, provider + ".log"), "utf8")
      .trim()
      .split("\n");
  }
  beforeEach(() => {
    home = realpathSync(mkdtempSync(join(tmpdir(), "miracle-agent's test-")));
    root = join(home, "project");
    bin = join(home, "bin");
    fallback = join(home, ".local/bin");
    for (const dir of [root, bin, fallback])
      mkdirSync(dir, { recursive: true });
    vi.stubEnv("HOME", home);
    vi.stubEnv("PATH", bin);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  it("uses only fixed, noninteractive host commands, coalesces scans and explicitly refreshes", async () => {
    vi.stubEnv("MIRACLE_CONTROL_TOKEN", "fixture-secret");
    install(
      "codex",
      `
      [ "$PWD" = / ] && [ -z "$MIRACLE_CONTROL_TOKEN" ] || exit 3
      ${codex}
    `,
    );
    install("claude", claude);
    const discovery = new AgentProviderDiscovery(root);
    const [list, other] = await Promise.all([
      discovery.list(),
      discovery.list(),
    ]);
    expect(list).toEqual([
      {
        provider: "codex",
        command: "codex",
        version: "0.167.0",
        status: "signed-in",
      },
      {
        provider: "claude",
        command: "claude",
        version: "2.1.200",
        status: "signed-out",
      },
    ]);
    expect(other).toEqual(list);
    expect(await discovery.list()).toEqual(list);
    expect(calls("codex")).toEqual(["--version", "login status"]);
    expect(calls("claude")).toEqual(["--version", "auth status"]);
    install(
      "codex",
      codex.replace(
        "Logged in using an API key - fixture-secret",
        "Not logged in",
      ) + "\nexit 1",
    );
    install(
      "claude",
      claude.replace("false", "true").replace("exit 1", "exit 0"),
    );
    expect((await discovery.list(true)).map((r) => r.status)).toEqual([
      "signed-out",
      "signed-in",
    ]);
  });

  it("skips workspace executables, symlinks and relative PATH entries and quotes a safe fallback", async () => {
    const unsafe = install("claude", "echo unsafe > '$HOME/unsafe'", root);
    symlinkSync(unsafe, join(bin, "claude"));
    symlinkSync(root, join(home, "shadow"));
    const safe = install("claude", claude, fallback);
    vi.stubEnv(
      "PATH",
      [".", "", root, join(home, "shadow"), bin].join(delimiter),
    );
    const [missing, found] = await new AgentProviderDiscovery(root).list();
    expect(missing).toEqual({
      provider: "codex",
      command: "codex",
      status: "missing",
    });
    expect(parseCommandWords(found.command).executable.value).toBe(safe);
    expect(found.status).toBe("signed-out");
    expect(calls("claude")).toEqual(["--version", "auth status"]);
  });

  it("does not mistake an old CLI, unknown login output or an error for a signed-out account", async () => {
    install(
      "codex",
      codex.replace("Logged in using an API key", "configuration error") +
        "\nexit 1",
    );
    install("claude", claude.replace("2.1.200", "2.1.39"));
    const discovery = new AgentProviderDiscovery(root);
    expect((await discovery.list()).map((r) => r.status)).toEqual([
      "unknown",
      "unknown",
    ]);
    expect(calls("claude")).toEqual(["--version"]);
    install("claude", "echo invalid-version-fixture-secret");
    expect((await discovery.list(true))[1]).toEqual({
      provider: "claude",
      command: "claude",
      status: "unknown",
    });
  });

  it("gates custom scans, separates opt-in history and never runs suggested commands", async () => {
    install("custom_agent", "exit 1");
    install("corp-codex", "exit 1");
    install("office", "exit 1");
    install("private-claude", "exit 1", root);
    writeFileSync(join(home, ".zshrc"), "alias cc='custom_agent claude start'\n");
    writeFileSync(join(home, ".bash_history"), [
      "custom_agent claude start --token secret",
      "private-claude",
      "office codex",
      "office codex 'a private prompt'",
      "echo codex",
      "missing codex",
    ].join("\n"));
    const app = Fastify();
    let allowed = false;
    registerProjectRoutes(app, { context: { projectRoot: root } } as ProjectStore, () => {
      if (!allowed) throw Object.assign(new Error("denied"), { statusCode: 403 });
    });
    try {
      const url = "/api/agent-launchers";
      const request = { url: url + "/history", method: "POST" as const, payload: { readHistory: true } };
      expect((await app.inject({ url })).statusCode).toBe(403);
      expect((await app.inject(request)).statusCode).toBe(403);
      allowed = true;
      expect((await app.inject({ ...request, payload: {} })).statusCode).toBe(400);
      expect((await app.inject({ ...request, payload: { readHistory: true, file: "ignored" } })).statusCode).toBe(400);
      const list = await app.inject({ url: url + "?history=1" });
      expect(list.headers["cache-control"]).toBe("no-store");
      expect(list.json()).toEqual([
        { source: "alias", alias: "cc", command: "custom_agent claude start", provider: "claude" },
        { source: "path", command: "corp-codex", provider: "codex" },
        { source: "path", command: "custom_agent" },
      ]);
      const result = await app.inject(request);
      expect(result.headers["cache-control"]).toBe("no-store");
      expect(result.json()).toEqual([{ source: "history", command: "office codex", provider: "codex" }]);
      for (const name of ["custom_agent", "corp-codex", "office"])
        expect(existsSync(join(home, name + ".log"))).toBe(false);
    } finally {
      await app.close();
    }
  });

  it("explains incompatible wrappers without exposing their diagnostic output", async () => {
    install("proxy", "echo private-diagnostic >&2; exit 1");
    const profile = { id: randomUUID(), provider: "codex", command: "proxy codex", trusted: true };
    const app = Fastify();
    registerProjectRoutes(app, {
      context: { projectRoot: root }, profile: () => profile,
    } as unknown as ProjectStore, () => {});
    try {
      const result = await app.inject({
        method: "POST", url: `/api/agent-profiles/${profile.id}/validate`,
      });
      expect(result.statusCode).toBe(400);
      expect(result.body).toContain("Codex app-server");
      expect(result.body).not.toContain("private-diagnostic");
    } finally {
      await app.close();
    }
  });

  it("gates scans and adds login state only to trusted stock CLI validation", async () => {
    install("codex", codex);
    install("claude", claude);
    const profile = {
      id: randomUUID(),
      provider: "claude",
      command: "claude",
      trusted: false,
    };
    const verify = vi.fn();
    const app = Fastify();
    let allowed = false;
    registerProjectRoutes(
      app,
      {
        context: { projectRoot: root },
        profile: () => profile,
        assertClaudeProjectTrusted: verify,
      } as unknown as ProjectStore,
      () => {
        if (!allowed)
          throw Object.assign(new Error("denied"), { statusCode: 403 });
      },
    );
    try {
      const url = "/api/agent-providers";
      expect((await app.inject({ url })).statusCode).toBe(403);
      expect(existsSync(join(home, "claude.log"))).toBe(false);
      allowed = true;
      const response = await app.inject({ url: url + "?refresh=1" });
      expect(response.statusCode).toBe(200);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.body).not.toMatch(/fixture-secret|private@example/);
      const validate = {
        method: "POST" as const,
        url: `/api/agent-profiles/${profile.id}/validate`,
      };
      expect((await app.inject(validate)).statusCode).toBe(403);
      profile.trusted = true;
      const result = await app.inject(validate);
      expect(result.json()).toMatchObject({ authStatus: "signed-out" });
      expect(result.body).not.toMatch(/fixture-secret|private@example/);
      expect(verify).toHaveBeenCalled();
      profile.command = "OTHER=1 claude";
      const custom = await app.inject(validate);
      expect(custom.statusCode).toBe(200);
      expect(custom.json().authStatus).toBeUndefined();
      expect(calls("claude").filter((v) => v === "auth status")).toHaveLength(
        2,
      );
    } finally {
      await app.close();
    }
  });
});
