import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readClaudeProject } from "../src/server/agents/claude-project.js";

let base: string, project: string;
beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "miracle-claude-review-")));
  project = join(base, "project");
  mkdirSync(project);
  mkdirSync(join(project, ".git"));
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

function write(path: string, value: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, value);
}
const settings = () => join(project, ".claude", "settings.json");
const local = () => join(project, ".claude", "settings.local.json");
const read = () => readClaudeProject(project);

it("fingerprints additions, renames, raw edits and removals, including unparseable settings", () => {
  const empty = read();
  expect(empty).toEqual({ revision: expect.stringMatching(/^[a-f0-9]{64}$/), files: [] });
  expect(read()).toEqual(empty);
  write(settings(), "{ broken-secret");
  const invalid = read();
  expect(invalid.files).toEqual([{ path: ".claude/settings.json", hooks: [] }]);
  expect(invalid.error).toBeUndefined();
  expect(JSON.stringify(invalid)).not.toContain("secret");
  write(settings(), "{ broken-secret2");
  const edit = read();
  renameSync(settings(), local());
  const moved = read();
  expect(new Set([empty, invalid, edit, moved].map((r) => r.revision)).size).toBe(4);
  rmSync(local());
  expect(read()).toEqual(empty);
});

it("reports only known events from JSONC and hashes commands without exposing them", () => {
  const content = JSON.stringify({
    env: { TOKEN: "secret" },
    hooks: {
      PreToolUse: [{ matcher: "secret", hooks: [{ command: "secret" }] }],
      SessionStart: [],
      "private-token": [],
      PostToolUse: [{ url: "https://example.test/a/*not a comment*/" }],
    },
  });
  write(settings(), "// secret\n/* private */" + content);
  const first = read();
  expect(first.files).toEqual([
    {
      path: ".claude/settings.json",
      hooks: ["SessionStart", "PreToolUse", "PostToolUse"],
    },
  ]);
  expect(JSON.stringify(first)).not.toMatch(/secret|private|example/);
  write(settings(), content.replaceAll("secret", "updated"));
  expect(read().revision).not.toBe(first.revision);
});

it("fingerprints nested scripts in stable order without exposing their names", () => {
  const a = join(project, ".claude", "hooks", "private.sh");
  const b = join(project, ".claude", "hooks", "sub", "secret.sh");
  write(b, "echo private");
  write(a, "echo one");
  const first = read();
  expect(first.files).toEqual([{ path: ".claude/hooks/", hooks: [] }]);
  write(b, "echo two");
  expect(read().revision).not.toBe(first.revision);
  rmSync(a);
  write(a, "echo one");
  write(b, "echo private");
  expect(read()).toEqual(first);
  renameSync(b, b + ".renamed");
  expect(read().revision).not.toBe(first.revision);
});

it("includes only skill and agent frontmatter with hooks, without revealing file names or bodies", () => {
  const empty = read();
  const skill = join(project, ".claude", "skills", "private", "SKILL.md");
  const agent = join(project, ".claude", "agents", "nested", "secret.md");
  write(skill, "---\nname: normal\n---\nBody mentions hooks: ignore");
  write(agent, "---\ndescription: manages hooks\n---\nBody");
  write(join(dirname(skill), "other.md"), "---\nhooks: {}\n---\n");
  expect(read()).toEqual(empty);
  renameSync(agent, agent + ".md");
  expect(read()).toEqual(empty);
  write(skill, "---\r\nhooks:\r\n  SessionStart: [private]\r\n---\r\n");
  write(agent, '---\n"hooks": {PostToolUse: [secret]}\n---\n');
  const reviewed = read();
  expect(reviewed.files).toEqual([
    { path: ".claude/skills/", hooks: [] },
    { path: ".claude/agents/", hooks: [] },
  ]);
  expect(JSON.stringify(reviewed)).not.toMatch(/secret|private/);
  write(agent, '---\n"hooks": {PostToolUse: [changed]}\n---\n');
  expect(read().revision).not.toBe(reviewed.revision);
  write(skill, "---\nname: ordinary\n---\n");
  expect(read().files).toEqual([{ path: ".claude/agents/", hooks: [] }]);
});

it.skipIf(process.platform === "win32")(
  "combines local files in cwd and repository root but only shared settings in cwd",
  () => {
    const child = join(project, "a", "b");
    write(settings(), "ignored");
    write(local(), "{}");
    write(join(child, ".claude", "settings.json"), "{}");
    write(join(child, ".claude", "settings.local.json"), "{}");
    const review = readClaudeProject(child);
    expect(review.files.map((f) => f.path)).toEqual([
      ".claude/settings.json",
      ".claude/settings.local.json",
      "../../.claude/settings.local.json",
    ]);
    write(settings(), "still ignored");
    expect(readClaudeProject(child)).toEqual(review);
    write(local(), "changed");
    expect(readClaudeProject(child).revision).not.toBe(review.revision);
  },
);

it.skipIf(process.platform === "win32")(
  "requires a worktree backlink and checks the main local file and hooks",
  () => {
    const linked = join(base, "linked");
    const admin = join(project, ".git", "worktrees", "linked");
    write(join(linked, ".git"), "gitdir: " + relative(linked, admin) + "\n");
    write(join(admin, "commondir"), "../..\n");
    write(join(admin, "gitdir"), join(base, "fake", ".git") + "\n");
    write(local(), '{"hooks":{"SessionStart":[]}}');
    expect(readClaudeProject(linked).error).toBeTruthy();
    write(join(admin, "gitdir"), join(linked, ".git") + "\n");
    const initial = readClaudeProject(linked);
    expect(initial.files).toEqual([
      {
        path: "[main]/.claude/settings.local.json",
        hooks: ["SessionStart"],
      },
    ]);
    write(join(project, ".claude", "hooks", "start.sh"), "private");
    expect(readClaudeProject(linked).revision).not.toBe(initial.revision);
    write(join(admin, "commondir"), "/arbitrary\n");
    expect(readClaudeProject(linked).error).toBeTruthy();
  },
);

it.skipIf(process.platform === "win32")(
  "rejects untrusted gitdir pointers and symlinked worktree metadata",
  () => {
    const linked = join(base, "linked");
    write(join(linked, ".git"), "gitdir: /arbitrary/private\n");
    expect(readClaudeProject(linked).error).toBeTruthy();
    const real = join(base, "repo");
    symlinkSync(project, real);
    write(join(linked, ".git"), "gitdir: " + join(real, ".git", "worktrees", "linked"));
    write(join(project, ".git", "worktrees", "linked", "gitdir"), join(linked, ".git"));
    write(join(project, ".git", "worktrees", "linked", "commondir"), "../..");
    expect(readClaudeProject(linked).error).toBeTruthy();
  },
);

it.skipIf(process.platform === "win32")(
  "rejects symbolic links, hard links and directories in place of files",
  () => {
    const target = join(base, "private");
    write(target, '{"hooks":{"SessionStart":[]}}');
    mkdirSync(dirname(local()));
    symlinkSync(target, local());
    expect(read().error).toBeTruthy();
    expect(JSON.stringify(read())).not.toMatch(/private|SessionStart/);
    rmSync(local());
    linkSync(target, local());
    expect(read().error).toBeTruthy();
    rmSync(local());
    mkdirSync(local());
    expect(read().error).toBeTruthy();
    rmSync(local(), { recursive: true });
    symlinkSync(base, join(project, ".claude", "hooks"));
    expect(read().error).toBeTruthy();
    rmSync(join(project, ".claude"), { recursive: true });
    symlinkSync(base, join(project, ".claude"));
    expect(read().error).toBeTruthy();
  },
);

it("rejects oversized settings and bounds traversal of script directories", () => {
  write(settings(), "x".repeat(1024 * 1024 + 1));
  expect(read().error).toBeTruthy();
  rmSync(settings());
  const hooks = join(project, ".claude", "hooks");
  for (let i = 0; i < 257; i++) write(join(hooks, String(i)), "");
  expect(read().error).toBeTruthy();
  rmSync(hooks, { recursive: true });
  write(join(hooks, "deep/".repeat(10), "nested.sh"), "x");
  expect(read().error).toBeTruthy();
});
