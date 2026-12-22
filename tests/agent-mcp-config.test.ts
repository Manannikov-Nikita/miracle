import { beforeEach, expect, it, vi } from "vitest";
import {
  claudeMcpOverrides,
  codexMcpOverrides,
  profileMcpSecrets,
  resolveProfileMcp,
} from "../src/server/agents/mcp-launch";
import { normalizeMcpSettings } from "../src/server/agents/mcp-settings";
import { discoverMcpSources } from "../src/server/agents/mcp-sources";
import { sanitizeAgentEvent } from "../src/server/agents/transport";

vi.mock("../src/server/agents/mcp-sources", () => ({
  discoverMcpSources: vi.fn(),
}));

const http = {
  name: "docs",
  type: "http" as const,
  enabled: true,
  url: "https://example.test/mcp",
};
const local = {
  name: "local",
  type: "stdio" as const,
  enabled: true,
  command: "node my-tools.mjs",
};
const settings = { servers: [http, local], disabled: ["legacy", "stale"] };

beforeEach(() => {
  vi.mocked(discoverMcpSources)
    .mockReset()
    .mockResolvedValue([{ name: "legacy", type: "stdio", enabled: true }]);
});

it.each([
  { ...http, name: "MIRACLE" },
  { ...http, name: "__proto__" },
  { ...http, name: "another.name" },
  { ...http, tokenEnv: "MIRACLE_AGENT_MCP_TOKEN" },
  { ...http, tokenEnv: "KEY=value" },
  { ...http, token: "literal" },
  { ...http, url: "ftp://example.test" },
  { ...http, url: "https://admin:pass@example.test" },
  { ...http, url: "https://example.test/mcp?token=literal" },
  { ...local, env: ["MIRACLE_INSTALL_ROOT"] },
  { ...local, command: "node server.js | node read.js" },
  { ...local, command: "TOKEN=x node server.js" },
  { ...local, command: "node server.js --token literal" },
  { ...local, command: "node server.js '${MIRACLE_AGENT_MCP_TOKEN}'" },
])("rejects unsafe or invalid MCP connection %#", (server) => {
  expect(() =>
    normalizeMcpSettings("codex", { servers: [server], disabled: [] }),
  ).toThrow();
});

it("reserves unique server names across additions and CLI overrides", () => {
  expect(() =>
    normalizeMcpSettings("codex", { ...settings, disabled: ["DOCS"] }),
  ).toThrow(/повторяться/);
  expect(() =>
    normalizeMcpSettings("codex", { ...settings, exclusive: true }),
  ).toThrow(/Codex/);
});

it("omits stale Codex overrides and never merges into an inherited server", async () => {
  const resolved = await resolveProfileMcp("codex", "codex", ".", settings);
  expect(resolved?.disabled).toEqual(["legacy"]);
  expect(codexMcpOverrides(resolved, true)).toEqual([
    "-c",
    "mcp_servers.legacy.enabled=false",
  ]);
  await expect(
    resolveProfileMcp("codex", "codex", ".", {
      servers: [{ ...http, name: "legacy" }],
      disabled: [],
    }),
  ).rejects.toThrow(/уже есть в CLI/);
});

it("checks environment variables only for enabled servers", async () => {
  const server = { ...http, tokenEnv: "FIXTURE_MISSING_TOKEN" };
  vi.stubEnv("FIXTURE_MISSING_TOKEN", undefined);
  try {
    await expect(
      resolveProfileMcp("codex", "codex", ".", {
        servers: [server],
        disabled: [],
      }),
    ).rejects.toThrow(/FIXTURE_MISSING_TOKEN/);
    await resolveProfileMcp("codex", "codex", ".", {
      servers: [{ ...server, enabled: false }],
      disabled: [],
    });
    expect(discoverMcpSources).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllEnvs();
  }
});

it("reads env launcher overrides and masks short secrets without corrupting events", async () => {
  const resolved = await resolveProfileMcp(
    "claude",
    "env FIXTURE_TOKEN=a DB_PASS=short-pass claude",
    ".",
    {
      servers: [
        { ...http, tokenEnv: "FIXTURE_TOKEN" },
        { ...local, env: ["DB_PASS"] },
      ],
      disabled: [],
      exclusive: true,
    },
  );
  const secrets = profileMcpSecrets(resolved, {
    FIXTURE_TOKEN: "a",
    DB_PASS: "short-pass",
  });
  expect(
    sanitizeAgentEvent({ type: "message", text: "short-pass a" }, secrets),
  ).toMatchObject({ type: "message", text: "<redacted> <redacted>" });
  expect(
    sanitizeAgentEvent({ type: "session", sessionId: "a-session" }, secrets),
  ).toEqual({ type: "session", sessionId: "a-session" });
});

it("preserves Claude custom settings and keeps exclusive mode independent", async () => {
  const command = "claude --settings custom.json";
  await expect(
    resolveProfileMcp("claude", command, ".", settings),
  ).rejects.toThrow(/--settings/);
  const strict = await resolveProfileMcp("claude", command, ".", {
    ...settings,
    exclusive: true,
  });
  const strictArgs = claudeMcpOverrides("http://localhost", strict);
  expect(strictArgs).toContain("--strict-mcp-config");
  expect(strictArgs).not.toContain("--settings");
  expect(discoverMcpSources).not.toHaveBeenCalled();
  const args = claudeMcpOverrides("http://localhost", settings);
  expect(args[0]).toBe("--settings");
  expect(JSON.parse(args[1])).toEqual({
    deniedMcpServers: [{ serverName: "legacy" }, { serverName: "stale" }],
  });
});
