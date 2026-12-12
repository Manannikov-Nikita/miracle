import {
  chmod,
  mkdir,
  mkdtemp,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createTerminalCandidates } from "../src/server/terminal-candidates";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "miracle completion "));
});
afterEach(async () => {
  vi.useRealTimers();
  await rm(root, { recursive: true, force: true });
});

function query(kind: "command" | "directory", prefix: string) {
  return {
    kind,
    prefix,
    cwd: root,
    home: root,
    shell: "/bin/zsh",
    path: join(root, "bin"),
  };
}

async function executable(name: string) {
  await writeFile(name, "fixture", { mode: 0o700 });
}

it("offers executable PATH entries, follows command links and ignores inaccessible names", async () => {
  const complete = createTerminalCandidates();
  const bin = join(root, "bin");
  await mkdir(bin);
  await executable(join(bin, "my-cmd"));
  await executable(join(bin, "my-invalid\nname"));
  await writeFile(join(bin, "my-data"), "");
  await mkdir(join(bin, "my-folder"));
  await symlink("my-cmd", join(bin, "my-link"));
  await symlink("my-folder", join(bin, "my-dir-link"));
  await symlink("missing", join(bin, "my-broken"));
  await executable(join(root, "my-cmd"));
  const path = ["missing", "bin", "."].join(delimiter);
  expect(await complete({ ...query("command", "my-"), path })).toEqual([
    "my-cmd",
    "my-link",
  ]);
  expect(
    await complete({
      ...query("command", "my-"),
      path,
      cwd: join(root, "missing"),
    }),
  ).toEqual([]);
  expect(await complete(query("command", "./my"))).toEqual([]);
});

it("caches command checks briefly per session and respects PATH or shell changes", async () => {
  const complete = createTerminalCandidates();
  const bin = join(root, "bin");
  await mkdir(bin);
  const tool = join(bin, "my-cmd");
  await executable(tool);
  const cmd = query("command", "my-");
  vi.useFakeTimers({ toFake: ["Date"] });
  expect(await complete(cmd)).toEqual(["my-cmd"]);
  await chmod(tool, 0o600);
  expect(await complete(cmd)).toEqual(["my-cmd"]);
  expect(await createTerminalCandidates()(cmd)).toEqual([]);
  vi.setSystemTime(Date.now() + 20_000);
  expect(await complete(cmd)).toEqual([]);
  await executable(join(root, "my-local"));
  expect(await complete({ ...cmd, path: root })).toEqual(["my-local"]);
  expect(await complete(query("command", "cd"))).toEqual(["cd"]);
  expect(await complete(query("command", "seto"))).toEqual(["setopt"]);
  expect(
    await complete({ ...query("command", "seto"), shell: "/bin/bash" }),
  ).toEqual([]);
  expect(
    await complete({ ...query("command", "shop"), shell: "/bin/bash" }),
  ).toEqual(["shopt"]);
});

it("keeps literal directory prefixes and follows changes of the shell working directory", async () => {
  const complete = createTerminalCandidates();
  const sub = join(root, "My Files");
  await mkdir(join(sub, "Данные"), { recursive: true });
  await mkdir(join(root, "boards"));
  await mkdir(join(root, ".hidden"));
  await mkdir(join(root, "bad\u001bname"));
  await writeFile(join(root, "file"), "");
  await symlink("My Files", join(root, "shortcut"));
  await symlink("file", join(root, "file-link"));
  await symlink("missing", join(root, "broken"));
  const dirs = (prefix: string, cwd = root) =>
    complete({ ...query("directory", prefix), cwd });
  expect(await dirs("")).toEqual(["boards/", "My Files/", "shortcut/"]);
  expect(await dirs("My F")).toEqual(["My Files/"]);
  expect(await dirs("My Files/Д")).toEqual(["My Files/Данные/"]);
  expect(await dirs("shortcut/")).toEqual(["shortcut/Данные/"]);
  expect(await dirs("Д", sub)).toEqual(["Данные/"]);
  expect(await dirs("./bo")).toEqual(["./boards/"]);
  expect(await dirs("../bo", sub)).toEqual(["../boards/"]);
  expect(await dirs("~/bo", sub)).toEqual(["~/boards/"]);
  expect(await dirs(root + "/bo")).toEqual([root + "/boards/"]);
  expect(await dirs(".h")).toEqual([".hidden/"]);
  expect(await dirs("missing/")).toEqual([]);
  expect(await dirs("bad\u001b")).toEqual([]);
});

it("prioritizes common commands and limits results", async () => {
  const bin = join(root, "bin");
  await mkdir(bin);
  await Promise.all(
    Array.from({ length: 40 }, (_, i) => executable(join(bin, "ga-" + i))),
  );
  await executable(join(bin, "git"));
  const result = await createTerminalCandidates()(query("command", "g"));
  expect(result).toHaveLength(30);
  expect(result[0]).toBe("git");
});
