import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  opendirSync,
  readSync,
  readlinkSync,
  realpathSync,
  type Stats,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import type { ClaudeProjectReview } from "../../shared/agents.js";

// Only known hook events may leave the parser. Never echo settings or commands.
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
class FileReviewError extends ReviewError {}
const changed = () => new ReviewError("Файл или папка изменились во время проверки. Нажмите «Обновить».");
const gitError = () => new ReviewError("Не удалось подтвердить основной каталог Git для настроек Claude.");

// Report the logical path in the project, never a raw exception (it can
// include the contents of a Git pointer or an unrelated absolute path).
function at<T>(path: string, inspect: () => T): T {
  try {
    return inspect();
  } catch (error) {
    if (error instanceof FileReviewError) throw error;
    const reasons: Record<string, string> = {
      EACCES: "Нет прав на чтение файла или папки.",
      EPERM: "Система запретила доступ к файлу или папке.",
      ENOENT: "Файл или папка не найдены.",
      ENOTDIR: "Часть пути не является папкой.",
      ELOOP: "Цикл или слишком длинная цепочка символических ссылок.",
      ENAMETOOLONG: "Слишком длинный путь.",
      EIO: "Ошибка чтения с диска.",
      EMFILE: "Слишком много открытых файлов. Повторите проверку позже.",
    };
    const code = (error as NodeJS.ErrnoException)?.code ?? "";
    const fallback = /^E[A-Z0-9]{1,24}$/.test(code)
      ? "Ошибка файловой системы (" + code + ")."
      : "Не удалось прочитать файл или папку.";
    const reason = error instanceof ReviewError ? error.message : reasons[code] ?? fallback;
    throw new FileReviewError(path + " — " + reason);
  }
}
const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false });
const owned = (entry: Stats) => entry.uid === process.getuid?.();
const same = (a: Stats, b: Stats) =>
  a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.ctimeMs === b.ctimeMs;

function readRegular(path: string, entry: Stats, limit: number, git = false) {
  if (!entry.isFile()) throw new ReviewError("Ожидался обычный файл.");
  if (entry.nlink !== 1) throw new ReviewError("У файла несколько жёстких ссылок.");
  if (entry.size > limit) {
    if (git) throw new ReviewError("Служебный файл Git превышает 8 КиБ.");
    if (entry.size > 1024 * 1024) throw new ReviewError("Размер файла превышает 1 МиБ.");
    throw new ReviewError("Общий размер проверяемых файлов превышает 4 МиБ.");
  }
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!same(entry, fstatSync(fd))) throw changed();
    const bytes = Buffer.alloc(entry.size);
    for (let offset = 0; offset < bytes.length;) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (!count) throw changed();
      offset += count;
    }
    if (!same(entry, fstatSync(fd)) || !same(entry, lstatSync(path))) throw changed();
    return bytes;
  } finally {
    closeSync(fd);
  }
}

function gitLine(path: string) {
  const entry = stat(path);
  if (!entry) throw new ReviewError("Служебный файл Git не найден.");
  if (!owned(entry)) throw new ReviewError("Служебный файл Git принадлежит другому пользователю.");
  const line = readRegular(path, entry, 8192, true)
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

function mainCheckout(root: string, label: string) {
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
  for (const [file, expected] of [["gitdir", marker], ["commondir", common]]) {
    at(label + " (worktree, " + file + ")", () => {
      if (gitPath(dir, gitLine(join(dir, file))) !== expected)
        throw new ReviewError("Путь не соответствует рабочей копии Git.");
    });
  }
  return main;
}

function localRoots(cwd: string) {
  const roots = new Map([[cwd, ""]]);
  if (process.platform === "win32") return roots;
  for (let root = cwd; ; root = dirname(root)) {
    const label = relative(cwd, join(root, ".git")).split(sep).join("/");
    const marker = at(label, () => stat(join(root, ".git")));
    if (marker) {
      if (marker.isSymbolicLink())
        throw new FileReviewError(label + " — Символическая ссылка вместо служебного каталога Git.");
      if (root === homedir() || !owned(at(label, () => lstatSync(root))) || !owned(marker)) break;
      const main = marker.isDirectory() ? root : at(label, () => mainCheckout(root, label));
      if (root !== cwd) roots.set(root, relative(cwd, root).split(sep).join("/") + "/");
      if (main !== root && main !== homedir()) roots.set(main, "[main]/");
      break;
    }
    if (root === dirname(root)) break;
  }
  return roots;
}

const unsafeDisplay = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u;
type Link = NonNullable<ClaudeProjectReview["links"]>[number];

// Only a digest of each exact source/destination pair is stored on this machine.
export function claudeLinkKey(link: Link) {
  return createHash("sha256").update(JSON.stringify([link.path, link.target])).digest("hex");
}

export function readClaudeProject(
  projectRoot: string,
  granted: ReadonlySet<string> = new Set(),
): ClaudeProjectReview {
  const files: ClaudeProjectReview["files"] = [];
  const links: Link[] = [];
  const digest = createHash("sha256");
  const config = { entries: 256, bytes: 4 * 1024 * 1024 };
  const markdown = { entries: 1024, bytes: 4 * 1024 * 1024 };
  const ancestors = new Set<string>();

  // Resolve only the destination and its metadata for a new link. Neither
  // open the file nor enumerate the directory until this pair is approved.
  function visit(
    path: string,
    label: string,
    kind: "file" | "directory" | "either",
    inspect: (resolved: string, entry: Stats) => void,
    optional = true,
  ) {
    at(label, () => {
      if (unsafeDisplay.test(label))
        throw new FileReviewError(JSON.stringify(label).replace(/[\u202a-\u202e\u2066-\u2069]/gu, "�") + " — В пути есть управляющие символы.");
      const original = optional ? stat(path) : lstatSync(path);
      if (!original) return;
      const link = original.isSymbolicLink();
      let resolved = path;
      if (link) {
        try {
          resolved = realpathSync.native(path);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT")
            throw new ReviewError("Цель символической ссылки не найдена.");
          throw error;
        }
      }
      if (link && (unsafeDisplay.test(resolved) || resolved.includes("\uFFFD")))
        throw new ReviewError("В пути назначения есть нечитаемые или управляющие символы.");
      const entry = link ? lstatSync(resolved) : original;
      if (kind === "directory" && !entry.isDirectory())
        throw new ReviewError("Ожидалась папка.");
      if (kind === "file" && !entry.isFile())
        throw new ReviewError("Ожидался обычный файл.");
      if (!entry.isFile() && !entry.isDirectory())
        throw new ReviewError("Ожидался обычный файл или папка.");
      if (link && entry.isFile() && entry.nlink !== 1)
        throw new ReviewError("У файла несколько жёстких ссылок.");
      const identity = entry.dev + ":" + entry.ino;
      if (entry.isDirectory() && ancestors.has(identity))
        throw new ReviewError("Цикл символических ссылок на папки.");
      if (link) {
        const pair = { path: label, target: resolved };
        links.push(pair);
        const approved = granted.has(claudeLinkKey(pair));
        digest.update(JSON.stringify(["link", label, readlinkSync(path), resolved, approved]));
        if (!approved) {
          // A replacement or edit between display and approval invalidates
          // this preview, even when both targets have the same size.
          digest.update(JSON.stringify([identity, entry.ctimeMs, entry.size]));
          return;
        }
      }
      if (entry.isDirectory()) ancestors.add(identity);
      inspect(resolved, entry);
      if (entry.isDirectory()) ancestors.delete(identity);
      if (!same(entry, lstatSync(resolved)) ||
          (link && (!same(original, lstatSync(path)) || realpathSync.native(path) !== resolved)))
        throw changed();
    });
  }

  function record(path: string, entry: Stats, budget = config) {
    const bytes = readRegular(path, entry, Math.min(budget.bytes, 1024 * 1024));
    budget.bytes -= bytes.length;
    if (budget === markdown && !hasFrontmatterHooks(bytes)) return;
    digest.update(JSON.stringify([path, bytes.length, entry.mode])).update(bytes);
    return bytes;
  }

  function collect(path: string, label: string, source: "hooks" | "skills" | "agents", depth = 0): number {
    if (depth > 8) throw new ReviewError("Превышена глубина вложенности папок Claude (8).");
    const budget = source === "hooks" ? config : markdown;
    const names: string[] = [];
    const dir = opendirSync(path);
    try {
      for (let file; (file = dir.readSync());) {
        if (--budget.entries < 0)
          throw new ReviewError(source === "hooks"
            ? "В папках хуков больше 256 файлов и папок."
            : "В папках навыков и агентов больше 1024 файлов и папок.");
        if (file.name.includes("\uFFFD")) throw new ReviewError("Не удалось распознать имя файла.");
        names.push(file.name);
      }
    } finally {
      dir.closeSync();
    }
    let count = 0;
    for (const name of names.sort()) {
      const child = label + "/" + name;
      visit(join(path, name), child, "either", (file, entry) => {
        if (entry.isDirectory()) {
          count += collect(file, child, source, depth + 1);
          return;
        }
        if (source === "skills" && name.toUpperCase() !== "SKILL.MD") return;
        if (source === "agents" && !name.toLowerCase().endsWith(".md")) return;
        if (record(file, entry, budget)) count++;
      }, false);
    }
    return count;
  }

  try {
    visit(projectRoot, ".", "directory", (folder) => {
      const cwd = realpathSync(folder);
      for (const [root, prefix] of localRoots(cwd)) {
        const label = prefix + ".claude";
        visit(join(root, ".claude"), label, "directory", (dir, entry) => {
          if (root !== cwd && !owned(entry)) return;
          for (const name of ["settings.json", "settings.local.json"]) {
            if (root !== cwd && name === "settings.json") continue;
            const path = label + "/" + name;
            visit(join(dir, name), path, "file", (file, info) => {
              files.push({ path, hooks: hookEvents(record(file, info)!) });
            });
          }
          for (const source of ["hooks", "skills", "agents"] as const) {
            if (root !== cwd && source !== "hooks") continue;
            const path = label + "/" + source;
            visit(join(dir, source), path, "directory", (folder) => {
              if (collect(folder, path, source))
                files.push({ path: path + "/", hooks: [] });
            });
          }
        });
      }
    }, false);
    return { files, revision: digest.digest("hex"), ...(links.length && { links }) };
  } catch (error) {
    return {
      files: [],
      revision: "",
      ...(links.length && { links }),
      error: error instanceof ReviewError ? error.message : "Не удалось прочитать папку проекта Claude.",
    };
  }
}
