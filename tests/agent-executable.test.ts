import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { diagnoseMissingExecutable } from "../src/server/agents/executable";
import { checkAgentCommand } from "../src/server/agents/transport";
import { registerProjectRoutes } from "../src/server/project-routes";
import type { ProjectStore } from "../src/server/project-store";
import { replaceAgentExecutable } from "../src/shared/agent-command";

describe.skipIf(process.platform === "win32")(
  "agent executable recovery",
  () => {
    let home: string, bin: string;
    const launcher = "miracle-fixture-launcher";
    const command = "MODE='two words' " + launcher + " agent claude";
    function program(dir: string, script: string, mode = 0o755) {
      const file = join(home, dir, launcher);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, script, { mode });
      return file;
    }
    const cli = (version: string) =>
      [
        "#!/bin/sh",
        '[ "$MODE" = "two words" ] && [ "$1 $2" = "agent claude" ] || exit 2',
        'if [ "$3" = "--version" ]; then echo ' + version,
        "else echo '--input-format --output-format --include-partial-messages --permission-prompt-tool --mcp-config --resume'; fi",
        "",
      ].join("\n");
    beforeEach(() => {
      home = mkdtempSync(join(tmpdir(), "miracle-agent-path-"));
      bin = join(home, "path");
      mkdirSync(bin);
      vi.stubEnv("HOME", home);
      vi.stubEnv("PATH", bin);
    });
    afterEach(() => {
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    });

    it("uses PATH unchanged even when a second copy exists in a suggested directory", async () => {
      program(".bun/bin", cli("wrong"));
      program("path", cli("original"));
      await expect(
        checkAgentCommand("claude", command, home),
      ).resolves.toMatchObject({
        version: "original",
      });
      expect(process.env.PATH).toBe(bin);
    });

    it("offers executable files only and never runs a suggestion before confirmation", async () => {
      const first = program(
        ".local/share/npm/bin",
        "#!/bin/sh\necho ran > marker\n",
      );
      const second = program(".bun/bin", cli("chosen"));
      program(".npm-global/bin", "not executable", 0o644);
      mkdirSync(join(home, "bin", launcher), { recursive: true });
      await expect(
        checkAgentCommand("claude", command, home),
      ).rejects.toMatchObject({
        code: "AGENT_LAUNCH_FAILED",
        reason: "ENOENT",
      });
      expect(
        await diagnoseMissingExecutable(command, home, "darwin"),
      ).toMatchObject({
        code: "AGENT_EXECUTABLE_NOT_FOUND",
        executablePaths: [first, second],
      });
      expect(existsSync(join(home, "marker"))).toBe(false);
      await expect(
        checkAgentCommand(
          "claude",
          replaceAgentExecutable(command, second),
          home,
        ),
      ).resolves.toMatchObject({ version: "chosen" });
      expect(process.env.PATH).toBe(bin);
    });

    it("respects explicit paths and PATH assignments, including an empty PATH", async () => {
      program(".bun/bin", cli("other"));
      for (const value of [
        "PATH='' " + command,
        "PATH=/missing " + command,
        "./" + launcher,
        "/missing/" + launcher,
      ]) {
        expect(
          await diagnoseMissingExecutable(value, home, "darwin"),
        ).toMatchObject({
          executablePaths: [],
        });
      }
      expect(
        await diagnoseMissingExecutable(command, home, "linux"),
      ).toMatchObject({
        executablePaths: [],
      });
    });

    it("does not substitute another executable for a missing interpreter, directory or nested command", async () => {
      program(".bun/bin", cli("other"));
      program("path", "#!/missing/miracle-interpreter\n");
      expect(
        await diagnoseMissingExecutable(command, home, "darwin"),
      ).toMatchObject({
        code: "AGENT_EXECUTABLE_UNAVAILABLE",
      });
      expect(
        await diagnoseMissingExecutable(
          command,
          join(home, "missing"),
          "darwin",
        ),
      ).toMatchObject({
        code: "AGENT_PROJECT_UNAVAILABLE",
      });
      await expect(
        checkAgentCommand(
          "codex",
          "/usr/bin/env miracle-fixture-absent agent codex",
          home,
        ),
      ).rejects.toMatchObject({
        statusCode: 400,
        code: "AGENT_LAUNCHER_FAILED",
      });
    });

    it("exposes safe recovery details only to a trusted profile validation request", async () => {
      const candidate = program(".bun/bin", "#!/bin/sh\necho ran > marker\n");
      const profile = {
        id: randomUUID(),
        trusted: false,
        provider: "claude",
        command: "API_TOKEN=fixture-secret " + command,
      };
      const app = Fastify();
      registerProjectRoutes(
        app,
        {
          profile: () => profile,
          assertClaudeProjectTrusted: () => {},
          context: { projectRoot: home },
        } as unknown as ProjectStore,
        () => {},
      );
      try {
        const request = {
          method: "POST" as const,
          url: `/api/agent-profiles/${profile.id}/validate`,
        };
        expect((await app.inject(request)).statusCode).toBe(403);
        profile.trusted = true;
        const response = await app.inject(request);
        expect(response.statusCode).toBe(400);
        expect(response.json()).toMatchObject({
          code: "AGENT_EXECUTABLE_NOT_FOUND",
          executablePaths: process.platform === "darwin" ? [candidate] : [],
        });
        expect(response.body).not.toMatch(
          /fixture-secret|API_TOKEN|two words|agent claude/,
        );
        expect(response.headers["cache-control"]).toBe("no-store");
        expect(existsSync(join(home, "marker"))).toBe(false);
      } finally {
        await app.close();
      }
    });
  },
);
