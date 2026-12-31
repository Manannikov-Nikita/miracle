import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { quoteArg } from "../src/shared/agent-command";
import {
  createLauncherResolver,
  discoverLauncherSources,
  readLauncherFile,
} from "../src/server/agents/launcher-sources";

describe.skipIf(process.platform === "win32")(
  "custom launcher discovery",
  () => {
    let home: string, root: string, bin: string;
    beforeEach(() => {
      home = realpathSync(mkdtempSync(join(tmpdir(), "miracle-launchers-")));
      root = join(home, "project");
      bin = join(home, "my bin");
      mkdirSync(root);
      mkdirSync(bin);
      vi.stubEnv("HOME", home);
      vi.stubEnv("PATH", bin);
    });
    afterEach(() => {
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    });
    function install(name: string, dir = bin) {
      const file = join(dir, name);
      writeFileSync(file, '#!/bin/sh\necho ran >> "$HOME/ran"\n', {
        mode: 0o700,
      });
      return file;
    }

    it("finds likely executable names without invoking wrappers or built-ins", async () => {
      for (const name of [
        "codex",
        "claude",
        "codexCorp",
        "my-claude",
        "custom_agent",
        "proxy",
        "ssh-agent",
        "gpg-agent",
        "git",
        "agency",
        "myproxy",
        "agent;bad",
      ])
        install(name);
      mkdirSync(join(bin, "agent-dir"));
      writeFileSync(join(bin, "agent.conf"), "");
      const second = join(home, "other");
      mkdirSync(second);
      install("proxy", second);
      vi.stubEnv("PATH", [bin, second, bin].join(delimiter));
      expect(await discoverLauncherSources(root)).toEqual(
        ["codexCorp", "custom_agent", "my-claude", "proxy"].map((command) => ({
          source: "path",
          command,
        })),
      );
      expect(existsSync(join(home, "ran"))).toBe(false);
    });

    it("uses only literal aliases with an available executable, preserving the expanded command", async () => {
      install("custom_agent");
      install("proxy");
      const cli = install("company", home);
      writeFileSync(
        join(home, ".zprofile"),
        "alias office='custom_agent claude start'\n",
      );
      writeFileSync(
        join(home, ".bashrc"),
        'alias work="proxy codex" # local\n',
      );
      writeFileSync(
        join(home, ".zshrc"),
        [
          `alias test='"${cli}" claude'`,
          "alias office2='custom_agent claude start'",
          "alias missing='missing codex'",
          "alias secret='proxy codex --token fixture-secret'",
          "alias dynamic='$(proxy) codex'",
          "alias shell='proxy codex && exit 1'",
          "alias relative='./proxy codex'",
          "alias start='proxy codex --start'",
          'echo ran >> "$HOME/ran"',
        ].join("\n"),
      );
      const results = await discoverLauncherSources(root);
      expect(results.filter((item) => item.source === "alias")).toEqual([
        {
          source: "alias",
          alias: "office",
          command: "custom_agent claude start",
        },
        { source: "alias", alias: "test", command: quoteArg(cli) + " claude" },
        { source: "alias", alias: "work", command: "proxy codex" },
      ]);
      expect(existsSync(join(home, "ran"))).toBe(false);
    });

    it("excludes project directories and symlink targets, pinning safe fallback paths", async () => {
      const unsafe = install("proxy", root);
      const safe = install("proxy");
      symlinkSync(root, join(home, "project-link"));
      symlinkSync(safe, join(root, "indirect"));
      symlinkSync(unsafe, join(bin, "proxy-unsafe"));
      vi.stubEnv(
        "PATH",
        [".", join(home, "project-link"), root, bin].join(delimiter),
      );
      const lookup = await createLauncherResolver(root);
      expect(await lookup("proxy codex")).toBe(quoteArg(safe) + " codex");
      expect(await lookup("proxy-unsafe codex")).toBeUndefined();
      expect(await lookup("./proxy codex")).toBeUndefined();
      expect(await lookup("proxy codex && proxy")).toBeUndefined();
      expect(await lookup("ENV=secret proxy codex")).toBeUndefined();
      expect(await lookup(quoteArg(unsafe) + " codex")).toBeUndefined();
      expect(
        await lookup(
          quoteArg(join(home, "project-link", "indirect")) + " codex",
        ),
      ).toBeUndefined();
      expect(await discoverLauncherSources(root)).toEqual([
        { source: "path", command: quoteArg(safe) },
      ]);
    });

    it("resolves only the first trusted executable and ignores missing or nonexecutable files", async () => {
      const second = join(home, "other");
      mkdirSync(second);
      vi.stubEnv("PATH", [bin, second].join(delimiter));
      symlinkSync(install("other", root), join(bin, "proxy"));
      const file = install("proxy", second);
      writeFileSync(join(bin, "noexec"), "");
      const lookup = await createLauncherResolver(root);
      expect(await lookup("proxy claude")).toBe(quoteArg(file) + " claude");
      expect(await lookup("missing codex")).toBeUndefined();
      expect(await lookup("noexec codex")).toBeUndefined();
    });

    it("rejects links into the project, history links, oversized configs and devices", async () => {
      const local = join(root, "untrusted");
      writeFileSync(local, "alias fake='proxy codex'");
      symlinkSync(local, join(home, ".zshrc"));
      symlinkSync("/dev/null", join(home, ".zprofile"));
      writeFileSync(join(home, ".bashrc"), "a".repeat(256 * 1024 + 1));
      symlinkSync(join(home, ".bashrc"), join(home, ".zsh_history"));
      linkSync(local, join(home, ".bash_history"));
      for (const name of [
        ".zshrc",
        ".zprofile",
        ".bashrc",
        ".zsh_history",
        ".bash_history",
      ] as const)
        expect(await readLauncherFile(home, root, name)).toBeUndefined();
    });
  },
);
