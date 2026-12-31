import { constants } from "node:fs";
import { open, opendir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { replaceAgentExecutable } from "../../shared/agent-command.js";
import { parseAgentCommand } from "./command.js";
import { executableFile } from "./executable.js";
import {
  isLauncherName,
  parseLauncherCandidate,
} from "./launcher-candidate.js";

type Source = { source: "path" | "alias"; command: string; alias?: string };
const configs = [".zprofile", ".zshrc", ".bashrc"] as const;
const fileLimit = 256 * 1024;
const outside = (file: string, root: string) =>
  file !== root && !file.startsWith(root.endsWith(sep) ? root : root + sep);

/** Read a bounded regular file. Never source shell files or open a FIFO for blocking I/O. */
export async function readLauncherFile(
  home: string,
  projectRoot: string,
  name: (typeof configs)[number] | ".zsh_history" | ".bash_history",
) {
  if (!isAbsolute(home)) return;
  const history = name.endsWith("_history");
  try {
    const root = await realpath(projectRoot);
    const base = await realpath(home);
    const file = join(base, name);
    const path = await realpath(file);
    if (!outside(file, root) || !outside(path, root)) return;
    // Shell config may be managed by a dotfiles symlink. Never follow history links.
    if (history && file !== path) return;
    const before = await stat(path);
    if (!before.isFile() || (history && before.nlink !== 1)) return;
    if (!history && before.size > fileLimit) return;
    const handle = await open(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const current = await handle.stat();
      if (
        current.dev !== before.dev ||
        current.ino !== before.ino ||
        current.size !== before.size
      )
        return;
      const start = Math.max(0, current.size - fileLimit);
      const buffer = Buffer.alloc(current.size - start);
      for (let offset = 0; offset < buffer.length;) {
        const { bytesRead } = await handle.read(
          buffer,
          offset,
          buffer.length - offset,
          start + offset,
        );
        if (!bytesRead) return;
        offset += bytesRead;
      }
      return {
        text: buffer.toString("utf8"),
        modifiedMs: current.mtimeMs,
        truncated: start > 0,
      };
    } finally {
      await handle.close();
    }
  } catch {
    // These are optional files. Do not expose paths or contents on read errors.
    return;
  }
}

async function launcherPaths(projectRoot: string) {
  const root = await realpath(projectRoot);
  const dirs: { path: string; bare: boolean }[] = [];
  let bare = true;
  const path = process.env.PATH ?? "/usr/bin:/bin";
  for (const dir of new Set(path.split(delimiter, 64))) {
    if (!isAbsolute(dir) || /[\0\r\n]/.test(dir)) {
      // Pin later matches by path so an earlier untrusted directory cannot shadow them.
      bare = false;
      continue;
    }
    const canonical = await realpath(dir).catch(() => undefined);
    if (!canonical) continue;
    if (!outside(canonical, root) || !outside(resolve(dir), root)) {
      bare = false;
      continue;
    }
    dirs.push({ path: dir, bare });
  }
  return { root, dirs };
}

function resolver({ root, dirs }: Awaited<ReturnType<typeof launcherPaths>>) {
  return async (command: string) => {
    try {
      const { executable, env } = parseAgentCommand(command);
      if (Object.keys(env).length) return;
      const absolute = isAbsolute(executable);
      if (!absolute && executable.includes(sep)) return;
      if (absolute && !outside(await realpath(dirname(executable)), root))
        return;
      let bare = true;
      for (const dir of absolute ? [{ path: "", bare: true }] : dirs) {
        const file = absolute ? executable : join(dir.path, executable);
        if (!(await executableFile(file))) continue;
        const target = await realpath(file).catch(() => undefined);
        if (
          !target ||
          !outside(resolve(file), root) ||
          !outside(target, root)
        ) {
          bare = false;
          continue;
        }
        return bare && dir.bare
          ? command
          : replaceAgentExecutable(command, file);
      }
    } catch {
      // Malformed command or unavailable executable.
    }
    return;
  };
}

export async function createLauncherResolver(projectRoot: string) {
  return resolver(await launcherPaths(projectRoot));
}

async function pathNames(dirs: { path: string }[]) {
  const names = new Set<string>();
  let remaining = 20_000;
  for (const { path } of dirs) {
    try {
      for await (const entry of await opendir(path)) {
        if (remaining-- <= 0 || names.size >= 64) return names;
        const name = entry.name;
        if (!/^(?:codex|claude)$/i.test(name) && isLauncherName(name))
          names.add(name);
      }
    } catch {
      // Unreadable PATH directories are common on managed machines.
    }
  }
  return names;
}

export async function discoverLauncherSources(
  projectRoot: string,
): Promise<Source[]> {
  const paths = await launcherPaths(projectRoot);
  const resolveCommand = resolver(paths);
  const [names, files] = await Promise.all([
    pathNames(paths.dirs),
    Promise.all(
      configs.map((name) => readLauncherFile(homedir(), paths.root, name)),
    ),
  ]);
  const aliases = new Map<string, string>();
  for (const file of files) {
    if (!file) continue;
    for (const line of file.text.split(/\r?\n/)) {
      if (line.length > 1024 || aliases.size >= 64) continue;
      const match =
        /^\s*alias\s+([a-z0-9_][a-z0-9_.-]{0,63})=(?:'([^']+)'|"([^"$`\\]+)"|([a-z0-9_./~-]+))(?:\s+#.*)?\s*$/i.exec(
          line,
        );
      if (!match) continue;
      const parsed = parseLauncherCandidate(
        match[2] ?? match[3] ?? match[4],
        match[1],
      );
      if (parsed) aliases.set(match[1], parsed.command);
    }
  }
  const candidates: Source[] = [
    ...Array.from(aliases, ([alias, command]) => ({
      source: "alias" as const,
      alias,
      command,
    })),
    ...Array.from(names)
      .sort()
      .map((command) => ({ source: "path" as const, command })),
  ];
  const resolved = await Promise.all(
    candidates.map((item) => resolveCommand(item.command)),
  );
  const found = new Map<string, Source>();
  for (const [index, command] of resolved.entries()) {
    if (command && !found.has(command))
      found.set(command, { ...candidates[index], command });
  }
  return [...found.values()];
}
