import { expect, it } from "vitest";
import { parseLauncherCandidate } from "../src/server/agents/launcher-candidate";
import { savedLauncherLabel } from "../src/shared/agent-command";

it.each([
  ["custom_agent claude start", "claude"],
  ["o3 agent claude", "claude"],
  ["proxy codex", "codex"],
  ["corporate-claude --model sonnet --effort high", "claude"],
  ["codex -m gpt-5.3-codex", "codex"],
  ["custom_agent", undefined],
])("recognizes complete launch forms: %s", (command, provider) => {
  expect(parseLauncherCandidate(command!)).toEqual({ command, provider });
});

it.each([
  "codex",
  "claude",
  "codex start",
  "echo claude",
  "killall codex",
  "proxy codex --start",
  "proxy codex login",
  "proxy codex app-server",
  "proxy codex --token key",
  "proxy codex --model private-text",
  "API_KEY=private proxy claude",
  "proxy claude 'my question'",
  "proxy 'claude;other'",
  "source.sh && proxy claude",
  "proxy claude > file",
  "proxy $(echo codex)",
  "./proxy codex",
  "proxy codex --model",
  "proxy --effort high codex",
])("does not import unrecognized or private command lines: %s", (line) => {
  expect(parseLauncherCandidate(line)).toBeUndefined();
});

it("keeps the custom launcher name without exposing unrelated saved values", () => {
  expect(
    savedLauncherLabel("KEY=value /opt/bin/proxy codex --other secret"),
  ).toBe("proxy codex");
  expect(savedLauncherLabel("custom_agent claude start --model sonnet")).toBe(
    "custom_agent claude start",
  );
  expect(savedLauncherLabel("proxy arbitrary-secret codex")).toBe("proxy");
  expect(savedLauncherLabel("unfinished '")).toBeUndefined();
});
