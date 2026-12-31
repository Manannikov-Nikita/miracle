import {
  chmodSync,
  copyFileSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startAgentTurn } from "../src/server/agents/adapter";
import { LiveAgentSessions } from "../src/server/agents/live-sessions";
import { quoteArg } from "../src/shared/agent-command";

type Ping = {
  pid: number;
  relay: number;
  prompt: string;
  auth: string;
  turns: number;
  init: number;
  threads: number;
  resumed: boolean;
};

describe
  .skipIf(process.platform === "win32")
  .each(["codex", "claude"] as const)("%s live sessions", (provider) => {
  let cwd: string,
    command: string,
    url: string,
    server: Server,
    pool: LiveAgentSessions;
  const calls: Ping[] = [];
  beforeEach(async () => {
    calls.length = 0;
    cwd = realpathSync(mkdtempSync(join(tmpdir(), "miracle-live-")));
    vi.stubEnv("CODEX_HOME", cwd);
    vi.stubEnv("CLAUDE_CONFIG_DIR", cwd);
    const file = join(cwd, provider);
    copyFileSync("tests/fixtures/agents/live-provider.mjs", file);
    chmodSync(file, 0o755);
    command = quoteArg(file);
    pool = new LiveAgentSessions();
    server = createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      const { id, method, params } = JSON.parse(body);
      if (method === "ping")
        calls.push({ ...params, auth: req.headers.authorization });
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ jsonrpc: "2.0", id, result: { ok: true } }));
    });
    await new Promise<void>((ready, reject) =>
      server.once("error", reject).listen(0, "127.0.0.1", ready),
    );
    url = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/mcp";
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await pool.close();
    server.closeAllConnections();
    server.close();
    rmSync(cwd, { recursive: true, force: true });
  });
  function launch(
    prompt: string,
    resumeSessionId?: string,
    chatId = "a",
    model?: string,
    permissionMode?: import("../src/shared/agents").AgentPermissionMode,
  ) {
    const output: string[] = [];
    const turn = startAgentTurn({
      provider,
      command,
      cwd,
      prompt,
      resumeSessionId,
      model,
      permissionMode,
      sessions: { pool, chatId },
      mcp: { url, token: "live-token-" + prompt },
      onEvent: (event) => {
        if (event.type === "message") output.push(event.text);
      },
    });
    return { ...turn, output };
  }
  async function run(...args: Parameters<typeof launch>) {
    const turn = launch(...args);
    const { sessionId } = await turn.completion;
    expect(turn.output).toEqual([args[0]]);
    expect(sessionId).toBe("live-session");
    return sessionId;
  }
  async function stopped({ pid, relay }: Ping) {
    await vi.waitFor(
      () => {
        for (const id of [pid, relay])
          expect(() => process.kill(id, 0)).toThrow(/ESRCH/);
      },
      { timeout: 3000 },
    );
  }
  it("only keeps the parent and relay once every native child has finished", async () => {
    const id = await run("children-done");
    await run("children-foreground", id);
    await run("again", id);
    const { pid, relay } = calls[0];
    expect(calls[1]).toMatchObject({ pid, relay, turns: 2, resumed: false });
    expect(calls[2]).toMatchObject({
      pid, relay, turns: 3, resumed: false, auth: "Bearer live-token-again",
    });
  });
  it.each(["running", "pending", "unknown", "restarted", "late"])(
    "discards the parent if another child is %s",
    async (state) => {
      const id = await run("children-" + state);
      await stopped(calls[0]);
      await run("fresh", id);
      expect(calls[1]).toMatchObject({ turns: 1, resumed: true });
    },
  );
  it("discards full access when the same conversation resumes in manual mode", async () => {
    const id = await run("elevated", undefined, "a", undefined, "full");
    await run("restricted", id, "a", undefined, "manual");
    expect(calls[1].pid).not.toBe(calls[0].pid);
    expect(calls[1]).toMatchObject({ turns: 1, resumed: true });
    await stopped(calls[0]);
  });
  it("reuses a provider and relay only in the same chat and rotates the HTTP credential", async () => {
    const a = await run("first");
    await run("second", a);
    // Deliberately use the same provider session ID in two independent chats.
    await run("other", a, "b");
    await run("third", a);
    expect(calls.map((c) => c.auth)).toEqual(
      ["first", "second", "other", "third"].map(
        (p) => "Bearer live-token-" + p,
      ),
    );
    const { pid, relay } = calls[0];
    expect(calls[1]).toMatchObject({ pid, relay, turns: 2, resumed: false });
    expect(calls[2].pid).not.toBe(pid);
    expect(calls[2].relay).not.toBe(relay);
    expect(calls[3]).toMatchObject({ pid, relay, turns: 3, resumed: false });
    if (provider === "codex")
      expect(calls[3]).toMatchObject({ init: 1, threads: 1 });
    await run("changed", a, "a", "other-model");
    expect(calls[4]).toMatchObject({ turns: 1, resumed: true });
    await stopped(calls[0]);
    await pool.close();
    await Promise.all([stopped(calls[2]), stopped(calls[4])]);
  });
  if (provider === "codex")
    it("rechecks configuration before sending another prompt to a live process", async () => {
      const session = await run("first");
      writeFileSync(join(cwd, "invalid-config"), "");
      await expect(launch("blocked", session).completion).rejects.toMatchObject({
        code: "AGENT_CONFIGURATION_INVALID",
      });
      await stopped(calls[0]);
      expect(calls).toHaveLength(1);
    });
  it("discards interrupted and crashed sessions without replaying their input", async () => {
    const a = await run("first");
    const pending = launch("wait", a);
    const rejected = expect(pending.completion).rejects.toMatchObject({
      code: "AGENT_CANCELLED",
    });
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    await pending.cancel();
    await rejected;
    await stopped(calls[0]);
    await expect(launch("crash", a).completion).rejects.toThrow();
    await stopped(calls[2]);
    await run("recovered", a);
    expect(calls[3]).toMatchObject({ turns: 1, resumed: true });
    expect(calls.map((c) => c.prompt)).toEqual([
      "first",
      "wait",
      "crash",
      "recovered",
    ]);
  });
  it("expires idle processes and restores the session on the next message", async () => {
    pool = new LiveAgentSessions(50);
    const a = await run("first");
    await stopped(calls[0]);
    await run("again", a);
    expect(calls[1]).toMatchObject({ turns: 1, resumed: true });
  });
  it("evicts old chats at capacity and reopens after a credential change", async () => {
    pool = new LiveAgentSessions(30_000, 1);
    const a = await run("first");
    const b = await run("second", a, "b");
    await stopped(calls[0]);
    writeFileSync(
      join(cwd, provider === "codex" ? "auth.json" : ".credentials.json"),
      "{}",
    );
    await run("new-login", b, "b");
    await stopped(calls[1]);
    expect(calls[2]).toMatchObject({ turns: 1, resumed: true });
  });
});
