import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { discoverLauncherHistory } from "../src/server/agents/launcher-history";

describe.skipIf(process.platform === "win32")("opt-in launcher history", () => {
  let home: string, root: string, bash: string, zsh: string;
  beforeEach(() => {
    home = realpathSync(mkdtempSync(join(tmpdir(), "miracle-history-")));
    root = join(home, "project");
    mkdirSync(root);
    vi.stubEnv("HOME", home);
    expect(homedir()).toBe(home);
    bash = join(home, ".bash_history");
    zsh = join(home, ".zsh_history");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  it("merges extended zsh and timestamped Bash records by date and deduplicates launchers", async () => {
    writeFileSync(
      zsh,
      ": 1730000001:10;proxy codex\n: 1730000003:0;custom_agent claude start\n",
    );
    writeFileSync(
      bash,
      "#1730000002\nproxy claude\n#1730000004\nproxy codex\n",
    );
    expect(await discoverLauncherHistory(root)).toEqual([
      "proxy codex",
      "custom_agent claude start",
      "proxy claude",
    ]);
  });

  it("uses mtime and reverse line order for plain histories and does not cache them", async () => {
    writeFileSync(zsh, "proxy codex\ncustom_agent claude start\r\n");
    writeFileSync(bash, "proxy claude");
    utimesSync(bash, 1700000000, 1700000000);
    expect(await discoverLauncherHistory(root)).toEqual([
      "custom_agent claude start",
      "proxy codex",
      "proxy claude",
    ]);
    writeFileSync(zsh, "");
    expect(await discoverLauncherHistory(root)).toEqual(["proxy claude"]);
  });

  it("ignores secrets, compound commands, private entries and multiline fragments", async () => {
    writeFileSync(
      zsh,
      [
        "proxy codex --token fixture-secret",
        "API_KEY=fixture-secret custom_agent claude start",
        "proxy codex && echo fixture-secret",
        "proxy codex 'a private prompt'",
        " proxy codex",
        "echo \\",
        "custom_agent claude start",
        "cat <<'EOF'",
        "proxy codex",
        "EOF",
      ].join("\n"),
    );
    writeFileSync(
      bash,
      "#1730000002\nif true; then\nproxy codex\nfi\n#1730000003\nproxy claude\n",
    );
    expect(await discoverLauncherHistory(root)).toEqual(["proxy claude"]);
  });

  it("skips missing files, links and project-owned history", async () => {
    expect(await discoverLauncherHistory(root)).toEqual([]);
    const target = join(root, "fixture");
    writeFileSync(target, "proxy claude");
    symlinkSync(target, bash);
    linkSync(target, zsh);
    expect(await discoverLauncherHistory(root)).toEqual([]);
    writeFileSync(join(root, ".zsh_history"), "proxy codex");
    vi.stubEnv("HOME", root);
    expect(await discoverLauncherHistory(root)).toEqual([]);
  });

  it("skips quoted multiline arguments even without timestamps", async () => {
    writeFileSync(
      bash,
      ['echo "a prompt', "proxy codex", '"', "proxy claude"].join("\n"),
    );
    expect(await discoverLauncherHistory(root)).toEqual(["proxy claude"]);
  });

  it("reads only recent history and caps the number of unique suggestions", async () => {
    const commands = Array.from(
      { length: 20 },
      (_, i) => "company" + i + "_agent claude start",
    );
    writeFileSync(
      zsh,
      "proxy codex\n" + "x".repeat(512 * 1024) + "\nproxy claude",
    );
    expect(await discoverLauncherHistory(root)).toEqual(["proxy claude"]);
    writeFileSync(zsh, commands.join("\n"));
    expect(await discoverLauncherHistory(root)).toEqual(
      commands.reverse().slice(0, 12),
    );
  });
});
