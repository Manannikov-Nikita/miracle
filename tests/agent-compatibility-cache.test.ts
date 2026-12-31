import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkAgentCommand } from "../src/server/agents/transport";
import {
  cachedVersion,
  rememberVersion,
} from "../src/server/agents/compatibility-cache";

const reuse = { reuseCompatibility: true };
const cli = (version: string) => `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
const log = (id) => fs.appendFileSync("calls", id + "\\n");
if (args.includes("--version")) {
  log("version");
  console.log(${JSON.stringify(version)});
} else if (args.includes("--help")) {
  log("help");
  console.log(fs.existsSync("old") ? "old" :
    "--stdio --input-format --output-format --include-partial-messages --permission-prompt-tool --mcp-config --resume");
} else require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line);
  if (method === "config/read") log(method);
  if (id) console.log(JSON.stringify({ id, result: { userAgent: "test", config: {} } }));
});
`;

describe.skipIf(process.platform === "win32")(
  "agent CLI compatibility cache",
  () => {
    let cwd: string, script: string, command: string;
    const calls = () =>
      readFileSync(join(cwd, "calls"), "utf8").trim().split("\n");
    beforeEach(() => {
      cwd = mkdtempSync(join(tmpdir(), "miracle-compatibility-"));
      script = join(cwd, "cli.cjs");
      writeFileSync(script, cli("test 1.0"), { mode: 0o755 });
      command = `'${process.execPath}' --no-warnings '${script}'`;
    });
    afterEach(() => {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      rmSync(cwd, { force: true, recursive: true });
    });

    it("uses explicit validation to warm just the two probes, keeping config/read live", async () => {
      const profile = await checkAgentCommand("codex", command, cwd);
      expect(profile).not.toHaveProperty("compatibilityKey");
      const warm = await checkAgentCommand(
        "codex",
        command,
        cwd,
        undefined,
        undefined,
        reuse,
      );
      expect(warm.compatibilityKey).toMatch(/^[a-f0-9]{64}$/);
      expect(warm.version).toBe(profile.version);
      expect(calls()).toEqual([
        "version",
        "help",
        "config/read",
        "config/read",
      ]);
      await checkAgentCommand("codex", command, cwd, undefined, undefined, {
        ...reuse,
        skipCodexConfig: true,
      });
      expect(calls()).toHaveLength(4);
      await checkAgentCommand("codex", command, cwd);
      expect(calls().slice(4)).toEqual(["version", "help", "config/read"]);
    });

    it("checks project trust and cancellation even on a hit", async () => {
      await checkAgentCommand("claude", command, cwd);
      const changed = () => {
        throw new Error("project changed");
      };
      await expect(
        checkAgentCommand("claude", command, cwd, undefined, changed, reuse),
      ).rejects.toThrow("project changed");
      await expect(
        checkAgentCommand(
          "claude",
          command,
          cwd,
          AbortSignal.abort(),
          undefined,
          reuse,
        ),
      ).rejects.toMatchObject({ code: "AGENT_CANCELLED" });
      expect(calls()).toEqual(["version", "help"]);
    });

    it("does not keep previous success or cache failure after a failed explicit recheck", async () => {
      await checkAgentCommand("claude", command, cwd);
      writeFileSync(join(cwd, "old"), "");
      await expect(checkAgentCommand("claude", command, cwd)).rejects.toThrow(
        "does not advertise",
      );
      await expect(
        checkAgentCommand("claude", command, cwd, undefined, undefined, reuse),
      ).rejects.toThrow("does not advertise");
      expect(calls()).toHaveLength(6);
    });

    it("distinguishes command, environment, cwd and a replaced script", async () => {
      const check = (cmd = command, dir = cwd) =>
        checkAgentCommand("claude", cmd, dir, undefined, undefined, reuse);
      const first = await check();
      const key = first.compatibilityKey;
      expect(key).toBeTruthy();
      expect((await check()).compatibilityKey).toBe(key);
      expect(
        (await check(command + " --model other")).compatibilityKey,
      ).not.toBe(key);
      mkdirSync(join(cwd, "another"));
      expect(
        (await check(command, join(cwd, "another"))).compatibilityKey,
      ).not.toBe(key);
      vi.stubEnv("TEST_AUTH_TOKEN", "changed");
      expect((await check()).compatibilityKey).not.toBe(key);
      vi.unstubAllEnvs();
      writeFileSync(script, cli("test 2.0.1"));
      expect((await check()).version).toBe("test 2.0.1");
      expect(calls()).toHaveLength(8);
    });

    it("tracks the first executable on PATH and never shortcuts opaque launchers", async () => {
      const early = join(cwd, "early");
      mkdirSync(early);
      symlinkSync(script, join(cwd, "claude"));
      const pathCommand = `PATH='${early}:${cwd}' claude`;
      const check = (cmd: string) =>
        checkAgentCommand("claude", cmd, cwd, undefined, undefined, reuse);
      const key = (await check(pathCommand)).compatibilityKey;
      expect(key).toBeTruthy();
      writeFileSync(join(early, "claude"), cli("new"), { mode: 0o755 });
      const updated = await check(pathCommand);
      expect(updated.version).toBe("new");
      expect(updated.compatibilityKey).not.toBe(key);
      expect(
        (await check(pathCommand + " subcommand")).compatibilityKey,
      ).toBeUndefined();
      await check(pathCommand + " subcommand");
      expect(calls()).toHaveLength(8);
    });

    it("bounds entries and expires a successful check without stretching its lifetime on reads", () => {
      const clock = vi.spyOn(performance, "now").mockReturnValue(0);
      for (let i = 0; i < 65; i++) rememberVersion(String(i), "1.0");
      expect(cachedVersion("0", true)).toBeUndefined();
      clock.mockReturnValue(299_999);
      expect(cachedVersion("1", true)).toBe("1.0");
      clock.mockReturnValue(300_000);
      expect(cachedVersion("1", true)).toBeUndefined();
    });
  },
);
