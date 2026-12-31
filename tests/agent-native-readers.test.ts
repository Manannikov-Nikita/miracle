import { expect, it } from "vitest";
import { claudeChatArgs } from "../src/shared/agent-launch";
import {
  supportsNativeReads,
  type AgentAdapterOptions,
} from "../src/server/agents/adapter";
import { LiveAgentSessions } from "../src/server/agents/live-sessions";
import { buildAgentCommand } from "../src/server/agents/command";
import { codexWorkerContextArgs } from "../src/server/agents/codex";

const options: AgentAdapterOptions = {
  command: "codex",
  provider: "codex",
  cwd: "/tmp",
  prompt: "read",
  sessions: { chatId: "test", pool: new LiveAgentSessions() },
  mcp: { url: "http://127.0.0.1:8080", token: "test" },
  onNativeReads() {},
  onEvent() {},
};
const claude = { ...options, command: "claude", provider: "claude" as const };
it("omits automatic catalogues only on compatible direct worker launches", () => {
  const version = "codex-cli 0.167.0";
  const direct = buildAgentCommand("codex", "codex");
  expect(codexWorkerContextArgs(direct, version)).toEqual([]);
  for (const mode of ["read", "edit"] as const) {
    expect(codexWorkerContextArgs(direct, version, mode)).toEqual([
      "-c",
      "skills.include_instructions=false",
      "-c",
      "include_apps_instructions=false",
      "-c",
      "include_collaboration_mode_instructions=false",
    ]);
    for (const old of [
      "unknown",
      "codex-cli 0.166.0",
      "codex-cli 0.167.0-beta",
    ])
      expect(codexWorkerContextArgs(direct, old, mode)).toEqual([]);
    const wrapper = buildAgentCommand("codex", "proxy codex");
    expect(codexWorkerContextArgs(wrapper, version, mode)).toEqual([]);
  }
  const custom = buildAgentCommand(
    "codex",
    "codex -c skills.include_instructions=true --config=include_apps_instructions=true",
  );
  expect(codexWorkerContextArgs(custom, version, "edit")).toEqual([
    "-c",
    "include_collaboration_mode_instructions=false",
  ]);
});

it("enables child threads only for supported direct launches with scope checks", () => {
  const version = "codex-cli 0.167.0";
  expect(supportsNativeReads(options, version)).toBe(true);
  for (const settings of [
    { command: "proxy codex" },
    { workerMode: "edit" as const },
    { workerMode: "read" as const },
    { compact: true },
    { modelSettings: { economical: true } },
    { onNativeReads: undefined },
  ])
    expect(supportsNativeReads({ ...options, ...settings }, version)).toBe(
      false,
    );
  for (const old of [
    "codex-cli 0.166.0",
    "unknown",
    "codex-cli 0.167.0-alpha",
  ]) {
    expect(supportsNativeReads(options, old)).toBe(false);
  }
  expect(supportsNativeReads(claude, "2.1.281 (Claude Code)")).toBe(true);
  expect(supportsNativeReads(claude, "2.1.280 (Claude Code)")).toBe(false);
  expect(
    supportsNativeReads(
      { ...claude, command: "claude --agent custom" },
      "2.1.281 (Claude Code)",
    ),
  ).toBe(false);
});
it("restricts Claude Agent to a named reader with no further delegation", () => {
  const args = claudeChatArgs(undefined, false, false, [], true);
  expect(args[args.indexOf("--agent") + 1]).toBe("miracle-main");
  const roles = JSON.parse(args[args.indexOf("--agents") + 1]);
  expect(roles["miracle-main"].tools).toContain("Agent(miracle-reader)");
  expect(roles["miracle-main"].tools).not.toContain("Agent");
  expect(roles["miracle-reader"].tools).toEqual([
    "mcp__miracle__search_tools",
    "mcp__miracle__read_as_helper",
  ]);
  expect(roles["miracle-reader"].disallowedTools).toContain("mcp__miracle__read_tool");
  expect(roles["miracle-reader"].disallowedTools).toContain(
    "mcp__miracle__call_tool",
  );
  for (const [worker, economical] of [
    [true, false],
    [false, true],
  ]) {
    const restricted = claudeChatArgs(true, worker, economical, [], true);
    expect(restricted).not.toContain("--agents");
    expect(restricted[restricted.indexOf("--tools") + 1]).not.toMatch(
      /Agent|Task/,
    );
  }
});
