import { constants } from "node:fs";
import { access, opendir, stat } from "node:fs/promises";
import { basename, delimiter, isAbsolute, join, resolve } from "node:path";

interface TerminalQuery {
  kind: "command" | "directory";
  prefix: string;
  cwd: string;
  home: string;
  path: string;
  shell: string;
}

const unsafe = /[\p{Cc}\p{Bidi_Control}\uFFFD\u2028\u2029]/u;
const common =
  "cd pwd ls cat git grep echo mkdir mv cp rm find npm node python3 pip3 docker ssh curl sudo".split(
    " ",
  );
const rank = new Map(common.map((name, i) => [name, i]));
const builtins =
  "alias bg cd command echo eval exec exit export false fg getopts hash jobs kill printf pwd read return set shift test trap true type ulimit umask unalias unset wait".split(
    " ",
  );

type Candidate = {
  name: string;
  // Defer filesystem checks until this name would actually be shown.
  check?: () => Promise<boolean>;
  valid?: Promise<boolean>;
};

async function scan(
  locations: string[],
  kind: TerminalQuery["kind"],
  leaf = "",
) {
  const candidates: Candidate[] = [];
  let remaining = 12_000;
  for (const directory of locations) {
    try {
      const entries = await opendir(directory, { bufferSize: 128 });
      if (leaf === "." || leaf === "..") candidates.push({ name: leaf });
      for await (const entry of entries) {
        if (remaining-- === 0) return candidates;
        const name = entry.name;
        if (!name.startsWith(leaf) || unsafe.test(name)) continue;
        const link = entry.isSymbolicLink();
        if (kind === "directory") {
          if (entry.isDirectory()) candidates.push({ name });
          else if (link)
            candidates.push({
              name,
              check: async () =>
                (await stat(resolve(directory, name))).isDirectory(),
            });
        } else if (entry.isFile() || link) {
          candidates.push({
            name,
            check: async () => {
              const file = resolve(directory, name);
              if (link && !(await stat(file)).isFile()) return false;
              await access(file, constants.X_OK);
              return true;
            },
          });
        }
      }
    } catch {
      // Ignore missing or inaccessible PATH entries and unfinished paths.
    }
  }
  return candidates;
}

async function commands(locations: string[], shell: string) {
  const files = await scan(locations, "command");
  const names = [...builtins];
  if (shell === "bash" || shell === "zsh")
    names.push("dirs", "history", "popd", "pushd", "source", "typeset");
  if (shell === "zsh")
    names.push(
      "autoload",
      "bindkey",
      "print",
      "setopt",
      "unsetopt",
      "whence",
      "zle",
    );
  if (shell === "bash")
    names.push("bind", "compgen", "complete", "mapfile", "shopt");
  files.push(...names.map((name) => ({ name })));
  return files.sort(
    (a, b) =>
      (rank.get(a.name) ?? common.length) -
        (rank.get(b.name) ?? common.length) || a.name.localeCompare(b.name),
  );
}

async function matches(entries: Candidate[], prefix: string) {
  const results = new Set<string>();
  const possible = entries.filter(
    ({ name }) =>
      name.startsWith(prefix) &&
      (prefix.startsWith(".") || !name.startsWith(".")),
  );
  for (
    let i = 0;
    i < Math.min(possible.length, 512) && results.size < 30;
    i += 16
  ) {
    const group = possible.slice(i, i + 16);
    const valid = await Promise.all(
      group.map(
        (entry) =>
          !entry.check || (entry.valid ??= entry.check().catch(() => false)),
      ),
    );
    for (const [j, entry] of group.entries()) {
      if (valid[j]) results.add(entry.name);
    }
  }
  return [...results].slice(0, 30);
}

/** One short-lived PATH index per PTY. Never evaluate text from the prompt. */
export function createTerminalCandidates() {
  let cache:
    { key: string; expires: number; entries: Promise<Candidate[]> } | undefined;
  return async ({
    kind,
    prefix,
    cwd,
    home,
    path,
    shell,
  }: TerminalQuery): Promise<string[]> => {
    if (prefix.length > 4096 || unsafe.test(prefix) || !isAbsolute(cwd))
      return [];
    if (kind === "command") {
      if (prefix.includes("/")) return [];
      const locations = [
        ...new Set(path.split(delimiter, 64).map((dir) => resolve(cwd, dir))),
      ];
      const name = basename(shell);
      const key = JSON.stringify([name, locations]);
      if (!cache || cache.key !== key || cache.expires <= Date.now()) {
        cache = {
          key,
          expires: Date.now() + 15_000,
          entries: commands(locations, name),
        };
      }
      return matches(await cache.entries, prefix);
    }
    const split = prefix.lastIndexOf("/") + 1;
    const base = prefix.slice(0, split);
    const leaf = prefix.slice(split);
    if (prefix === "~" && isAbsolute(home)) return ["~/"];
    if (base.startsWith("~/") && !isAbsolute(home)) return [];
    const directory = base.startsWith("~/")
      ? join(home, base.slice(2))
      : resolve(cwd, base);
    const entries = await scan([directory], "directory", leaf);
    entries.sort((a, b) => a.name.localeCompare(b.name));
    return (await matches(entries, leaf)).map((name) => base + name + "/");
  };
}
