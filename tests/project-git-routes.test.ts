import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import Fastify from "fastify";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Database, migrate } from "../src/server/db";
import { SecretBox } from "../src/server/secrets";
import { ProjectStore, problem } from "../src/server/project-store";
import { registerProjectGitRoutes } from "../src/server/project-git-routes";
import { assertProjectGitIdle, ProjectGit } from "../src/server/project-git";
import {
  prepareAgentPullRequest,
  reviewAgentPullRequest,
} from "../src/server/agent-pr";
import { fixtureGit } from "./helpers/fixture-git";

let binary: string;
let root: string,
  repo: string,
  store: ProjectStore,
  db: Database,
  app: ReturnType<typeof Fastify>;
const git = (...args: string[]) =>
  execFileSync(binary, args, {
    cwd: repo,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
const request = (method: "GET" | "POST", url: string, payload?: unknown) =>
  app.inject({
    method,
    url,
    payload: payload as object,
    headers: { "x-test-auth": "yes" },
  });
beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "miracle-git-routes-")));
  binary = fixtureGit(root);
  repo = join(root, "project");
  mkdirSync(repo);
  const dataDir = join(root, "state");
  mkdirSync(dataDir);
  git("init", "-b", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.test");
  git("config", "core.hooksPath", ".git/hooks");
  git("config", "commit.gpgSign", "false");
  writeFileSync(join(repo, "file.sql"), "select 1\n");
  git("add", ".");
  git("commit", "-m", "initial");
  vi.stubEnv("MIRACLE_GIT_BINARY", binary);
  db = new Database(dataDir);
  migrate(db, () => {});
  store = new ProjectStore(db, new SecretBox(Buffer.alloc(32, 1)), {
    projectRoot: repo,
    dataDir,
    workspaceId: randomUUID(),
    instanceId: randomUUID(),
  });
  app = Fastify();
  registerProjectGitRoutes(app, store, (req) => {
    if (req.headers["x-test-auth"] !== "yes")
      throw problem(401, "Unauthorized");
  });
  await app.ready();
});
afterEach(async () => {
  await app.close();
  store.close();
  db.close();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

it("authenticates all Git endpoints and leaves the repository unchanged", async () => {
  for (const [method, url] of [
    ["GET", "/api/project/git"],
    ["GET", "/api/project/git/summary"],
    ["GET", "/api/project/git/diff?path=file.sql"],
    ["POST", "/api/project/git/branches"],
    ["POST", "/api/project/git/switch"],
    ["POST", "/api/project/git/commit"],
    ["GET", "/api/project/git/agent-pr"],
    ["POST", "/api/project/git/agent-pr"],
  ] as const) {
    expect(
      (
        await app.inject({
          method,
          url,
          payload: method === "POST" ? {} : undefined,
        })
      ).statusCode,
    ).toBe(401);
  }
  expect(git("branch", "--show-current").trim()).toBe("main");
});

it("keeps markup in Git filenames as data in the status response", async () => {
  const path = "<report>.sql";
  writeFileSync(join(repo, path), "select 2");
  const response = await request("GET", "/api/project/git");
  expect(response.headers["content-type"]).toMatch(/^application\/json/);
  expect(response.body).not.toContain("<");
  expect(response.json().files[0].path).toBe(path);
});

it("returns fresh Git state and emits an action event after each successful mutation", async () => {
  const initial = (await request("GET", "/api/project/git")).json();
  const created = await request("POST", "/api/project/git/branches", {
    name: "feature",
    revision: initial.revision,
  });
  expect(created.statusCode).toBe(200);
  expect(created.json().branch).toBe("feature");
  const switched = await request("POST", "/api/project/git/switch", {
    branch: "main",
    revision: created.json().revision,
  });
  expect(switched.statusCode).toBe(200);
  writeFileSync(join(repo, "file.sql"), "select 2\n");
  const status = (await request("GET", "/api/project/git")).json();
  expect(
    (await request("GET", "/api/project/git/diff?path=file.sql")).json().patch,
  ).toContain("+select 2");
  const committed = await request("POST", "/api/project/git/commit", {
    paths: ["file.sql"],
    message: "SQL",
    revision: status.revision,
  });
  expect(committed.statusCode).toBe(200);
  expect(committed.json().files).toEqual([]);
  expect(
    store.since(0).map((e) => (e.data as { action: string }).action),
  ).toEqual(["create_branch", "switch", "commit"]);
  expect(store.since(0).every((e) => e.type === "git.changed")).toBe(true);
});

it("keeps Git writes blocked until the last running or waiting chat finishes", async () => {
  const id = randomUUID(),
    other = randomUUID(),
    time = new Date().toISOString();
  db.query("INSERT INTO agent_profiles VALUES(?1,'test','codex','unused',?2)", [
    id,
    time,
  ]);
  db.query(
    "INSERT INTO agent_chats(id,title,profile_id,provider,created_at,updated_at) VALUES(?1,'test',?1,'codex',?2,?2),(?3,'other',?1,'codex',?2,?2)",
    [id, time, other],
  );
  db.query(
    "INSERT INTO agent_turns(id,chat_id,request_id,status,context_json,created_at) VALUES(?1,?1,?1,'running','{}',?2),(?3,?3,?3,'waiting','{}',?2)",
    [id, time, other],
  );
  expect((await request("GET", "/api/project/git")).json().canMutate).toBe(
    false,
  );
  db.query("UPDATE agent_turns SET status='completed' WHERE id=?1", [id]);
  const status = (await request("GET", "/api/project/git")).json();
  expect(status.canMutate).toBe(false);
  expect(status.mutationBlockedReason).toContain("агент");
  for (const [url, body] of [
    ["branches", { name: "new" }],
    ["switch", { branch: "main" }],
    ["commit", { paths: ["file.sql"], message: "bad" }],
  ] as const) {
    const response = await request("POST", `/api/project/git/${url}`, {
      ...body,
      revision: status.revision,
    });
    expect(response.statusCode).toBe(409);
    expect(response.json().code).toBe("GIT_AGENT_ACTIVE");
  }
  db.query("UPDATE agent_turns SET status='cancelled' WHERE id=?1", [other]);
  expect((await request("GET", "/api/project/git")).json().canMutate).toBe(
    true,
  );
  expect(store.since(0)).toEqual([]);
});

it("reserves a project synchronously while Git mutations are pending and releases on failure", async () => {
  const service = new ProjectGit(store.context);
  const operation = service.createBranch({ name: "no", revision: "stale" });
  expect(() => assertProjectGitIdle(store.context)).toThrow(
    expect.objectContaining({ code: "GIT_BUSY" }),
  );
  await expect(operation).rejects.toMatchObject({ code: "GIT_STALE" });
  expect(() => assertProjectGitIdle(store.context)).not.toThrow();
});

function newAgent(title: string) {
  const chatId = randomUUID(),
    time = new Date().toISOString();
  db.query("INSERT INTO agent_profiles VALUES(?1,'test','codex','unused',?2)", [
    chatId,
    time,
  ]);
  db.query(
    "INSERT INTO agent_chats(id,title,profile_id,provider,created_at,updated_at) VALUES(?1,?2,?1,'codex',?3,?3)",
    [chatId, title, time],
  );
  return chatId;
}
function edit(chatId: string, path: string, content: string | null) {
  const turnId = randomUUID();
  store.work.runAs({ chatId, turnId, isActive: () => true }, () => {
    store.work.begin([{ kind: "file", id: path }]);
    if (content === null) unlinkSync(join(repo, path));
    else writeFileSync(join(repo, path), content);
    store.work.written(path);
  });
  store.work.releaseTurn(turnId);
}
const prPath = "/api/project/git/agent-pr";

it("prepares a PR from a single agent on a shared checkout, preserving other files, HEAD and the real index", async () => {
  const a = newAgent("Районы"),
    b = newAgent("Сезонность");
  writeFileSync(join(repo, "user.txt"), "staged");
  git("add", "user.txt");
  writeFileSync(join(repo, "user.txt"), "unstaged");
  edit(a, "file.sql", "select 2\n");
  edit(a, "file.sql", "select 3\n");
  edit(a, "new.sql", "select 4\n");
  edit(b, "other.sql", "select 5\n");
  db.query(
    "INSERT INTO agent_turns(id,chat_id,request_id,status,context_json,created_at) VALUES(?1,?1,?1,'running','{}',?2)",
    [b, new Date().toISOString()],
  );
  const before = git("rev-parse", "HEAD").trim();
  const index = readFileSync(join(repo, ".git", "index"));
  const preview = await prepareAgentPullRequest(store, a);
  expect(preview.files).toEqual(["file.sql", "new.sql"]);
  expect(JSON.stringify(preview)).not.toContain("other.sql");
  expect(git("branch", "--list", "agent/*")).toBe("");
  const endpoint = await request("GET", prPath + "?chatId=" + a);
  expect(endpoint.statusCode, endpoint.body).toBe(200);
  const review = endpoint.json();
  expect(review.files).toEqual(preview.files);
  const input = {
    chatId: a,
    revision: review.revision,
    message: "Review districts",
  };
  expect(
    (await request("POST", prPath, { ...input, chatId: b })).statusCode,
  ).toBe(409);
  expect(
    (await request("POST", prPath, { ...input, paths: ["other.sql"] }))
      .statusCode,
  ).not.toBe(200);
  const result = await request("POST", prPath, input);
  expect(result.statusCode, result.body).toBe(200);
  const { branch, sha } = result.json();
  expect(branch).toBe(review.branch);
  expect(git("diff", "--name-only", before, branch)).toBe(
    "file.sql\nnew.sql\n",
  );
  expect(git("show", branch + ":file.sql")).toBe("select 3\n");
  expect(git("rev-parse", sha + "^").trim()).toBe(before);
  expect(git("rev-parse", "HEAD").trim()).toBe(before);
  expect(git("branch", "--show-current").trim()).toBe("main");
  expect(readFileSync(join(repo, ".git", "index"))).toEqual(index);
  expect(readFileSync(join(repo, "user.txt"), "utf8")).toBe("unstaged");
  expect((await request("POST", prPath, input)).json().sha).toBe(sha);
});

it("excludes mixed ownership, pre-existing files, staged content and sensitive paths, and rejects late edits", async () => {
  const a = newAgent("A"),
    b = newAgent("B");
  writeFileSync(join(repo, "file.sql"), "user");
  edit(a, "file.sql", "user and agent");
  edit(a, "staged.sql", "staged");
  git("add", "staged.sql");
  edit(b, "shared.sql", "one");
  edit(a, "shared.sql", "two");
  edit(a, ".env", "not for git");
  edit(a, "notes.md", "password=fictional");
  edit(a, "source.md", "postgresql://fixture:example:only@localhost/db");
  edit(a, "own.sql", "good");
  const review = await reviewAgentPullRequest(store, a);
  expect(review.files).toEqual(["own.sql"]);
  expect(review.excluded).toBe(6);
  const input = { chatId: a, revision: review.revision, message: "changes" };
  const turnId = randomUUID();
  store.work.runAs({ chatId: b, turnId, isActive: () => true }, () =>
    store.work.begin([{ kind: "file", id: "own.sql" }]),
  );
  expect((await prepareAgentPullRequest(store, a)).files).toEqual([]);
  expect((await reviewAgentPullRequest(store, a)).locked).toBe(1);
  expect((await request("POST", prPath, input)).statusCode).toBe(423);
  store.work.releaseTurn(turnId);
  writeFileSync(join(repo, "own.sql"), "late");
  expect((await request("POST", prPath, input)).statusCode).toBe(409);
  expect(git("branch", "--list", "agent/*")).toBe("");
});

it("pushes a deletion to one chosen bare remote only and rejects unrelated local commits", async () => {
  const remote = join(root, "remote.git");
  const backup = join(root, "backup.git");
  git("clone", "-q", "--bare", "--no-hardlinks", repo, remote);
  git("clone", "-q", "--bare", "--no-hardlinks", repo, backup);
  git("remote", "add", "origin", remote);
  git("remote", "add", "backup", backup);
  const a = newAgent("A");
  edit(a, "file.sql", null);
  const review = await reviewAgentPullRequest(store, a);
  expect(review.files).toEqual(["file.sql"]);
  const input = {
    chatId: a,
    revision: review.revision,
    message: "remove",
    remoteId: review.remotes.find((item) => item.name === "origin")!.id,
  };
  const response = await request("POST", prPath, input);
  expect(response.statusCode, response.body).toBe(200);
  expect(response.json().pushed).toBe(true);
  expect(git("--git-dir=" + remote, "rev-parse", review.branch).trim()).toBe(
    response.json().sha,
  );
  expect(git("--git-dir=" + remote, "rev-parse", "main").trim()).toBe(
    review.head,
  );
  expect(git("--git-dir=" + backup, "branch", "--list", review.branch)).toBe(
    "",
  );
  git("commit", "--allow-empty", "-qm", "unrelated");
  const refreshed = await reviewAgentPullRequest(store, a);
  const failed = await request("POST", prPath, {
    ...input,
    revision: refreshed.revision,
  });
  expect(failed.statusCode).toBe(409);
  expect(git("branch", "--list", refreshed.branch)).toBe("");
});

it("requires manual completion when a Git process filter is configured", async () => {
  const a = newAgent("Рабочий чат");
  edit(a, "file.sql", "select 3\n");
  git("config", "filter.lfs.process", "git-lfs filter-process");
  await expect(prepareAgentPullRequest(store, a)).rejects.toMatchObject({
    code: "GIT_TERMINAL_REQUIRED",
  });
  expect(git("branch", "--list", "agent/*")).toBe("");
});

it("keeps preparation read-only during a turn and refuses sensitive commit messages", async () => {
  const a = newAgent("Рабочий чат");
  edit(a, "file.sql", "select 3\n");
  db.query(
    "INSERT INTO agent_turns(id,chat_id,request_id,status,context_json,created_at) VALUES(?1,?1,?1,'running','{}',?2)",
    [a, new Date().toISOString()],
  );
  expect((await prepareAgentPullRequest(store, a)).files).toEqual(["file.sql"]);
  const review = await reviewAgentPullRequest(store, a);
  expect(review.busy).toBe(true);
  const input = { chatId: a, revision: review.revision, message: "update" };
  expect((await request("POST", prPath, input)).statusCode).toBe(409);
  expect(
    (
      await request("POST", prPath, {
        ...input,
        message: "password=fictional",
      })
    ).statusCode,
  ).toBe(400);
  expect(git("branch", "--list", "agent/*")).toBe("");
});

it("does not push if another chat claims the file during the final remote check", async () => {
  const remote = join(root, "origin.git");
  git("clone", "-q", "--bare", "--no-hardlinks", repo, remote);
  git("remote", "add", "origin", remote);
  const a = newAgent("А"),
    b = newAgent("Б");
  edit(a, "file.sql", "select 3\n");
  const review = await reviewAgentPullRequest(store, a);
  const original = ProjectGit.prototype.run;
  const turnId = randomUUID();
  let checks = 0;
  const spy = vi
    .spyOn(ProjectGit.prototype, "run")
    .mockImplementation(async function (this: ProjectGit, ...args) {
      const output = await original.apply(this, args);
      if (args[0][0] === "ls-remote" && ++checks === 2) {
        store.work.runAs({ chatId: b, turnId, isActive: () => true }, () =>
          store.work.begin([{ kind: "file", id: "file.sql" }]),
        );
      }
      return output;
    });
  try {
    const result = await request("POST", prPath, {
      chatId: a,
      revision: review.revision,
      message: "Only A",
      remoteId: review.remotes[0].id,
    });
    expect(result.json()).toMatchObject({
      branch: review.branch,
      pushed: false,
      warning: expect.any(String),
    });
    expect(git("--git-dir=" + remote, "branch", "--list", review.branch)).toBe(
      "",
    );
  } finally {
    spy.mockRestore();
    store.work.releaseTurn(turnId);
  }
});

it("resets the saved baseline after committing in the shared folder", async () => {
  const a = newAgent("A");
  edit(a, "file.sql", "first change");
  const { revision } = (await request("GET", "/api/project/git")).json();
  const commit = await request("POST", "/api/project/git/commit", {
    paths: ["file.sql"],
    message: "first",
    revision,
  });
  expect(commit.statusCode, commit.body).toBe(200);
  expect(store.work.fileChanges()).toEqual([]);
  edit(a, "file.sql", "next change");
  expect((await reviewAgentPullRequest(store, a)).files).toEqual(["file.sql"]);
});
