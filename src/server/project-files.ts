import {
  type BigIntStats,
  type Stats,
  closeSync,
  constants,
  createWriteStream,
  fchmodSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { lstat, open, opendir, realpath } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
  win32,
} from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { PresentationGrid } from "../shared/types.js";
import { emptyPresentationDocument } from "../shared/presentation.js";
import type { ProjectContext } from "../shared/agents.js";
import {
  MAX_PROJECT_FILE_BYTES,
  projectDocumentFileKind,
  type CreateProjectFile,
  type DeleteProjectFile,
  type MoveProjectFile,
  type ProjectFileDeletion,
  type ProjectFileMove,
  type ProjectTextFile,
  type ProjectTree,
  type ProjectTreeEntry,
  type SaveProjectFile,
} from "../shared/project-files.js";
import { DEFAULT_EXPORT_FOLDER } from "../shared/query-exports.js";
import { BOARD_IMAGE_MAX_BYTES } from "../shared/board-images.js";
import { problem } from "./project-store.js";

type FileContext = Pick<ProjectContext, "projectRoot" | "dataDir">;

// Different 64-bit inodes can round to the same JS number on APFS.
const entryStat = (path: string) => lstatSync(path, { bigint: true });
const sameEntry = (a: BigIntStats | undefined, b: BigIntStats | undefined) =>
  !!a && !!b && a.dev === b.dev && a.ino === b.ino;

const excludedDirectories = new Set([
  ".git",
  ".miracle",
  "node_modules",
  "dist",
  "build",
  "coverage",
  ".next",
  ".nuxt",
  ".cache",
  ".turbo",
  ".venv",
  "venv",
  "__pycache__",
]);
const internalNames = new Set([".git", ".miracle"]);
// Jupyter can move deleted items to the trash on a shared project volume.
const volumeTrash = /^\.Trash-\d+$/;
const inside = (root: string, path: string) => {
  const rel = relative(root, path);
  return (
    rel === "" ||
    (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`))
  );
};
const validRelativePath = (path: string) =>
  path.length > 0 &&
  path.length <= 4096 &&
  !isAbsolute(path) &&
  !win32.isAbsolute(path) &&
  // Node encodes lone surrogates as U+FFFD, which could name a different file.
  !/[\\\u0000-\u001f\u007f\ud800-\udfff]/u.test(path) &&
  path.split("/").every((part) => part !== "" && part !== "." && part !== "..");

/** Resolve one component at a time, before inspecting any filesystem entry. */
function projectChild(root: string, parent: string, name: string) {
  const absolute = resolve(parent, name);
  const prefix = root.endsWith(sep) ? root : root + sep;
  if (!absolute.startsWith(prefix))
    throw problem(403, "Путь находится вне проекта", "INVALID_FILE_PATH");
  if (dirname(absolute) !== parent || basename(absolute) !== name)
    throw problem(400, "Недопустимый путь внутри проекта", "INVALID_FILE_PATH");
  return absolute;
}

function scope(context: FileContext) {
  const root = realpathSync.native(context.projectRoot);
  let data = resolve(context.dataDir);
  try {
    data = realpathSync.native(data);
  } catch {}
  const allowed = (path: string) =>
    inside(root, path) &&
    !inside(data, path) &&
    !relative(root, path)
      .split(sep)
      .some((part) => internalNames.has(part));
  return { root, data, allowed };
}

/** Validate paths only. Native CLI tools retain responsibility for reading files. */
export function validateProjectFiles(
  context: FileContext,
  paths: string[],
): string[] {
  if (paths.length > 20) throw problem(400, "Можно указать не более 20 файлов");
  const { root, allowed } = scope(context);
  return [...new Set(paths)].map((path) => {
    if (!validRelativePath(path))
      throw problem(
        400,
        "Нужен относительный путь к файлу проекта",
        "INVALID_FILE_REFERENCE",
      );
    const absolute = join(root, path);
    if (!allowed(absolute))
      throw problem(
        400,
        "Служебные файлы Miracle недоступны для ссылки",
        "INVALID_FILE_REFERENCE",
      );
    let real: string;
    try {
      real = realpathSync(absolute);
    } catch {
      throw problem(
        400,
        `Файл не найден или недоступен: ${path}`,
        "INVALID_FILE_REFERENCE",
      );
    }
    if (!allowed(real))
      throw problem(
        400,
        `Файл находится вне доступной папки проекта: ${path}`,
        "INVALID_FILE_REFERENCE",
      );
    try {
      if (!lstatSync(real).isFile()) throw new Error("Not a regular file");
    } catch {
      throw problem(
        400,
        `Нужен доступный обычный файл: ${path}`,
        "INVALID_FILE_REFERENCE",
      );
    }
    return path;
  });
}

const byFileName = new Intl.Collator("en", { numeric: true });

export async function searchProjectFiles(
  context: FileContext,
  query: string,
  limits: { maxEntries?: number; explorer?: boolean } = {},
): Promise<{ files: string[]; folders?: string[]; truncated: boolean }> {
  const { root, allowed } = scope(context);
  const needle = query.normalize("NFC").toLocaleLowerCase();
  const queue = [{ path: root, relative: "", depth: 0 }];
  const files: string[] = [];
  const folders: string[] = [];
  const maxEntries = limits.maxEntries ?? 10000;
  let visited = 0,
    truncated = false;
  const compare = (a: string, b: string) => {
    const score = (value: string) => {
      const lower = value.normalize("NFC").toLocaleLowerCase();
      const name = lower.split("/").at(-1)!;
      return name === needle
        ? 0
        : name.startsWith(needle)
          ? 1
          : lower.startsWith(needle)
            ? 2
            : 3;
    };
    return score(a) - score(b) || (a < b ? -1 : a > b ? 1 : 0);
  };
  for (let cursor = 0; cursor < queue.length; cursor++) {
    if (visited >= maxEntries) {
      truncated = true;
      break;
    }
    const directory = queue[cursor];
    try {
      // Recheck queued directories: a rename or symlink replacement must not
      // make the scanner enumerate a different project or internal storage.
      if (
        !allowed(realpathSync(directory.path)) ||
        lstatSync(directory.path).isSymbolicLink()
      )
        continue;
      const entries = await opendir(directory.path);
      for await (const entry of entries) {
        if (++visited > maxEntries) {
          truncated = true;
          break;
        }
        const rel = directory.relative
          ? `${directory.relative}/${entry.name}`
          : entry.name;
        if (!validRelativePath(rel)) continue;
        const path = join(directory.path, entry.name);
        if (!allowed(path)) continue;
        if (entry.isDirectory()) {
          if (volumeTrash.test(entry.name) || excludedDirectories.has(entry.name.toLowerCase()) ||
              entry.name.toLowerCase() === ".codegraph") continue;
          if (limits.explorer && needle && rel.normalize("NFC").toLocaleLowerCase().includes(needle)) {
            try {
              explorerPath(context, rel, true);
            } catch {
              continue;
            }
            folders.push(rel);
            folders.sort(compare);
            if (folders.length > 40) {
              folders.pop();
              truncated = true;
            }
          }
          if (directory.depth >= 64) {
            truncated = true;
            continue;
          }
          queue.push({ path, relative: rel, depth: directory.depth + 1 });
        } else if (entry.isFile() || entry.isSymbolicLink()) {
          if (!rel.normalize("NFC").toLocaleLowerCase().includes(needle))
            continue;
          try {
            if (limits.explorer) explorerPath(context, rel);
            else validateProjectFiles(context, [rel]);
          } catch {
            continue;
          }
          files.push(rel);
          files.sort(compare);
          if (files.length > 40) {
            files.pop();
            truncated = true;
          }
        }
      }
    } catch {
      truncated = true;
    }
  }
  return { files, truncated, ...(folders.length ? { folders } : {}) };
}

function fileError(error: unknown): never {
  if ((error as { statusCode?: number })?.statusCode) throw error;
  const code = (error as NodeJS.ErrnoException)?.code;
  if (code === "ENOENT" || code === "ENOTDIR")
    throw problem(404, "Файл или папка не найдены", "FILE_NOT_FOUND");
  if (code === "EACCES" || code === "EPERM" || code === "EROFS")
    throw problem(403, "Нет доступа к файлу или папке", "FILE_ACCESS_DENIED");
  if (code === "ELOOP")
    throw problem(
      403,
      "Символические ссылки недоступны в проводнике",
      "INVALID_FILE_PATH",
    );
  throw error;
}

/** Reject symbolic links in the selected path, including parent directories. */
export function explorerPath(
  context: FileContext,
  path: string,
  kind: boolean | "entry" = false,
) {
  return inspectExplorerEntry(context, path, kind).absolute;
}

function inspectExplorerEntry(
  context: FileContext,
  path: string,
  kind: boolean | "entry",
) {
  return inspectProjectPath(context, path, kind, entryStat);
}

function inspectProjectPath<T extends BigIntStats | Stats>(
  context: FileContext,
  path: string,
  kind: boolean | "entry",
  stat: (absolute: string) => T,
) {
  if (!(kind === true && path === "") && !validRelativePath(path))
    throw problem(
      400,
      "Нужен относительный путь внутри проекта",
      "INVALID_FILE_PATH",
    );
  const { root, data, allowed } = scope(context);
  let dataIdentity: BigIntStats | undefined;
  try {
    dataIdentity = entryStat(data);
  } catch {}
  let absolute = root;
  for (const part of path ? path.split("/") : []) {
    absolute = projectChild(root, absolute, part);
    if (!allowed(absolute) || internalNames.has(part.toLowerCase()))
      throw problem(
        403,
        "Служебная папка недоступна в проводнике",
        "INVALID_FILE_PATH",
      );
    const info = entryStat(absolute);
    if (info.isSymbolicLink())
      throw problem(
        403,
        "Символические ссылки недоступны в проводнике",
        "INVALID_FILE_PATH",
      );
    if (
      info.isDirectory() &&
      (excludedDirectories.has(part.toLowerCase()) ||
        part.toLowerCase() === ".codegraph" ||
        sameEntry(info, dataIdentity))
    )
      throw problem(
        403,
        "Служебная папка недоступна в проводнике",
        "INVALID_FILE_PATH",
      );
  }
  if (!allowed(realpathSync(absolute)))
    throw problem(
      403,
      "Путь находится вне доступной папки проекта",
      "INVALID_FILE_PATH",
    );
  const info = stat(absolute);
  if (
    kind === true
      ? !info.isDirectory()
      : !info.isFile() && !(kind === "entry" && info.isDirectory())
  )
    throw problem(
      400,
      kind === true
        ? "Нужна папка проекта"
        : kind === "entry"
          ? "Нужен обычный файл или папка проекта"
          : "Нужен обычный файл проекта",
      "INVALID_FILE_PATH",
    );
  return { absolute, info };
}

/** Use filesystem identity spelling for claims; missing files need a valid parent. */
export function projectFileWorkPath(
  context: FileContext,
  path: string,
): string {
  return projectWorkPath(context, path);
}

export function projectWorkPath(context: FileContext, path: string, entry = false) {
  try {
    let absolute: string;
    try {
      absolute = realpathSync.native(
        explorerPath(context, path, entry ? "entry" : false),
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      if (!validRelativePath(path)) throw error;
      const parent = dirname(path) === "." ? "" : dirname(path);
      absolute = join(
        realpathSync.native(explorerPath(context, parent, true)),
        basename(path),
      );
      const { allowed } = scope(context);
      if (!allowed(absolute) || internalNames.has(basename(path).toLowerCase()))
        throw problem(403, "Служебный путь недоступен", "INVALID_FILE_PATH");
    }
    return relative(scope(context).root, absolute).split(sep).join("/");
  } catch (error) {
    return fileError(error);
  }
}

/** Case aliases of missing names have no realpath; check the existing parent. */
export function caseInsensitiveAt(path: string): boolean {
  let directory = path;
  while (dirname(directory) !== directory) {
    const parent = dirname(directory);
    const name = basename(directory);
    const alternate = name.replace(/[a-z]/i, (letter) =>
      letter === letter.toLowerCase()
        ? letter.toUpperCase()
        : letter.toLowerCase(),
    );
    if (alternate !== name) {
      try {
        return realpathSync.native(join(parent, alternate)) === directory;
      } catch {
        return false;
      }
    }
    directory = parent;
  }
  return false;
}

/** Match a canonical file claim against an entry, including a missing destination. */
export function projectEntryWorkMatcher(
  context: FileContext,
  path: string,
  descendants: boolean,
) {
  const canonical = projectWorkPath(context, path, true);
  const slash = canonical.lastIndexOf("/");
  const parent = canonical.slice(0, slash + 1);
  const name = canonical.slice(slash + 1);
  const absoluteParent = join(scope(context).root, parent);
  let caseInsensitive: boolean | undefined;
  return (file: string) => {
    if (!file.startsWith(parent)) return false;
    const rest = file.slice(parent.length);
    const claimed = descendants ? rest.split("/", 1)[0] : rest;
    if (claimed === name) return true;
    const fold = (part: string) => part.normalize("NFC").toLowerCase();
    return (
      fold(claimed) === fold(name) &&
      (caseInsensitive ??= caseInsensitiveAt(absoluteParent))
    );
  };
}

export async function listProjectTree(
  context: FileContext,
  path = "",
  limits: { maxEntries?: number; pinnedDirectory?: string } = {},
): Promise<ProjectTree> {
  // Keep the API's numeric sizes and Node's rounded Date values in listings.
  const metadata = (absolute: string) => lstatSync(absolute);
  try {
    const absolute = explorerPath(context, path, true);
    const result: ProjectTree = { path, entries: [], truncated: false };
    const directory = await opendir(absolute);
    const maxEntries = limits.maxEntries ?? 2000;
    let visited = 0;
    for await (const entry of directory) {
      if (entry.isDirectory() && volumeTrash.test(entry.name)) continue;
      if (++visited > maxEntries) {
        result.truncated = true;
        break;
      }
      if (!entry.isFile() && !entry.isDirectory()) continue;
      const child = path ? `${path}/${entry.name}` : entry.name;
      try {
        const { info } = inspectProjectPath(context, child, entry.isDirectory(), metadata);
        result.entries.push({
          path: child,
          name: entry.name,
          kind: entry.isDirectory() ? "directory" : "file",
          updatedAt: info.mtime.toISOString(),
          ...(entry.isFile() ? { size: info.size } : {}),
        });
      } catch {
        // Files may disappear during enumeration; inaccessible entries stay hidden.
      }
    }
    const prefix = path ? path + "/" : "";
    const pinnedName = limits.pinnedDirectory?.startsWith(prefix)
      ? limits.pinnedDirectory.slice(prefix.length).split("/")[0]
      : undefined;
    const pinned = pinnedName ? prefix + pinnedName : undefined;
    if (pinned && pinnedName && maxEntries > 0 && result.truncated &&
      !result.entries.some((entry) => entry.path === pinned)) {
      // The mount may be beyond the scan limit, or disappear during enumeration.
      try {
        const { info } = inspectProjectPath(context, pinned, true, metadata);
        if (result.entries.length >= maxEntries) result.entries.pop();
        result.entries.push({
          kind: "directory",
          name: pinnedName,
          path: pinned,
          updatedAt: info.mtime.toISOString(),
        });
      } catch {}
    }
    result.entries.sort(
      (a, b) =>
        Number(b.kind === "directory" && b.path === pinned) -
          Number(a.kind === "directory" && a.path === pinned) ||
        Number(b.kind === "directory") - Number(a.kind === "directory") ||
        byFileName.compare(a.name, b.name) ||
        (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
    );
    return result;
  } catch (error) {
    fileError(error);
  }
}

const tooLarge = () =>
  problem(
    413,
    "Файл больше 2 МиБ и не может быть открыт в редакторе",
    "FILE_TOO_LARGE",
  );
const notText = () =>
  problem(
    415,
    "Редактор поддерживает текстовые файлы в кодировке UTF-8",
    "FILE_NOT_TEXT",
  );
const conflict = () =>
  problem(
    409,
    "Файл изменён на диске. Загрузите актуальную версию перед сохранением",
    "FILE_REVISION_CONFLICT",
  );
const binaryControls = /[\u0000-\u0008\u000b\u000e-\u001f\u007f]/;

function readProjectBytes(context: FileContext, path: string, image = false, singleLink = false) {
  const maxBytes = image ? BOARD_IMAGE_MAX_BYTES : MAX_PROJECT_FILE_BYTES;
  const overLimit = image
    ? () => problem(413, "Изображение больше 5 МиБ.", "INVALID_BOARD_IMAGE")
    : tooLarge;
  const absolute = explorerPath(context, path);
  const fd = openSync(
    absolute,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    // Keep fractional birthtimeMs in the persisted editor binding.
    const info = fstatSync(fd);
    const current = inspectExplorerEntry(context, path, false).info;
    if (!info.isFile() || !sameEntry(fstatSync(fd, { bigint: true }), current))
      throw conflict();
    if ((image || singleLink) && info.nlink !== 1)
      throw problem(
        403,
        image ? "Выберите обычный файл изображения." : "Для команды нужен файл без жёстких ссылок.",
        "INVALID_FILE_PATH",
      );
    if (info.size > maxBytes) throw overLimit();
    // One extra byte detects growth without reserving the file limit for every edit.
    const buffer = Buffer.alloc(info.size + 1);
    let length = 0;
    while (length < buffer.length) {
      const count = readSync(
        fd,
        buffer,
        length,
        buffer.length - length,
        length,
      );
      if (!count) break;
      length += count;
    }
    const after = fstatSync(fd);
    if (after.size > maxBytes || length > maxBytes) throw overLimit();
    if (
      length !== info.size ||
      info.size !== after.size ||
      info.mtimeMs !== after.mtimeMs ||
      info.ctimeMs !== after.ctimeMs
    )
      throw conflict();
    return { absolute, info, bytes: buffer.subarray(0, length) };
  } finally {
    closeSync(fd);
  }
}

/** Reuse the explorer's path and file identity checks before image validation. */
export function readProjectImageBytes(context: FileContext, path: string) {
  try {
    return readProjectBytes(context, path, true).bytes;
  } catch (error) {
    return fileError(error);
  }
}

function readText(context: FileContext, path: string, singleLink = false) {
  const { absolute, info, bytes } = readProjectBytes(context, path, false, singleLink);
  let content: string;
  try {
    // Preserve an optional UTF-8 BOM so an unchanged save is byte-for-byte stable.
    content = new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: true,
    }).decode(bytes);
  } catch {
    throw notText();
  }
  if (binaryControls.test(content)) throw notText();
  const document: ProjectTextFile = {
    path,
    name: basename(path),
    content,
    revision: createHash("sha256").update(bytes).digest("hex"),
    size: bytes.length,
    updatedAt: info.mtime.toISOString(),
  };
  return {
    document,
    absolute,
    mode: info.mode,
    identity: [info.dev, info.ino, info.birthtimeMs].join(":"),
  };
}

type BindFileEditor = (
  file: ProjectTextFile,
  identity: string,
  previousIdentity?: string,
) => ProjectTextFile;

export function readProjectFile(
  context: FileContext,
  path: string,
  bind?: BindFileEditor,
  singleLink = false,
): ProjectTextFile {
  try {
    const { document, identity } = readText(context, path, singleLink);
    return bind ? bind(document, identity) : document;
  } catch (error) {
    fileError(error);
  }
}

/** Search uses the explorer's text boundary, but never blocks HTTP on file I/O. */
export async function scanProjectTextFiles(
  context: FileContext,
  visit: (file: ProjectTextFile) => void,
  signal?: AbortSignal,
  excludedFiles?: ReadonlySet<string>,
): Promise<{ incomplete: boolean }> {
  const { root, data, allowed } = scope(context);
  const dataIdentity = await lstat(data, { bigint: true }).catch(() => undefined);
  const check = () => signal?.throwIfAborted();
  const accessible = async (path: string, directory = false) => {
    check();
    if (!(directory && path === "") && !validRelativePath(path))
      throw problem(403, "Недоступный путь проекта", "INVALID_FILE_PATH");
    let absolute = root;
    for (const part of path ? path.split("/") : []) {
      absolute = projectChild(root, absolute, part);
      if (!allowed(absolute) || internalNames.has(part.toLowerCase()))
        throw problem(403, "Служебная папка", "INVALID_FILE_PATH");
      const info = await lstat(absolute, { bigint: true });
      if (
        info.isSymbolicLink() ||
        (info.isDirectory() &&
          (excludedDirectories.has(part.toLowerCase()) ||
            part.toLowerCase() === ".codegraph" ||
            sameEntry(info, dataIdentity)))
      )
        throw problem(403, "Недоступный путь проекта", "INVALID_FILE_PATH");
    }
    if (!allowed(await realpath(absolute)))
      throw problem(403, "Путь вне проекта", "INVALID_FILE_PATH");
    const info = await lstat(absolute, { bigint: true });
    if (directory ? !info.isDirectory() : !info.isFile()) throw conflict();
    check();
    return { absolute, info };
  };
  const read = async (path: string) => {
    const { absolute } = await accessible(path);
    const handle = await open(
      absolute,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const info = await handle.stat();
      const current = await accessible(path);
      if (!info.isFile() || !sameEntry(await handle.stat({ bigint: true }), current.info))
        throw conflict();
      if (info.size > MAX_PROJECT_FILE_BYTES) throw tooLarge();
      const buffer = Buffer.alloc(
        Math.min(MAX_PROJECT_FILE_BYTES + 1, info.size + 1),
      );
      let length = 0;
      while (length < buffer.length) {
        check();
        const { bytesRead } = await handle.read(
          buffer,
          length,
          buffer.length - length,
          length,
        );
        if (!bytesRead) break;
        length += bytesRead;
      }
      const after = await handle.stat();
      if (
        after.size > MAX_PROJECT_FILE_BYTES ||
        length > MAX_PROJECT_FILE_BYTES
      )
        throw tooLarge();
      if (
        info.size !== after.size ||
        info.mtimeMs !== after.mtimeMs ||
        info.ctimeMs !== after.ctimeMs
      )
        throw conflict();
      const bytes = buffer.subarray(0, length);
      let content: string;
      try {
        content = new TextDecoder("utf-8", {
          fatal: true,
          ignoreBOM: true,
        }).decode(bytes);
      } catch {
        throw notText();
      }
      if (binaryControls.test(content)) throw notText();
      check();
      visit({
        path,
        name: basename(path),
        content,
        // Most files never enter the result list. Only hash a selected hit,
        // using the exact bytes that were searched and validated above.
        get revision() { return createHash("sha256").update(bytes).digest("hex"); },
        size: length,
        updatedAt: info.mtime.toISOString(),
      });
    } finally {
      await handle.close();
    }
  };
  let incomplete = false;
  const pending = new Set<Promise<void>>();
  const directories = [""];
  try {
    for (let cursor = 0; cursor < directories.length; cursor++) {
      check();
      const path = directories[cursor];
      try {
        const { absolute } = await accessible(path, true);
        const directory = await opendir(absolute);
        for await (const entry of directory) {
          check();
          const relativePath = path ? `${path}/${entry.name}` : entry.name;
          if (
            !validRelativePath(relativePath) ||
            internalNames.has(entry.name.toLowerCase()) ||
            !allowed(join(root, relativePath))
          )
            continue;
          if (entry.isDirectory()) {
            if (
              !volumeTrash.test(entry.name) &&
              !excludedDirectories.has(entry.name.toLowerCase()) &&
              entry.name.toLowerCase() !== ".codegraph"
            )
              directories.push(relativePath);
          } else if (entry.isFile() && !excludedFiles?.has(relativePath)) {
            let task: Promise<void>;
            task = read(relativePath)
              .catch((error: unknown) => {
                if (
                  !signal?.aborted &&
                  !["FILE_TOO_LARGE", "FILE_NOT_TEXT"].includes(
                    (error as { code?: string }).code ?? "",
                  )
                )
                  incomplete = true;
              })
              .finally(() => pending.delete(task));
            pending.add(task);
            if (pending.size >= 4) await Promise.race(pending);
          }
        }
      } catch {
        check();
        incomplete = true;
      }
    }
  } finally {
    await Promise.all(pending);
  }
  check();
  return { incomplete };
}

function validateEntryName(name: string) {
  if (
    !name.trim() ||
    name === "." ||
    name === ".." ||
    /[\\/\u0000-\u001f\u007f<>:"|?*]/.test(name) ||
    Buffer.byteLength(name, "utf8") > 255 ||
    Buffer.from(name, "utf8").toString("utf8") !== name
  )
    throw problem(
      400,
      "Введите имя файла без пути и недопустимых символов (до 255 байт)",
      "INVALID_FILE_NAME",
    );
}

export function ensureProjectDirectory(
  context: FileContext,
  path: string,
  beforeWrite?: (path: string) => void,
) {
  if (!path) return;
  if (!validRelativePath(path))
    throw problem(400, "Нужен относительный путь внутри проекта", "INVALID_FILE_PATH");
  const parts = path.split("/");
  parts.forEach(validateEntryName);
  let directory = "";
  for (const name of parts) {
    const entry = createEntryPath(context, { directory, name }, true);
    if (!lstatSync(entry.absolute, { throwIfNoEntry: false })) {
      const checkParent = guardParent(context, entry);
      beforeWrite?.(entry.path);
      checkParent();
      mkdirSync(entry.absolute, { mode: 0o700 });
    }
    // Validate every existing component, including symlinks, before descending.
    explorerPath(context, entry.path, true);
    directory = entry.path;
  }
}

export function createEntryPath(
  context: FileContext,
  input: CreateProjectFile,
  folder = false,
) {
  const { directory, name } = input;
  validateEntryName(name);
  const parent = realpathSync.native(explorerPath(context, directory, true));
  const path = directory ? `${directory}/${name}` : name;
  if (!validRelativePath(path))
    throw problem(400, "Слишком длинный путь к файлу", "INVALID_FILE_PATH");
  const { root, allowed } = scope(context);
  const absolute = projectChild(root, parent, name);
  if (
    !allowed(absolute) ||
    internalNames.has(name.toLowerCase()) ||
    (folder &&
      (excludedDirectories.has(name.toLowerCase()) ||
        name.toLowerCase() === ".codegraph"))
  )
    throw problem(
      403,
      "Служебный путь недоступен в проводнике",
      "INVALID_FILE_PATH",
    );
  return { path, absolute };
}

const alreadyExists = () =>
  problem(
    409,
    "Файл или папка с таким именем уже существует",
    "FILE_ALREADY_EXISTS",
  );
function mutationFileError(error: unknown): never {
  if ((error as NodeJS.ErrnoException)?.code === "EEXIST")
    throw alreadyExists();
  if ((error as NodeJS.ErrnoException)?.code === "ENOTEMPTY")
    throw entryChanged();
  return fileError(error);
}

const entryChanged = () =>
  problem(409, "Файл или папка изменились на диске", "FILE_ENTRY_CHANGED");

/** A write must still target the directory selected before authorization. */
function guardParent(
  context: FileContext,
  target: ReturnType<typeof createEntryPath>,
) {
  const parent = dirname(target.absolute);
  const directory = dirname(target.path);
  const original = entryStat(parent);
  return () => {
    const current = inspectExplorerEntry(
      context,
      directory === "." ? "" : directory,
      true,
    );
    if (
      !sameEntry(original, current.info) ||
      realpathSync.native(current.absolute) !== parent
    )
      throw entryChanged();
  };
}

function inspectMutationEntry(context: FileContext, path: string) {
  return { path, ...inspectExplorerEntry(context, path, "entry") };
}

/** Do not filter or cap this walk: any protected descendant blocks the action. */
function inspectMutationTree(
  context: FileContext,
  path: string,
  original: BigIntStats,
) {
  const source = inspectMutationEntry(context, path);
  if (!sameEntry(source.info, original)) throw entryChanged();
  const { data } = scope(context);
  if (source.info.isDirectory()) {
    if (inside(realpathSync.native(source.absolute), data))
      throw problem(
        403,
        "Папка содержит служебные файлы Miracle",
        "INVALID_FILE_PATH",
      );
    if (source.info.dev !== entryStat(dirname(source.absolute)).dev)
      throw problem(403, "Папка находится на другом томе", "INVALID_FILE_PATH");
  }
  const entries = [source];
  for (let cursor = 0; cursor < entries.length; cursor++) {
    const entry = entries[cursor];
    if (!entry.info.isDirectory()) continue;
    if (
      !sameEntry(inspectExplorerEntry(context, entry.path, true).info, entry.info)
    )
      throw entryChanged();
    for (const bytes of readdirSync(entry.absolute, { encoding: "buffer" })) {
      const name = bytes.toString("utf8");
      if (!Buffer.from(name, "utf8").equals(bytes))
        throw problem(
          403,
          "Папка содержит недоступный путь",
          "INVALID_FILE_PATH",
        );
      const child = inspectMutationEntry(context, `${entry.path}/${name}`);
      if (child.info.dev !== entry.info.dev)
        throw problem(403, "Папка содержит другой том", "INVALID_FILE_PATH");
      entries.push(child);
    }
  }
  return entries;
}

export function createProjectDirectory(
  context: FileContext,
  input: CreateProjectFile,
  beforeWrite?: (path: string) => void,
): ProjectTreeEntry {
  try {
    const target = createEntryPath(context, input, true);
    if (lstatSync(target.absolute, { throwIfNoEntry: false })) throw alreadyExists();
    const checkParent = guardParent(context, target);
    beforeWrite?.(target.path);
    checkParent();
    mkdirSync(target.absolute);
    return { path: target.path, name: input.name, kind: "directory" };
  } catch (error) {
    return mutationFileError(error);
  }
}

export function moveProjectFile(
  context: FileContext,
  input: MoveProjectFile,
  beforeWrite?: (from: string, to: string, descendants: boolean) => void,
): ProjectFileMove {
  let destination: ReturnType<typeof createEntryPath> | undefined;
  let reserved: BigIntStats | undefined;
  try {
    const { absolute, info: original } = inspectMutationEntry(
      context,
      input.path,
    );
    const source = realpathSync.native(absolute);
    const folder = original.isDirectory();
    const name = input.name ?? basename(source);
    const target = createEntryPath(
      context,
      { directory: input.directory, name },
      folder,
    );
    const parent = dirname(target.absolute);
    const checkParent = guardParent(context, target);
    const result = { from: input.path, path: target.path, name };
    if (source === target.absolute || (folder && inside(source, parent)))
      throw problem(
        400,
        "Нельзя переместить объект в тот же путь или в его подпапку",
        "INVALID_FILE_MOVE",
      );
    if (folder && inside(target.absolute, scope(context).data))
      throw problem(
        403,
        "Служебный путь недоступен в проводнике",
        "INVALID_FILE_PATH",
      );
    const existing = lstatSync(target.absolute, { bigint: true, throwIfNoEntry: false });
    // A casing change may resolve to the source. A different hard link to
    // the same inode has its own realpath and remains a collision.
    const renameAlias =
      !!existing &&
      sameEntry(existing, original) &&
      realpathSync.native(target.absolute) === source;
    if (existing && !renameAlias) throw alreadyExists();
    beforeWrite?.(input.path, target.path, folder);
    if (folder) inspectMutationTree(context, input.path, original);
    checkParent();
    if (!sameEntry(inspectMutationEntry(context, input.path).info, original))
      throw entryChanged();
    if (renameAlias) {
      if (
        !sameEntry(entryStat(target.absolute), original) ||
        realpathSync.native(target.absolute) !== source
      )
        throw entryChanged();
      renameSync(source, target.absolute);
      return result;
    }
    if (folder) {
      // On supported POSIX platforms, rename can replace an empty directory.
      // Reserve the destination against normal concurrent creation. Node has no
      // no-replace directory rename: an equal-privilege external process can
      // still replace this empty placeholder after the final identity check.
      mkdirSync(target.absolute, { mode: 0o700 });
      destination = target;
      const placeholder = entryStat(target.absolute);
      if (!placeholder.isDirectory()) throw entryChanged();
      reserved = placeholder;
      if (
        !sameEntry(
          inspectExplorerEntry(context, target.path, true).info,
          reserved,
        )
      )
        throw entryChanged();
      renameSync(source, target.absolute);
      destination = undefined;
      return result;
    }
    // link is exclusive even if another process creates the destination now.
    // Unlike rename, it never overwrites an existing file, folder or symlink.
    linkSync(source, target.absolute);
    destination = target;
    reserved = original;
    const linked = entryStat(target.absolute);
    const current = inspectExplorerEntry(context, input.path, false).info;
    explorerPath(context, target.path);
    if (
      !linked.isFile() ||
      !sameEntry(original, linked) ||
      !sameEntry(current, original)
    )
      throw conflict();
    unlinkSync(source);
    destination = undefined;
    return result;
  } catch (error) {
    return mutationFileError(error);
  } finally {
    // Undo only our empty directory reservation or our newly created hard link.
    if (destination && reserved) {
      try {
        const current = inspectMutationEntry(context, destination.path).info;
        if (sameEntry(current, reserved)) {
          if (reserved.isDirectory()) rmdirSync(destination.absolute);
          else unlinkSync(destination.absolute);
        }
      } catch {}
    }
  }
}

export function deleteProjectEntry(
  context: FileContext,
  input: DeleteProjectFile,
  beforeWrite?: (path: string, descendants: boolean) => void,
): ProjectFileDeletion {
  try {
    const { path } = input;
    const { info } = inspectMutationEntry(context, path);
    // The target may have changed during the undo window.
    const kind = info.isDirectory() ? "directory" : "file";
    if (input.expectedKind && input.expectedKind !== kind) throw entryChanged();
    if (input.expectedUpdatedAt && info.mtime.toISOString() !== input.expectedUpdatedAt)
      throw entryChanged();
    beforeWrite?.(path, info.isDirectory());
    const entries = inspectMutationTree(context, path, info);
    // Remove only preflighted entries, children first. A late addition makes
    // rmdir fail instead of recursively deleting anything not inspected.
    for (const entry of entries.reverse()) {
      const current = inspectMutationEntry(context, entry.path);
      if (!sameEntry(current.info, entry.info)) throw entryChanged();
      if (entry.info.isDirectory()) rmdirSync(current.absolute);
      else unlinkSync(current.absolute);
    }
    return { path };
  } catch (error) {
    return mutationFileError(error);
  }
}

/** A failed write must never remove a file that has replaced our own. */
function removePartialFile(absolute: string, fd: number) {
  try {
    if (sameEntry(entryStat(absolute), fstatSync(fd, { bigint: true })))
      unlinkSync(absolute);
  } catch {}
}

function writeNewFile(absolute: string, content: string, mode = 0o666) {
  const fd = openSync(
    absolute,
    constants.O_WRONLY |
      constants.O_CREAT |
      constants.O_EXCL |
      constants.O_NOFOLLOW,
    mode,
  );
  try {
    if (content) writeFileSync(fd, content);
    fsyncSync(fd);
  } catch (error) {
    removePartialFile(absolute, fd);
    throw error;
  } finally {
    closeSync(fd);
  }
}

export function copyProjectFile(
  context: FileContext,
  input: CreateProjectFile & { path: string },
  beforeWrite?: (source: ProjectTextFile, destination: string) => void,
): { path: string; name: string } {
  try {
    const sourcePath = projectFileWorkPath(context, input.path);
    const { path, absolute } = createEntryPath(context, input);
    if (projectDocumentFileKind(sourcePath) || projectDocumentFileKind(path))
      throw problem(
        400,
        "Доски и презентации нельзя копировать как текстовые файлы",
        "INVALID_PROJECT_DOCUMENT",
      );
    if (extname(sourcePath).toLowerCase() !== extname(path).toLowerCase())
      throw problem(
        400,
        "Сохраните расширение исходного файла",
        "INVALID_FILE_NAME",
      );
    if (lstatSync(absolute, { throwIfNoEntry: false })) throw alreadyExists();
    const checkParent = guardParent(context, { path, absolute });
    const source = readProjectFile(context, sourcePath);
    beforeWrite?.(source, path);
    checkParent();
    // The copy has its own identity and cannot grant others access to private text.
    writeNewFile(absolute, source.content, 0o600);
    return { path, name: input.name };
  } catch (error) {
    return mutationFileError(error);
  }
}

function importName(name: string, attempt: number) {
  if (!attempt) return name;
  const extension = extname(name);
  const suffix = (attempt === 1 ? " (копия)" : ` (копия ${attempt})`) + extension;
  const stem = Array.from(name.slice(0, name.length - extension.length));
  // Keep the extension and truncate long names only at a Unicode boundary.
  while (stem.length && Buffer.byteLength(stem.join("") + suffix) > 255)
    stem.pop();
  return stem.join("") + suffix;
}

/** Stream raw bytes without the text editor's size or encoding restrictions. */
export async function importProjectFile(
  context: FileContext,
  input: CreateProjectFile,
  source: Readable,
  beforeWrite?: (path: string) => void,
): Promise<{ path: string; name: string }> {
  let temporary: string | undefined;
  let original: BigIntStats | undefined;
  try {
    const { directory, name: requestedName } = input;
    const target = createEntryPath(context, input);
    if (projectDocumentFileKind(target.path))
      throw problem(
        400,
        "Доски и презентации нельзя импортировать как обычные файлы",
        "INVALID_PROJECT_DOCUMENT",
      );
    const folder = dirname(target.absolute);
    const parent = entryStat(folder);
    // Keep partial downloads private. For a mounted folder, stage on its own
    // volume so the final exclusive hard link never needs a second copy.
    const data = lstatSync(context.dataDir, { bigint: true, throwIfNoEntry: false });
    const staging =
      data?.isDirectory() && data.dev === parent.dev ? context.dataDir : folder;
    temporary = join(staging, `.miracle-import-${randomUUID()}.tmp`);
    const fd = openSync(temporary, "wx", 0o600);
    original = fstatSync(fd, { bigint: true });
    await pipeline(source, createWriteStream(temporary, { fd, flush: true }));

    for (let attempt = 0; attempt < 1000; attempt++) {
      const name = importName(requestedName, attempt);
      const { path, absolute } = createEntryPath(context, { directory, name });
      if (lstatSync(absolute, { throwIfNoEntry: false })) continue;
      try {
        beforeWrite?.(path);
        if (
          !sameEntry(parent, inspectExplorerEntry(context, directory, true).info) ||
          !sameEntry(original, entryStat(temporary))
        )
          throw entryChanged();
        // A competing import can take this name even after the existence check.
        linkSync(temporary, absolute);
        return { path, name };
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "EEXIST" && code !== "FILE_ALREADY_EXISTS") throw error;
      }
    }
    throw alreadyExists();
  } catch (error) {
    // Undici reports an abort error when a rejected download is closed before
    // pipeline has installed its error handlers.
    if (!source.destroyed) source.once("error", () => {}).destroy();
    return mutationFileError(error);
  } finally {
    if (temporary && original) {
      try {
        if (sameEntry(original, entryStat(temporary))) unlinkSync(temporary);
      } catch {}
    }
  }
}

export function createProjectFile(
  context: FileContext,
  input: CreateProjectFile & { createParents?: boolean },
  beforeWrite?: (path: string) => void,
  bind?: BindFileEditor,
  defaultPresentationGrid?: () => PresentationGrid,
  initialText = "",
): ProjectTextFile {
  try {
    if (Buffer.byteLength(initialText, "utf8") > MAX_PROJECT_FILE_BYTES) throw tooLarge();
    if (binaryControls.test(initialText) || Buffer.from(initialText).toString() !== initialText) throw notText();
    if (input.createParents) {
      validateEntryName(input.name);
      ensureProjectDirectory(context, input.directory, beforeWrite);
    }
    const { path, absolute } = createEntryPath(context, input);
    const checkParent = guardParent(context, { path, absolute });
    beforeWrite?.(path);
    const kind = projectDocumentFileKind(path);
    const grid = kind === "presentation" ? defaultPresentationGrid?.() : undefined;
    const document =
      kind === "presentation"
        ? emptyPresentationDocument(grid)
        : kind === "board"
          ? { schemaVersion: 1, nodes: [], edges: [] }
          : null;
    checkParent();
    writeNewFile(
      absolute,
      document ? JSON.stringify(document, null, 2) + "\n" : initialText,
    );
    return readProjectFile(context, path, bind);
  } catch (error) {
    return mutationFileError(error);
  }
}

export function saveProjectFile(
  context: FileContext,
  path: string,
  input: SaveProjectFile,
  bind?: BindFileEditor,
): ProjectTextFile {
  try {
    const bytes = Buffer.from(input.content, "utf8");
    if (bytes.length > MAX_PROJECT_FILE_BYTES) throw tooLarge();
    if (
      binaryControls.test(input.content) ||
      bytes.toString("utf8") !== input.content
    )
      throw notText();
    const current = readText(context, path);
    if (current.document.revision !== input.baseRevision) throw conflict();
    const temporary = join(
      dirname(current.absolute),
      `.miracle-edit-${randomUUID()}.tmp`,
    );
    const fd = openSync(
      temporary,
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_EXCL |
        constants.O_NOFOLLOW,
      0o600,
    );
    try {
      writeFileSync(fd, bytes);
      fchmodSync(fd, current.mode & 0o777);
      fsyncSync(fd);
      // Recheck the target and the staged file while its inode is still pinned.
      if (readText(context, path).document.revision !== input.baseRevision)
        throw conflict();
      const staged = lstatSync(temporary, { bigint: true, throwIfNoEntry: false });
      if (!sameEntry(staged, fstatSync(fd, { bigint: true })))
        throw entryChanged();
      renameSync(temporary, current.absolute);
    } catch (error) {
      removePartialFile(temporary, fd);
      throw error;
    } finally {
      closeSync(fd);
    }
    const saved = readText(context, path);
    return bind
      ? bind(saved.document, saved.identity, current.identity)
      : saved.document;
  } catch (error) {
    return fileError(error);
  }
}

export function ensureExportFolder(
  context: FileContext,
  path: string,
  beforeWrite?: (path: string) => void,
) {
  if (!validRelativePath(path) || path.split("/").some((part) => part.startsWith(".")))
    throw problem(400, "Введите относительный путь к папке экспорта внутри проекта.", "INVALID_FILE_PATH");
  ensureProjectDirectory(context, path, beforeWrite);
  return relative(realpathSync.native(context.projectRoot), realpathSync.native(explorerPath(context, path, true)));
}

/** Prepare an export destination using the same scope and symlink checks as the explorer. */
export function queryExportDestination(
  context: FileContext & { exportFolder?: string },
  relativePath: string,
  beforeWrite?: (path: string) => void,
) {
  if (
    !validRelativePath(relativePath) ||
    !relativePath.toLowerCase().endsWith(".parquet") ||
    relativePath.split("/").some((part) => part.startsWith("."))
  )
    throw problem(
      400,
      "Введите относительный путь к файлу .parquet",
      "INVALID_FILE_PATH",
    );
  const parts = [context.exportFolder ?? DEFAULT_EXPORT_FOLDER, ...relativePath.split("/")];
  const name = parts.pop()!;
  const directory = ensureExportFolder(context, parts.join("/"), beforeWrite);
  const target = createEntryPath(context, { directory, name });
  if (lstatSync(target.absolute, { throwIfNoEntry: false }))
    throw alreadyExists();
  const checkParent = guardParent(context, target);
  beforeWrite?.(target.path);
  checkParent();
  return target;
}
