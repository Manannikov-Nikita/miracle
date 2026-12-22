import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { GitStatus } from "../shared/project-git.js";
import { ProjectGit } from "./project-git.js";
import { deliverAgentPullRequest, reviewAgentPullRequest } from "./agent-pr.js";
import { problem, type ProjectStore } from "./project-store.js";

export function registerProjectGitRoutes(
  app: FastifyInstance,
  store: ProjectStore,
  need: (req: FastifyRequest) => void,
) {
  const assertCanMutate = () => {
    if (store.activeTurn())
      throw problem(
        409,
        "Дождитесь завершения работы агента перед операцией Git",
        "GIT_AGENT_ACTIVE",
      );
  };
  const git = new ProjectGit(store.context, { assertCanMutate });
  // Coalesce overlapping window reads only. A mutation always takes fresh
  // snapshots internally and invalidates outstanding reads for future callers.
  let summaryRead: ReturnType<ProjectGit["summary"]> | undefined;
  let statusRead: ReturnType<ProjectGit["status"]> | undefined;
  const revision = z.string().regex(/^[0-9a-f]{64}$/);
  const publish = (
    action: "create_branch" | "switch" | "commit",
    status: GitStatus,
  ) => {
    summaryRead = statusRead = undefined;
    store.publish("git.changed", undefined, {
      action,
      head: status.head,
      branch: status.branch,
      revision: status.revision,
    });
    return status;
  };
  app.get("/api/project/git/summary", async (req) => {
    need(req);
    const read = summaryRead ??= git.summary();
    try {
      return await read;
    } finally {
      if (summaryRead === read) summaryRead = undefined;
    }
  });
  app.get("/api/project/git", async (req, reply) => {
    need(req);
    const read = statusRead ??= git.status();
    try {
      const status = await read;
      const current = status.canMutate && store.activeTurn()
        ? {
            ...status,
            canMutate: false,
            mutationBlockedReason: "Дождитесь завершения работы агента перед операцией Git",
          }
        : status;
      // Git paths can contain markup. Keep the original name after JSON decoding.
      const payload = JSON.stringify(current).replaceAll("<", "\\u003c");
      return reply.type("application/json; charset=utf-8").send(payload);
    } finally {
      if (statusRead === read) statusRead = undefined;
    }
  });
  app.get("/api/project/git/diff", async (req) => {
    need(req);
    const { path } = z
      .object({ path: z.string().min(1).max(4096) })
      .parse(req.query);
    return git.diff(path);
  });
  app.get("/api/project/git/agent-pr", async (req) => {
    need(req);
    const { chatId } = z.strictObject({ chatId: z.uuid().optional() }).parse(req.query);
    return reviewAgentPullRequest(store, chatId);
  });
  app.post("/api/project/git/agent-pr", async (req) => {
    need(req);
    // The browser may choose the agent, but never supplies a file list,
    // branch name, request URL or commit hash.
    const input = z.strictObject({
      chatId: z.uuid(),
      revision,
      message: z.string().trim().min(1).max(10_000),
      remoteId: revision.optional(),
    }).parse(req.body);
    const result = await deliverAgentPullRequest(store, input);
    summaryRead = statusRead = undefined;
    store.publish("git.changed", undefined, {
      action: "agent_pr",
      branch: result.branch,
      head: result.sha,
    });
    return result;
  });
  app.post("/api/project/git/branches", async (req) => {
    need(req);
    const input = z
      .object({ name: z.string().min(1).max(255), revision })
      .parse(req.body);
    return publish("create_branch", await git.createBranch(input));
  });
  app.post("/api/project/git/switch", async (req) => {
    need(req);
    const input = z
      .object({ branch: z.string().min(1).max(255), revision })
      .parse(req.body);
    return publish("switch", await git.switchBranch(input));
  });
  app.post("/api/project/git/commit", async (req) => {
    need(req);
    const input = z
      .object({
        paths: z.array(z.string().min(1).max(4096)).min(1).max(1000),
        message: z.string().trim().min(1).max(20_000),
        revision,
      })
      .parse(req.body);
    const status = await git.commit(input);
    const dirty = new Set(status.files.flatMap((f) =>
      f.originalPath ? [f.path, f.originalPath] : [f.path],
    ));
    store.work?.clearFileChanges(input.paths.filter((path) => !dirty.has(path)));
    return publish("commit", status);
  });
}
