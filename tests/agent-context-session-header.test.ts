import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { codexSessionInstructionTokens } from "../src/server/agents/codex-session-header";

const id = "019bc9b8-d93a-7ac6-9691-91bb3d33c146";
let root: string, home: string, cwd: string, sessions: string, path: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "miracle-codex-header-")));
  home = join(root, "codex");
  cwd = join(root, "project");
  sessions = join(home, "sessions");
  path = join(
    sessions,
    "2026",
    "12",
    "04",
    `rollout-2026-12-04T10-11-12-${id}.jsonl`,
  );
  mkdirSync(cwd);
  mkdirSync(dirname(path), { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
const meta = (overrides = {}) =>
  JSON.stringify({
    type: "session_meta",
    payload: { id, cwd, base_instructions: { text: "hello" }, ...overrides },
  }) + "\n";
const count = (file = path) =>
  codexSessionInstructionTokens(file, id, cwd, { CODEX_HOME: home });

it("reads only a completed first session header of the declared project and root thread", () => {
  expect(count()).toBeUndefined();
  for (const header of [
    meta({ id: "019bc9b8-d93a-7ac6-9691-91bb3d33c147" }),
    meta({ cwd: home }),
    meta({ base_instructions: "invalid" }),
    meta().trimEnd(),
    "not json\n" + meta(),
    '{"type":"response_item"}\n' + meta(),
    meta({ base_instructions: { text: "z".repeat(200000) } }),
  ]) {
    writeFileSync(path, header);
    expect(count()).toBeUndefined();
  }
  writeFileSync(path, meta() + "unrelated transcript".repeat(20000));
  expect(count()).toBe(1);
});

it("ignores remote, external, non-rollout and symlinked locations", () => {
  const outside = join(root, "other.jsonl");
  writeFileSync(outside, meta());
  expect(count("https://provider/session")).toBeUndefined();
  expect(count(outside)).toBeUndefined();
  expect(count(join(sessions, "copy.jsonl"))).toBeUndefined();
  symlinkSync(outside, path);
  expect(count()).toBeUndefined();
  rmSync(path);
  const externalDir = join(root, "external");
  renameSync(dirname(path), externalDir);
  writeFileSync(join(externalDir, basename(path)), meta());
  symlinkSync(externalDir, dirname(path));
  expect(count()).toBeUndefined();
  rmSync(dirname(path));
  mkdirSync(dirname(path));
  renameSync(sessions, join(root, "redirected"));
  symlinkSync(join(root, "redirected"), sessions);
  writeFileSync(path, meta());
  expect(count()).toBeUndefined();
});

it("skips a named pipe without waiting for a writer", () => {
  execFileSync("mkfifo", [path]);
  expect(count()).toBeUndefined();
});
