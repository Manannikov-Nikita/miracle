import { getDefaultPresentationGrid } from "./presentation-grid-settings.js";
import { projectMemory } from "./memory-budget.js";
import { isMarkdownFile } from "../shared/markdown-result.js";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { ProjectStore, problem } from "./project-store.js";
import {
  copyProjectFile,
  createProjectFile,
  createProjectDirectory,
  deleteProjectEntry,
  listProjectTree,
  moveProjectFile,
  readProjectFile,
  saveProjectFile,
  searchProjectFiles,
} from "./project-files.js";
import { MAX_PROJECT_FILE_BYTES } from "../shared/project-files.js";
import { MAX_SHARED_SETTINGS_BYTES, SHARED_SETTINGS_PATH } from "../shared/shared-settings.js";
import { ProjectFileEditors } from "./project-file-editors.js";
import { prepareProjectSettingsWrite, readProjectSettings } from "./shared-settings.js";
import { syncMarkdownResultRefs, moveMarkdownResultRefs } from "./markdown-result-refs.js";
import { assertProjectGitIdle } from "./project-git.js";
import {
  AgentLaunchError,
  diagnoseMissingExecutable,
} from "./agents/executable.js";
import { AgentProviderDiscovery } from "./agents/provider-discovery.js";

export function registerProjectRoutes(
  app: FastifyInstance,
  store: ProjectStore,
  need: (req: FastifyRequest) => void,
  onIdle?: () => void,
) {
  const fileEditors = new ProjectFileEditors(store.db);
  const bindFileEditor = fileEditors.open.bind(fileEditors);
  const catalogRequests = new Set<AbortController>();
  app.addHook("onClose", async () => {
    for (const controller of catalogRequests) controller.abort();
  });
  const id = (req: FastifyRequest) =>
    z.uuid().parse((req.params as { id: string }).id);
  app.get("/api/project", async (req) => {
    need(req);
    return store.context;
  });
  app.get("/api/settings/shared", async (req) => {
    need(req);
    return readProjectSettings(store.context);
  });
  app.post(
    "/api/settings/shared",
    { bodyLimit: MAX_SHARED_SETTINGS_BYTES },
    async (req) => {
      need(req);
      assertProjectGitIdle(store.context);
      const path = SHARED_SETTINGS_PATH;
      store.work.check([{ kind: "file", id: path }]);
      const { content, baseRevision, settings } = prepareProjectSettingsWrite(
        store.context,
        req.body,
      );
      const saved = baseRevision === null
        ? createProjectFile(
            store.context,
            { directory: "", name: path },
            undefined,
            bindFileEditor,
            undefined,
            content,
          )
        : saveProjectFile(store.context, path, { baseRevision, content }, bindFileEditor);
      if (saved.content !== content)
        throw problem(409, "Файл .mir изменился во время записи. Проверьте настройки проекта.");
      store.publish("project.file.changed", undefined, {
        path, revision: saved.revision, size: saved.size,
      });
      return { source: path, settings };
    },
  );
  app.get("/api/project/files", async (req) => {
    need(req);
    const { q, explorer } = z
      .object({ q: z.string().max(200).default(""), explorer: z.literal("1").optional() })
      .parse(req.query);
    const result = await searchProjectFiles(store.context, q, { explorer: !!explorer });
    const matches = store.documents?.search(result, q) ?? result;
    return result.folders ? { ...matches, folders: result.folders } : matches;
  });
  app.get("/api/project/tree", async (req) => {
    need(req);
    const { path } = z
      .object({ path: z.string().max(4096).default("") })
      .parse(req.query);
    const pinnedDirectory = store.documents?.ensureFolders();
    const tree = await listProjectTree(store.context, path, { pinnedDirectory });
    if (!path && pinnedDirectory) tree.notebookFolder = pinnedDirectory;
    return store.documents?.describe(tree) ?? tree;
  });
  app.get("/api/project/document", async (req) => {
    need(req);
    const { path } = z
      .object({ path: z.string().min(1).max(4096) })
      .parse(req.query);
    return { document: store.documents?.lookup(path) ?? null };
  });
  app.get("/api/project/document-path", async (req) => {
    need(req);
    const { id } = z.object({ id: z.uuid() }).parse(req.query);
    return { path: store.documents?.documentPath(id) ?? null };
  });
  app.post("/api/project/document/open", async (req) => {
    need(req);
    const { path } = z
      .object({ path: z.string().min(1).max(4096) })
      .parse(req.body);
    return { document: store.documents?.open(path) ?? null };
  });
  app.get("/api/project/document-folders", async (req) => {
    need(req);
    return store.documents!.folders();
  });
  app.put("/api/project/document-folders", async (req) => {
    need(req);
    return store.documents!.setFolders(req.body);
  });
  app.get("/api/project/file", async (req) => {
    need(req);
    const { path } = z
      .object({ path: z.string().min(1).max(4096) })
      .parse(req.query);
    const file = readProjectFile(store.context, path, bindFileEditor);
    if (isMarkdownFile(file.path))
      store.atomic(() => syncMarkdownResultRefs(store.db, file.path, file.content));
    return file;
  });
  app.post("/api/project/file", async (req, reply) => {
    need(req);
    assertProjectGitIdle(store.context);
    const input = z
      .object({
        directory: z.string().max(4096),
        name: z.string().max(255),
        createParents: z.boolean().optional(),
      })
      .parse(req.body);
    const file = createProjectFile(
      store.context,
      input,
      (path) => store.work.check([{ kind: "file", id: path }]),
      bindFileEditor,
      () => getDefaultPresentationGrid(store.db),
    );
    reply.code(201);
    return file;
  });
  app.post("/api/project/file/copy", async (req, reply) => {
    need(req);
    assertProjectGitIdle(store.context);
    const input = z
      .object({
        path: z.string().min(1).max(4096),
        directory: z.string().max(4096),
        name: z.string().min(1).max(255),
      })
      .parse(req.body);
    const copy = store.atomic(() =>
      copyProjectFile(store.context, input, (source, path) => {
        store.work.checkProjectFileEntries([source.path, path], false);
        const document = store.documents?.lookup(source.path);
        if (document?.kind === "query")
          store.work.check([{ kind: "query", id: document.id }]);
        if (store.documents?.lookup(path))
          throw problem(409, "Имя занято документом проекта", "FILE_ALREADY_EXISTS");
        syncMarkdownResultRefs(store.db, path, source.content);
      }),
    );
    reply.code(201);
    return copy;
  });
  app.post("/api/project/directory", async (req, reply) => {
    need(req);
    assertProjectGitIdle(store.context);
    const input = z
      .object({ directory: z.string().max(4096), name: z.string().max(255) })
      .parse(req.body);
    const directory = createProjectDirectory(store.context, input, (path) =>
      store.work.check([{ kind: "file", id: path }]),
    );
    reply.code(201);
    return directory;
  });
  app.post("/api/project/file/move", async (req) => {
    need(req);
    assertProjectGitIdle(store.context);
    const input = z
      .object({
        path: z.string().min(1).max(4096),
        directory: z.string().max(4096),
        name: z.string().max(255).optional(),
      })
      .parse(req.body);
    const moved = store.atomic(() =>
      moveProjectFile(store.context, input, (from, to, descendants) => {
        store.work.checkProjectFileEntries([from, to], descendants);
        store.documents?.move(from, to);
        moveMarkdownResultRefs(store.db, from, to);
      }),
    );
    fileEditors.move(moved.from, moved.path);
    return moved;
  });
  app.delete("/api/project/entry", async (req) => {
    need(req);
    assertProjectGitIdle(store.context);
    const input = z
      .object({
        path: z.string().min(1).max(4096),
        expectedKind: z.enum(["file", "directory"]).optional(),
        expectedUpdatedAt: z.string().datetime().optional(),
      })
      .parse(req.query);
    const removed = store.atomic(() =>
      deleteProjectEntry(store.context, input, (path, descendants) => {
        store.work.checkProjectFileEntries([path], descendants);
        store.documents?.remove(path);
        moveMarkdownResultRefs(store.db, path);
      }),
    );
    fileEditors.move(removed.path);
    return removed;
  });
  app.put(
    "/api/project/file",
    { bodyLimit: MAX_PROJECT_FILE_BYTES * 6 + 1024 },
    async (req) => {
      need(req);
      assertProjectGitIdle(store.context);
      const { path } = z
        .object({ path: z.string().min(1).max(4096) })
        .parse(req.query);
      const input = z
        .object({
          content: z.string().max(MAX_PROJECT_FILE_BYTES),
          baseRevision: z.string().regex(/^[0-9a-f]{64}$/),
          insertedResultId: z.uuid().optional(),
        })
        .parse(req.body);
      store.work.check([{ kind: "file", id: path }]);
      if (store.documents?.edit(path, input.baseRevision, input.content))
        return readProjectFile(store.context, path, bindFileEditor);
      if (!isMarkdownFile(path))
        return saveProjectFile(store.context, path, input, bindFileEditor);
      return store.atomic(() => {
        syncMarkdownResultRefs(store.db, path, input.content);
        if (input.insertedResultId && !store.db.query(
          "SELECT 1 FROM markdown_result_refs WHERE path=?1 AND result_set_id=?2", [path,input.insertedResultId]
        ).rowCount)
          throw problem(409, "Не удалось закрепить снимок. Проверьте доступность результата и незакрытые блоки Markdown.", "RESULT_NOT_EMBEDDED");
        return saveProjectFile(store.context, path, input, bindFileEditor);
      });
    },
  );
  app.get("/api/editor-documents", async (req) => {
    need(req);
    return store.editors();
  });
  app.post("/api/editor-documents", async (req, reply) => {
    need(req);
    const value = store.createEditor(req.body);
    reply.code(201);
    return value;
  });
  // One valid legacy SQL draft can contain 1M characters, or up to 6M bytes
  // after JSON escaping. Keep this exception confined to the migration route.
  app.post(
    "/api/editor-documents/import",
    { bodyLimit: 8 * 1024 * 1024 },
    async (req) => {
      need(req);
      return store.importEditors(req.body);
    },
  );
  app.get("/api/editor-documents/:id", async (req) => {
    need(req);
    return store.readEditor(id(req));
  });
  app.patch("/api/editor-documents/:id", async (req) => {
    need(req);
    return store.updateEditor(id(req), req.body);
  });
  app.delete("/api/editor-documents/:id", async (req) => {
    need(req);
    return store.deleteEditor(id(req), req.body);
  });
  let discovery: AgentProviderDiscovery | undefined;
  const providers = () => discovery ??= new AgentProviderDiscovery(store.context.projectRoot);
  app.get("/api/agent-providers", async (req, reply) => {
    need(req);
    reply.header("Cache-Control", "no-store");
    const { refresh } = z.object({ refresh: z.literal("1").optional() }).parse(req.query);
    return providers().list(refresh === "1");
  });
  app.get("/api/agent-launchers", async (req, reply) => {
    need(req);
    reply.header("Cache-Control", "no-store");
    return providers().launchers();
  });
  app.post("/api/agent-launchers/history", async (req, reply) => {
    need(req);
    reply.header("Cache-Control", "no-store");
    if (!z.strictObject({ readHistory: z.literal(true) }).safeParse(req.body).success)
      throw problem(400, "Подтвердите поиск команд в истории терминала.");
    return providers().history();
  });
  app.get("/api/agent-profiles", async (req) => {
    need(req);
    return store.profiles();
  });
  app.get("/api/agent-profiles/claude-project", async (req, reply) => {
    need(req);
    reply.header("Cache-Control", "no-store");
    return store.claudeProjectTrust();
  });
  app.post("/api/agent-profiles", async (req, reply) => {
    need(req);
    const value = store.saveProfile(req.body);
    reply.code(201);
    return value;
  });
  app.patch("/api/agent-profiles/:id", async (req) => {
    need(req);
    return store.saveProfile(req.body, id(req));
  });
  app.delete("/api/agent-profiles/:id", async (req) => {
    need(req);
    return store.deleteProfile(id(req));
  });
  app.post("/api/agent-profiles/:id/trust", async (req) => {
    need(req);
    const { claudeProjectRevision } = z.object({
      claudeProjectRevision: z.string().min(1).max(128).optional(),
    }).parse(req.body ?? {});
    return store.trustProfile(id(req), claudeProjectRevision);
  });
  app.post("/api/agent-profiles/:id/validate", async (req, reply) => {
    need(req);
    const profile = store.profile(id(req));
    const verifyProject = profile.provider === "claude"
      ? () => store.assertClaudeProjectTrusted(profile)
      : undefined;
    verifyProject?.();
    if (!profile.trusted)
      throw problem(
        403,
        "Сначала подтвердите локальную настройку команды",
        "AGENT_PROFILE_UNTRUSTED",
      );
    const { validateAgentCommand } = await import("./agents/adapter.js");
    try {
      const result = await validateAgentCommand(
        profile.provider,
        profile.command,
        store.context.projectRoot,
        profile.mcpSettings,
        verifyProject,
      );
      const authStatus = await providers().profileAuth(profile.provider, profile.command, result.version);
      verifyProject?.();
      reply.header("Cache-Control", "no-store");
      return { ...result, authStatus };
    } catch (error) {
      // Wrapper diagnostics can contain arbitrary stdout/stderr, including credentials.
      if (error instanceof Error && "code" in error && error.code === "AGENT_CLI_INCOMPATIBLE") {
        const protocol = profile.provider === "codex" ? "Codex app-server" : "Claude stream-json";
        throw problem(400, `Не удалось подтвердить поддержку ${protocol}. Проверьте выбранный CLI и убедитесь, что команда передаёт аргументы --version и --help.`, error.code);
      }
      if (
        !(error instanceof AgentLaunchError) ||
        error.reason !== "ENOENT" ||
        process.platform === "win32"
      )
        throw error;
      const diagnosis = await diagnoseMissingExecutable(
        profile.command,
        store.context.projectRoot,
      );
      verifyProject?.();
      const current = store.profile(profile.id);
      if (
        !current.trusted ||
        current.command !== profile.command ||
        current.provider !== profile.provider
      )
        throw problem(
          409,
          "Профиль изменился. Откройте его заново.",
          "AGENT_PROFILE_CHANGED",
        );
      return reply.header("Cache-Control", "no-store").code(400).send(diagnosis);
    }
  });
  const catalog = async (
    req: FastifyRequest,
    reply: FastifyReply,
    kind: "models" | "mcp",
  ) => {
    const profile = store.profile(id(req));
    const verifyProject = profile.provider === "claude"
      ? () => store.assertClaudeProjectTrusted(profile)
      : undefined;
    const review = verifyProject?.();
    if (!profile.trusted)
      throw problem(
        403,
        "Сначала подтвердите локальную настройку команды",
        "AGENT_PROFILE_UNTRUSTED",
      );
    if (catalogRequests.size >= 4)
      throw problem(
        429,
        "Уже загружается несколько списков CLI. Повторите через несколько секунд",
        "AGENT_MODELS_BUSY",
      );
    const controller = new AbortController();
    catalogRequests.add(controller);
    const abort = () => controller.abort();
    req.raw.on("aborted", abort);
    reply.raw.on("close", abort);
    reply.header("Cache-Control", "no-store");
    try {
      const args = [
        profile.command,
        store.context.projectRoot,
        controller.signal,
      ] as const;
      let result;
      if (kind === "mcp") {
        const { discoverMcpSources } = await import("./agents/mcp-sources.js");
        const servers = review?.trusted && review.links?.length
          ? await discoverMcpSources("claude", ...args, review.links)
          : await discoverMcpSources(profile.provider, ...args);
        result = { servers };
      } else if (profile.provider === "codex") {
        const { discoverCodexModels } = await import("./agents/codex-models.js");
        result = await discoverCodexModels(...args);
      } else {
        const { discoverClaudeModels } = await import("./agents/claude-models.js");
        result = await discoverClaudeModels(...args, profile.allowClaudeHooks, verifyProject);
      }
      verifyProject?.();
      const current = store.profile(profile.id);
      if (
        !current.trusted ||
        current.command !== profile.command ||
        current.provider !== profile.provider ||
        current.allowClaudeHooks !== profile.allowClaudeHooks
      )
        throw problem(
          409,
          "Профиль изменился. Обновите список",
          "AGENT_PROFILE_CHANGED",
        );
      return result;
    } finally {
      req.raw.off("aborted", abort);
      reply.raw.off("close", abort);
      catalogRequests.delete(controller);
    }
  };
  app.get("/api/agent-profiles/:id/models", (req, reply) => {
    need(req);
    return catalog(req, reply, "models");
  });
  app.get("/api/agent-profiles/:id/mcp-sources", (req, reply) => {
    need(req);
    return catalog(req, reply, "mcp");
  });
  app.get("/api/chats", async (req, reply) => {
    need(req);
    reply.header("X-Miracle-Event-Cursor", store.eventCursor());
    return store.chats();
  });
  app.post("/api/chats", async (req, reply) => {
    need(req);
    const value = store.createChat(req.body);
    reply.code(201);
    return value;
  });
  app.get("/api/chats/:id", async (req, reply) => {
    need(req);
    reply.header("X-Miracle-Event-Cursor", store.eventCursor());
    const { before } = z.object({
      before: z.coerce.number().int().positive().optional(),
    }).parse(req.query);
    const paged = req.headers["x-miracle-history"] === "paged" || before !== undefined;
    return store.conversation(id(req), paged ? { before } : undefined);
  });
  app.get("/api/chats/:id/turns/:turnId/actions", async (req) => {
    need(req);
    const { turnId } = z.object({ turnId: z.uuid() }).parse(req.params);
    return store.turnActions(id(req), turnId);
  });
  app.get("/api/agent-state", async (req, reply) => {
    need(req);
    reply.header("X-Miracle-Event-Cursor", store.eventCursor());
    const activeTurns = store.activeTurns();
    return { activeTurn: activeTurns[0] ?? null, activeTurns };
  });
  app.get("/api/agent-work", async (req) => {
    need(req);
    return store.work.snapshot();
  });
  const streams = new Set<() => void>();
  let idle: ReturnType<typeof setTimeout> | undefined;
  app.get("/api/events", async (req, reply) => {
    need(req);
    let cursor = z.coerce
      .number()
      .int()
      .nonnegative()
      .default(0)
      .parse((req.query as { after?: string }).after);
    reply.hijack();
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    let closed = false,
      blocked = false,
      flushing = false;
    let drainTimeout: ReturnType<typeof setTimeout> | undefined;
    const write = (frame: string) => {
      // false means the frame was accepted, but subsequent writes must wait.
      if (!reply.raw.write(frame)) {
        blocked = true;
        drainTimeout = setTimeout(cleanup, 60000);
        drainTimeout.unref();
      }
    };
    const flush = () => {
      if (closed || blocked || flushing) return;
      flushing = true;
      try {
        while (!closed && !blocked) {
          // The durable log is the queue: retain no live payloads while blocked.
          const batch = store.since(cursor, 64, 256 * 1024);
          if (!batch.length) break;
          for (const event of batch) {
            if (closed || blocked) break;
            cursor = event.id;
            write(`id: ${event.id}\ndata: ${JSON.stringify(event)}\n\n`);
          }
        }
      } catch (error) {
        req.log.error({ err: error }, "Unable to stream project events");
        cleanup();
      } finally {
        flushing = false;
      }
    };
    const drained = () => {
      clearTimeout(drainTimeout);
      drainTimeout = undefined;
      blocked = false;
      flush();
    };
    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      clearTimeout(drainTimeout);
      store.events.off("event", flush);
      reply.raw.off("drain", drained);
      reply.raw.off("close", cleanup);
      streams.delete(cleanup);
      if (onIdle && !streams.size) {
        // A brief reconnection should not discard a large sorted table.
        idle = setTimeout(onIdle, 30_000);
        idle.unref();
      }
      // Ending a blocked response can wait forever for its non-reading peer.
      reply.raw.destroy();
    };
    // Transient hints ride on SSE comments; never advance the durable event cursor.
    const ping = (label: string) =>
      write(`: ${label}\n: memory ${projectMemory.pressure() ? "low" : "normal"}\n\n`);
    const timer = setInterval(() => {
      if (!closed && !blocked) ping("heartbeat");
    }, 15000);
    timer.unref();
    clearTimeout(idle);
    streams.add(cleanup);
    reply.raw.on("drain", drained);
    reply.raw.on("close", cleanup);
    reply.raw.once("error", cleanup);
    // Subscribe before replay; both live and historical delivery use the same cursor.
    store.events.on("event", flush);
    ping("connected");
    flush();
  });
  app.addHook("preClose", async () => {
    for (const close of [...streams]) close();
    clearTimeout(idle);
  });

}
