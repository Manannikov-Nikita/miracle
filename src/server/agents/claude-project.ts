import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  opendirSync,
  readSync,
  realpathSync,
  type Stats,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import type { ClaudeProjectReview } from "../../shared/agents.js";

// Only known event names may leave the server. In particular, never echo an
// unknown settings key, a matcher, a command, or a parser / filesystem error.
const events = [
  "SessionStart",
  "Setup",
  "UserPromptSubmit",
  "UserPromptExpansion",
  "PreSkillShellCommand",
  "PreToolUse",
  "PermissionRequest",
  "PermissionDenied",
  "PostToolUse",
  "PostToolUseFailure",
  "PostToolBatch",
  "Notification",
  "MessageDisplay",
  "SubagentStart",
  "SubagentStop",
  "TaskCreated",
  "TaskCompleted",
  "Stop",
  "StopFailure",
  "Interrupt",
  "TeammateIdle",
  "InstructionsLoaded",
  "ConfigChange",
  "CwdChanged",
  "DirectoryAdded",
  "FileChanged",
  "WorktreeCreate",
  "WorktreeRemove",
  "PreCompact",
  "PostCompact",
  "PreModelSwitch",
  "PostModelSwitch",
  "Elicitation",
  "ElicitationResult",
  "SessionEnd",
];

function hookEvents(bytes: Buffer) {
  try {
    // Leave quoted strings (including URLs) intact when removing JSONC comments.
    const json = bytes
      .toString("utf8")
      .replace(/^\uFEFF/, "")
      .replace(/"(?:\\[\s\S]|[^"\\])*(?:"|\\?$)|\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)/g, (token) =>
        token.startsWith('"') ? token : " ",
      );
    const hooks = JSON.parse(json)?.hooks;
    if (hooks && typeof hooks === "object")
      return events.filter((event) => Object.hasOwn(hooks, event));
  } catch {
    // This is a preview only. Even unparseable settings are hashed verbatim.
  }
  return [];
}

// Never evaluate project YAML. Include ambiguous escaped/complex keys as well
// as plain, quoted and inline hook declarations. Ignore the Markdown body.
function hasFrontmatterHooks(bytes: Buffer) {
  const text = bytes
    .toString("utf8")
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n");
  if (!/^---[ \t]*\n/.test(text)) return false;
  const metadata = text.slice(text.indexOf("\n") + 1).split(/^(?:---|\.\.\.)[ \t]*$/m, 1)[0]!;
  return /(?:^|[\s{,])(?:hooks|"hooks"|'hooks')\s*:|\\[xuU]|^[ \t]*\?/im.test(metadata);
}

class ReviewError extends Error {}
const unsafe = () =>
  new ReviewError(
    "Не удалось безопасно проверить файлы Claude. Проверьте права доступа и символические ссылки.",
  );
const tooLarge = () =>
  new ReviewError("Слишком много файлов Claude или превышен лимит их размера.");
const gitError = () =>
  new ReviewError("Не удалось подтвердить основной каталог Git для настроек Claude.");
const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false });
const owned = (entry: Stats) => entry.uid === process.getuid?.();
const same = (a: Stats, b: Stats) =>
  a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.ctimeMs === b.ctimeMs;

function readRegular(path: string, entry: Stats, limit: number) {
  if (!entry.isFile() || entry.nlink !== 1) throw unsafe();
  if (entry.size > limit) throw tooLarge();
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!same(entry, fstatSync(fd))) throw unsafe();
    const bytes = Buffer.alloc(entry.size);
    for (let offset = 0; offset < bytes.length;) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (!count) throw unsafe();
      offset += count;
    }
    if (!same(entry, fstatSync(fd)) || !same(entry, lstatSync(path))) throw unsafe();
    return bytes;
  } finally {
    closeSync(fd);
  }
}

function gitLine(path: string) {
  const entry = stat(path);
  if (!entry || !owned(entry)) throw gitError();
  const line = readRegular(path, entry, 8192)
    .toString("utf8")
    .replace(/\r?\n$/, "");
  if (!line || /[\0\r\n\uFFFD]/.test(line)) throw gitError();
  return line;
}

// Do not run git or follow arbitrary gitdir/commondir pointers. Only accept
// the standard worktrees layout with a matching backlink to this checkout.
function gitPath(base: string, value: string) {
  const path = resolve(base, value);
  // Embedded ".." could cross a symlink before lexical normalization.
  if (value !== path && value !== relative(base, path)) throw gitError();
  return path;
}

function mainCheckout(root: string) {
  const marker = join(root, ".git");
  const line = gitLine(marker);
  if (!line.startsWith("gitdir: ")) throw gitError();
  const dir = gitPath(root, line.slice(8));
  const worktrees = dirname(dir);
  const common = dirname(worktrees);
  const main = dirname(common);
  if (basename(worktrees) !== "worktrees" || basename(common) !== ".git") throw gitError();
  const chain: string[] = [];
  for (let path = dir; path !== dirname(path); path = dirname(path)) {
    if (chain.length >= 128) throw gitError();
    chain.push(path);
  }
  for (const path of chain.reverse()) {
    const info = stat(path);
    if (!info?.isDirectory() || ([main, common, worktrees, dir].includes(path) && !owned(info)))
      throw gitError();
  }
  if (
    gitPath(dir, gitLine(join(dir, "gitdir"))) !== marker ||
    gitPath(dir, gitLine(join(dir, "commondir"))) !== common
  )
    throw gitError();
  return main;
}

function localRoots(cwd: string) {
  const roots = new Map([[cwd, ""]]);
  if (process.platform === "win32") return roots;
  for (let root = cwd; ; root = dirname(root)) {
    const marker = stat(join(root, ".git"));
    if (marker) {
      if (marker.isSymbolicLink()) throw gitError();
      if (root === homedir() || !owned(lstatSync(root)) || !owned(marker)) break;
      const main = marker.isDirectory() ? root : mainCheckout(root);
      if (root !== cwd) roots.set(root, relative(cwd, root).split(sep).join("/") + "/");
      if (main !== root && main !== homedir()) roots.set(main, "[main]/");
      break;
    }
    if (root === dirname(root)) break;
  }
  return roots;
}

export function readClaudeProject(projectRoot: string): ClaudeProjectReview {
  const files: ClaudeProjectReview["files"] = [];
  const digest = createHash("sha256");
  const config = { entries: 256, bytes: 4 * 1024 * 1024 };
  const markdown = { entries: 1024, bytes: 4 * 1024 * 1024 };
  function record(path: string, entry: Stats, budget = config) {
    const bytes = readRegular(path, entry, Math.min(budget.bytes, 1024 * 1024));
    budget.bytes -= bytes.length;
    if (budget === markdown && !hasFrontmatterHooks(bytes)) return;
    digest.update(JSON.stringify([path, bytes.length, entry.mode])).update(bytes);
    return bytes;
  }

  function collect(path: string, source: "hooks" | "skills" | "agents", depth = 0): number {
    if (depth > 8) throw tooLarge();
    const budget = source === "hooks" ? config : markdown;
    const folder = lstatSync(path);
    if (!folder.isDirectory()) throw unsafe();
    const names: string[] = [];
    const dir = opendirSync(path);
    try {
      for (let file; (file = dir.readSync());) {
        if (--budget.entries < 0) throw tooLarge();
        if (file.name.includes("\uFFFD")) throw unsafe();
        names.push(file.name);
      }
    } finally {
      dir.closeSync();
    }
    let count = 0;
    for (const name of names.sort()) {
      const file = join(path, name);
      const entry = lstatSync(file);
      if (entry.isDirectory()) count += collect(file, source, depth + 1);
      else {
        if (!entry.isFile()) throw unsafe();
        if (source === "skills" && name.toUpperCase() !== "SKILL.MD") continue;
        if (source === "agents" && !name.toLowerCase().endsWith(".md")) continue;
        if (record(file, entry, budget)) count++;
      }
    }
    if (!same(folder, lstatSync(path))) throw unsafe();
    return count;
  }

  try {
    if (!lstatSync(projectRoot).isDirectory()) throw unsafe();
    const cwd = realpathSync(projectRoot);
    for (const [root, prefix] of localRoots(cwd)) {
      const dir = join(root, ".claude");
      const folder = stat(dir);
      if (!folder) continue;
      if (!folder.isDirectory()) throw unsafe();
      if (root !== cwd && !owned(folder)) continue;
      for (const name of ["settings.json", "settings.local.json"]) {
        if (root !== cwd && name === "settings.json") continue;
        const path = join(dir, name);
        const entry = stat(path);
        if (entry)
          files.push({
            path: prefix + ".claude/" + name,
            hooks: hookEvents(record(path, entry)!),
          });
      }
      for (const source of ["hooks", "skills", "agents"] as const) {
        if (root !== cwd && source !== "hooks") continue;
        const path = join(dir, source);
        if (stat(path) && collect(path, source))
          files.push({ path: prefix + ".claude/" + source + "/", hooks: [] });
      }
      if (!same(folder, lstatSync(dir))) throw unsafe();
    }
    return { files, revision: digest.digest("hex") };
  } catch (e) {
    return {
      files: [],
      revision: "",
      error: e instanceof ReviewError ? e.message : unsafe().message,
    };
  }
}
