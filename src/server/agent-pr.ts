import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, realpathSync, statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import type { AgentPrPreview, AgentPrResult } from "../shared/project-git.js";
import { MAX_PROJECT_FILE_BYTES } from "../shared/project-files.js";
import { readProjectFile } from "./project-files.js";
import { ProjectGit, withProjectGitLock } from "./project-git.js";
import { problem, type ProjectStore } from "./project-store.js";

const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const split = (raw: string) => raw.split("\0").filter(Boolean);
const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const privatePath =
  /(?:^|\/)(?:\.miracle|\.git|\.codegraph|\.codex|\.claude|\.gitmodules|\.gitattributes|\.env(?:\..*)?|\.ssh|\.npmrc|\.netrc|id_rsa|id_ed25519|credentials?(?:\..*)?|secrets?(?:\..*)?|.*\.(?:duckdb|sqlite3?|db|pem|key|p12|pfx|parquet|zip|gz|tar)(?:-wal|-shm)?)(?:\/|$)/i;
const secret =
  /-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:password|passwd|api[_-]?key|access[_-]?token|client[_-]?secret)["']?\s*[:=]\s*["']?[^\s"']{4,}|(?:https?|postgres(?:ql)?|mysql):\/\/[^/\s][^/:\s]*:[^/\s]+@|\b(?:gh[pousr]_|github_pat_|sk-(?:proj-)?)[\w-]{16,}|\bAKIA[A-Z0-9]{16}\b|Authorization:\s*(?:Basic|Bearer)\s+\S+/i;
const unsafePath = (path: string) =>
  !path ||
  isAbsolute(path) ||
  /[\\\0-\x1f\uFFFD]/.test(path) ||
  path.split("/").some((part) => !part || part === "." || part === "..") ||
  privatePath.test(path);
const stale = () =>
  problem(
    409,
    "Изменились файлы, ветка, получатель или данные. Проверьте результат ещё раз.",
    "GIT_STALE",
  );
const terminal = () =>
  problem(
    409,
    "Настройки Git требуют ручного завершения в терминале.",
    "GIT_TERMINAL_REQUIRED",
  );
const unavailable = () =>
  problem(
    409,
    "Не удалось проверить удалённые ветки. Проверьте адрес и права доступа.",
    "GIT_REMOTE_UNAVAILABLE",
  );
// Git names can address several push URLs. Bind approval to one exact URL,
// not just the remote's name. Never include credentials in a DTO or error.
function endpoint(name: string, url: string) {
  if (/[\0-\x1f]|^[\w.-]+::/.test(url) || url.startsWith("-") || !url)
    throw terminal();
  let label = "",
    repositoryUrl: string | undefined;
  if (isAbsolute(url)) label = url;
  else {
    const scp = url.match(/^(?:[\w.-]+@)?([\w.-]+):(?!\/{2})(.+)$/);
    try {
      const parsed = new URL(scp ? "ssh://" + scp[1] + "/" + scp[2] : url);
      if (!["https:", "ssh:", "file:"].includes(parsed.protocol))
        throw terminal();
      if (
        parsed.password ||
        parsed.search ||
        parsed.hash ||
        (parsed.protocol === "https:" && parsed.username)
      )
        throw terminal();
      const path = parsed.pathname.replace(/(?:\.git)?\/?$/, "");
      label = parsed.host + path;
      if (
        parsed.protocol !== "file:" &&
        /^[a-z\d.-]+$/i.test(parsed.hostname) &&
        /^\/[\w.-]+(?:\/[\w.-]+)+$/.test(path) &&
        !parsed.port
      )
        repositoryUrl = "https://" + parsed.hostname + path;
    } catch {
      throw terminal();
    }
  }
  return { id: hash([name, url]), name, label, repositoryUrl, url };
}
type Endpoint = ReturnType<typeof endpoint>;
async function destinations(git: ProjectGit) {
  const names = (await git.run(["remote"])).split("\n").filter(Boolean);
  if (names.length > 64 || names.some((n) => !/^[\w][\w./-]*$/.test(n)))
    throw terminal();
  const result = new Map<string, Endpoint>();
  for (const name of names) {
    const urls = (
      await git
        .run(["remote", "get-url", "--push", "--all", name])
        .catch(() => {
          throw unavailable();
        })
    )
      .replace(/\n$/, "")
      .split("\n");
    for (const url of urls) {
      const item = endpoint(name, url);
      result.set(item.id, item);
    }
  }
  return [...result.values()];
}

function pushResult(
  ctx: AgentPrPreview,
  dest: Endpoint,
  sha: string,
): AgentPrResult {
  const { repositoryUrl } = dest;
  const result: AgentPrResult = { pushed: true, sha, branch: ctx.branch };
  if (repositoryUrl?.startsWith("https://github.com/")) {
    result.prUrl =
      repositoryUrl +
      "/compare/" +
      encodeURIComponent(ctx.base) +
      "..." +
      encodeURIComponent(ctx.branch) +
      "?expand=1";
  } else if (repositoryUrl?.startsWith("https://gitlab.com/")) {
    result.prUrl =
      repositoryUrl +
      "/-/merge_requests/new?" +
      new URLSearchParams({
        "merge_request[source_branch]": ctx.branch,
        "merge_request[target_branch]": ctx.base,
      });
  }
  return result;
}

// Pass the exact URL via one transient remote. It must not be part of the
// command line, and existing remote refspecs and mirror settings do not apply.
async function remoteCommand(
  git: ProjectGit,
  dest: Endpoint,
  args: string[],
  refs: string[],
) {
  const name = "miracle-pr-" + randomUUID();
  return git.run([...args, "--", name, ...refs], undefined, {
    env: {
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "remote." + name + ".url",
      GIT_CONFIG_VALUE_0: dest.url,
    },
  });
}

async function remoteRefs(
  git: ProjectGit,
  dest: Endpoint,
  ctx: AgentPrPreview,
) {
  const output = await remoteCommand(
    git,
    dest,
    ["ls-remote", "--symref"],
    ["HEAD", "refs/heads/" + ctx.base, "refs/heads/" + ctx.branch],
  ).catch(() => {
    throw unavailable();
  });
  const result = { base: "", branch: "" };
  for (const line of output.trim().split("\n").filter(Boolean)) {
    const [sha, ref] = line.split("\t");
    if (ref === "HEAD" && sha.startsWith("ref: ")) {
      if (sha === "ref: refs/heads/" + ctx.branch)
        throw problem(
          409,
          "Нельзя отправить PR в основную ветку удалённого репозитория.",
        );
      continue;
    }
    if (!oid.test(sha)) throw unavailable();
    if (ref === "refs/heads/" + ctx.base) result.base = sha;
    if (ref === "refs/heads/" + ctx.branch) result.branch = sha;
  }
  return result;
}

async function checkConfig(git: ProjectGit, root: string) {
  const config = split(
    await git.run(["config", "--show-scope", "--name-only", "--list", "-z"]),
  );
  for (let i = 0; i < config.length; i += 2) {
    const key = config[i + 1];
    if (
      /^(?:filter\..+\.(?:process|clean|smudge)|merge\..+\.driver|url\..*\.(?:push)?insteadof|branch\..+\.mergeoptions|core\.sshcommand|push\.pushoption|core\.worktree|hook\..*)$/i.test(
        key,
      ) ||
      (["local", "worktree"].includes(config[i]) &&
        /^(?:credential\..*helper|core\.askpass|http\.|remote\..+\.(?:receivepack|uploadpack|vcs))/.test(
          key,
        ))
    )
      throw terminal();
  }
  const [hooksPath, activePath, privateEntries, signing, commitSigning] =
    await Promise.all([
      git.run(["rev-parse", "--git-path", "hooks"]),
      git.run(["rev-parse", "--absolute-git-dir"]),
      git.run(["ls-files", "-z", "--", ".miracle"]),
      git.run(["config", "--get", "push.gpgsign"], undefined, {
        allowExit: [1],
      }),
      git.run(["config", "--get", "commit.gpgsign"], undefined, {
        allowExit: [1],
      }),
    ]);
  if (
    privateEntries ||
    [signing, commitSigning].some(
      (value) => value && !/^(?:off|no|false|0)$/i.test(value.trim()),
    )
  )
    throw terminal();
  const hooks = resolve(root, hooksPath.trim());
  // A checkout could introduce a post-merge hook under a tracked hooksPath.
  if (
    hooks.startsWith(root + sep) &&
    !hooks.startsWith(join(root, ".git") + sep)
  )
    throw terminal();
  for (const name of [
    "pre-push",
    "post-merge",
    "reference-transaction",
    "post-index-change",
    "pre-commit",
    "commit-msg",
    "post-commit",
    "prepare-commit-msg",
  ]) {
    const path = join(hooks, name);
    if (
      existsSync(path) &&
      (process.platform === "win32" || statSync(path).mode & 0o111)
    )
      throw terminal();
  }
  const active = activePath.trim();
  if (
    [
      "MERGE_HEAD",
      "REVERT_HEAD",
      "CHERRY_PICK_HEAD",
      "rebase-apply",
      "rebase-merge",
      "sequencer",
      "BISECT_LOG",
      "index.lock",
    ].some((name) => existsSync(join(active, name)))
  )
    throw problem(
      409,
      "Сначала завершите текущую операцию Git",
      "GIT_OPERATION_ACTIVE",
    );
}

type Change = ReturnType<ProjectStore["work"]["fileChanges"]>[number];
type Entry = Pick<Change, "path" | "before" | "after"> & { mode: string };

function currentFile(store: ProjectStore, entry: Entry) {
  const { path, after } = entry;
  const absolute = join(store.context.projectRoot, path);
  // No symlinks, hard links, mode changes, directories or binary data. Read
  // with the same canonical path and UTF-8 checks as the project editor.
  const info = lstatSync(absolute, { throwIfNoEntry: false });
  if (!info) {
    if (after !== null || realpathSync(dirname(absolute)) !== dirname(absolute))
      throw stale();
    return null;
  }
  if (
    !info.isFile() ||
    info.nlink !== 1 ||
    realpathSync(absolute) !== absolute ||
    (process.platform !== "win32" &&
      !!(info.mode & 0o111) !== (entry.mode === "100755"))
  )
    throw stale();
  const file = readProjectFile(store.context, path);
  if (file.revision !== after || secret.test(file.content)) throw stale();
  return file.content;
}

async function eligible(
  store: ProjectStore,
  git: ProjectGit,
  head: string,
  change: Change,
): Promise<Entry | undefined> {
  const { path, before, after } = change;
  if (unsafePath(path) || before === after) return;
  try {
    const raw = await git.run(["ls-tree", "-z", "-l", head, "--", path]);
    let mode = "100644";
    if (raw) {
      // The first bytes seen by this agent must have exactly matched HEAD.
      // Otherwise pre-existing local edits would be attributed to this chat.
      const tab = raw.indexOf("\t");
      if (before === null || raw.slice(tab + 1) !== path + "\0") return;
      const [permissions, type, id, size] = raw.slice(0, tab).split(/\s+/);
      if (
        !["100644", "100755"].includes(permissions) ||
        type !== "blob" ||
        !oid.test(id) ||
        Number(size) > MAX_PROJECT_FILE_BYTES
      )
        return;
      const original = await git.run(["cat-file", "blob", id]);
      if (
        original.includes("\0") ||
        original.includes("\uFFFD") ||
        secret.test(original) ||
        createHash("sha256").update(original).digest("hex") !== before
      )
        return;
      mode = permissions;
    } else if (before !== null) return;
    const entry = { path, before, after, mode };
    currentFile(store, entry);
    return entry;
  } catch {
    // Fail closed on missing ancestors, unreadable content or stale ownership.
    return;
  }
}

async function plan(store: ProjectStore, requested?: string) {
  const git = new ProjectGit(store.context, { agentPr: true });
  const root = store.context.projectRoot;
  await checkConfig(git, root);
  const status = await git.status();
  const { head, branch: base } = status;
  if (
    !status.canMutate ||
    !head ||
    !base ||
    !oid.test(head) ||
    status.counts.conflicted
  )
    throw problem(
      409,
      "Откройте корень репозитория с начальным коммитом и разрешите конфликты Git.",
    );
  const byPath = new Map(status.files.map((f) => [f.path, f]));
  const changes = store.work.fileChanges().filter((c) => byPath.has(c.path));
  const agents = [
    ...new Map(
      changes.map(({ chatId, title }) => [chatId, { chatId, title }]),
    ).values(),
  ];
  const chatId = requested ?? agents[0]?.chatId;
  const own = changes.filter((c) => c.chatId === chatId);
  const reserved = new Set(
    store.work
      .snapshot()
      .locks.flatMap(({ target, chatId: owner }) =>
        owner !== chatId && target.kind === "file"
          ? [target.id.normalize().toLowerCase()]
          : [],
      ),
  );
  let locked = 0;
  const unique = new Set<string>();
  const ambiguous = new Set<string>();
  for (const { path } of changes) {
    if (unique.has(path)) ambiguous.add(path);
    unique.add(path);
  }
  const entries: Entry[] = [];
  if (own.length > 1000)
    throw problem(413, "Для PR доступно до 1000 файлов одного чата.");
  for (const change of own) {
    const file = byPath.get(change.path)!;
    if (reserved.has(file.path.normalize().toLowerCase())) {
      locked++;
      continue;
    }
    if (
      ambiguous.has(file.path) ||
      file.originalPath ||
      file.conflicted ||
      ![" ", "?"].includes(file.indexStatus) ||
      !["M", "D", "?"].includes(file.worktreeStatus)
    )
      continue;
    const entry = await eligible(store, git, head, change);
    if (entry) entries.push(entry);
  }
  entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const targets = await destinations(git);
  const remotes = targets.map(({ id, name, label }) => ({ id, name, label }));
  const revision = hash([head, base, chatId, entries, remotes]);
  const branch = "agent/" + revision.slice(0, 20);
  const preview: AgentPrPreview = {
    agents,
    chatId,
    base,
    head,
    branch,
    revision,
    remotes,
    busy: !!chatId && !!store.activeTurn(chatId),
    files: entries.map((e) => e.path),
    locked,
    excluded: own.length - entries.length - locked,
  };
  return { git, preview, entries, targets };
}

export async function reviewAgentPullRequest(
  store: ProjectStore,
  chatId?: string,
) {
  return (await plan(store, chatId)).preview;
}

/** Read-only MCP entry. Its chat is bound by the authenticated server turn.
 * Never expose another chat's ID, files, remote information or titles here. */
export async function prepareAgentPullRequest(
  store: ProjectStore,
  chatId: string,
) {
  if (!chatId) throw problem(403, "Для подготовки PR нужен чат агента.");
  const { files, base, locked } = await reviewAgentPullRequest(store, chatId);
  return {
    files,
    base,
    message: locked
      ? "Файлы, занятые другим агентом, исключены. Для их добавления дождитесь завершения работы. Подтвердите выбранные файлы в Git проекта → PR агента."
      : files.length
        ? "После завершения хода откройте Git проекта → PR агента и выберите этот чат. Для создания ветки и отправки нужно подтверждение."
        : "Нет доступных изменений этого чата. Проверьте владельца файлов, индекс Git и исходное содержимое.",
  };
}

type Plan = Awaited<ReturnType<typeof plan>>;

// Feed only verified bytes to Git and address the base by its object ID.
// No checkout, no staging from disk, no reliance on the user's index.
async function treeFor(store: ProjectStore, { git, preview, entries }: Plan) {
  const folder = await mkdtemp(join(tmpdir(), "miracle-agent-index-"));
  const env = { GIT_INDEX_FILE: join(folder, "index") };
  const run = (args: string[], input?: string) =>
    git.run(args, undefined, { env, input });
  try {
    await run(["read-tree", preview.head]);
    let info = "";
    for (const entry of entries) {
      const content = currentFile(store, entry);
      const blob =
        content === null
          ? "0".repeat(preview.head.length)
          : (
              await run(
                ["hash-object", "-w", "--stdin", "--no-filters"],
                content,
              )
            ).trim();
      if (!oid.test(blob)) throw stale();
      info +=
        (content === null ? "0" : entry.mode) +
        " " +
        blob +
        "\t" +
        entry.path +
        "\0";
    }
    await run(["update-index", "-z", "--index-info"], info);
    const tree = (await run(["write-tree"])).trim();
    if (!oid.test(tree)) throw stale();
    const changed = split(
      await run([
        "diff-tree",
        "--no-renames",
        "--no-commit-id",
        "-r",
        "--name-only",
        "-z",
        preview.head,
        tree,
        "--",
      ]),
    );
    if (hash(changed.sort()) !== hash(preview.files)) throw stale();
    return tree;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

function ensureIdle(store: ProjectStore, preview: AgentPrPreview) {
  if (!preview.chatId || !preview.files.length) throw stale();
  if (store.activeTurn(preview.chatId))
    throw problem(
      409,
      "Дождитесь завершения хода выбранного агента.",
      "GIT_AGENT_ACTIVE",
    );
  store.work.check(preview.files.map((id) => ({ kind: "file", id })));
}

function assertStillOwned(store: ProjectStore, { preview, entries }: Plan) {
  ensureIdle(store, preview);
  const saved = new Map(store.work.fileChanges().map((c) => [c.path, c]));
  for (const entry of entries) {
    const owner = saved.get(entry.path);
    if (
      !owner ||
      owner.chatId !== preview.chatId ||
      owner.before !== entry.before ||
      owner.after !== entry.after
    )
      throw stale();
    currentFile(store, entry);
  }
}

async function createBranch(
  store: ProjectStore,
  current: Plan,
  message: string,
) {
  const { git, preview } = current;
  const ref = "refs/heads/" + preview.branch;
  const tree = await treeFor(store, current);
  const existing = (
    await git.run(["rev-parse", "--verify", "--quiet", ref], undefined, {
      allowExit: [1],
    })
  ).trim();
  let sha = existing;
  if (existing) {
    // Reuse a previous local delivery only with the very same tree, parent
    // and message. Never advance or replace an existing branch.
    if (!oid.test(existing)) throw stale();
    const actual = (
      await git.run(["log", "-1", "--format=%T%x00%P%x00%B", existing, "--"])
    ).trimEnd();
    if (actual !== tree + "\0" + preview.head + "\0" + message)
      throw problem(
        409,
        "Ветка уже существует с другим коммитом. Проверьте её в Git.",
      );
  } else {
    sha = (
      await git.run(
        ["commit-tree", tree, "-p", preview.head, "-F", "-"],
        undefined,
        { input: message + "\n" },
      )
    ).trim();
    if (!oid.test(sha)) throw stale();
  }
  // Keep the expensive per-file Git checks outside the shared mutation guard.
  // Under the guard recheck authorship and bytes synchronously, then have Git
  // verify the base and publish the new ref in one local transaction.
  const checked = await reviewAgentPullRequest(store, preview.chatId);
  if (checked.revision !== preview.revision) throw stale();
  return withProjectGitLock(store.context, async () => {
    assertStillOwned(store, current);
    await git.run(["update-ref", "--no-deref", "--stdin"], undefined, {
      input:
        "verify refs/heads/" +
        preview.base +
        " " +
        preview.head +
        "\n" +
        (existing ? "verify " : "create ") +
        ref +
        " " +
        sha +
        "\n",
    });
    return sha;
  });
}

export async function deliverAgentPullRequest(
  store: ProjectStore,
  input: {
    chatId: string;
    revision: string;
    message: string;
    remoteId?: string;
  },
): Promise<AgentPrResult> {
  const message = input.message.trim();
  if (!message || message.includes("\0") || secret.test(message))
    throw problem(
      400,
      "Проверьте текст коммита и исключите возможные секреты.",
    );
  const current = await plan(store, input.chatId);
  const { git, preview, targets } = current;
  if (input.revision !== preview.revision) {
    if (preview.locked)
      throw problem(
        423,
        "Часть файлов занята другим агентом. Обновите список.",
        "ENTITY_AGENT_LOCKED",
      );
    throw stale();
  }
  ensureIdle(store, preview);
  const dest = targets.find((t) => t.id === input.remoteId);
  if (input.remoteId !== undefined && !dest) throw stale();
  if (dest) {
    // A branch based on a local HEAD ahead of the target would publish other
    // people's commits too. Never fetch, rebase or change the shared checkout.
    const remote = await remoteRefs(git, dest, preview);
    if (remote.base !== preview.head)
      throw problem(
        409,
        "Удалённая основа отличается от HEAD. Синхронизируйте базовую ветку перед отправкой.",
      );
    if (
      remote.branch &&
      !(await git
        .run(
          ["rev-parse", "--verify", "--quiet", "refs/heads/" + preview.branch],
          undefined,
          { allowExit: [1] },
        )
        .then((v) => v.trim() === remote.branch))
    )
      throw stale();
  }
  const sha = await createBranch(store, current, message);
  const result = { sha, branch: preview.branch, pushed: false };
  if (!dest) return result;
  try {
    const remote = await remoteRefs(git, dest, preview);
    if (
      remote.base !== preview.head ||
      (remote.branch && remote.branch !== sha)
    )
      throw stale();
    if (!remote.branch) {
      // The remote check can take seconds. Never hold the editor lock over
      // the network, and refuse a new push if the files have changed hands.
      assertStillOwned(store, current);
      await remoteCommand(
        git,
        dest,
        ["push", "--porcelain", "--no-follow-tags", "--recurse-submodules=no"],
        [sha + ":refs/heads/" + preview.branch],
      );
    }
    if ((await remoteRefs(git, dest, preview)).branch !== sha)
      throw unavailable();
    return pushResult(preview, dest, sha);
  } catch {
    return {
      ...result,
      warning:
        "Локальная ветка создана. Не удалось подтвердить отправку. Проверьте удалённую ветку перед повтором.",
    };
  }
}
