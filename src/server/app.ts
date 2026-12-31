import { loopback, registerProjectTerminal } from "./project-terminal.js";
import { resultRowsResponse } from "./result-block.js";
import { sameSqlPasswordRecipient } from "../shared/sql-password.js";
import { jdbcUrlError } from "../shared/jdbc.js";
import { jdbcFiles, registerJdbcDrivers } from "./jdbc/drivers.js";
import { jdbcMetadata } from "./jdbc/bridge.js";
import { localDuckDBConnection, localTableForPath } from "./local-duckdb.js";
import { CHART_POINT_LIMIT } from "../shared/chart-appearance.js";
import { registerJupyterProfiles } from "./jupyter-profiles.js";
import { JupyterService } from "./jupyter-service.js";
import { registerJupyterRoutes } from "./jupyter-routes.js";
import { registerBoardImageRoutes } from "./board-image-routes.js";
import {
  checkCustomChartMetadata,
  customChartData,
  checkTableSourceMetadata,
  preparedCustomChartData,
} from "./custom-chart-data.js";
import { tableSpecSchema } from "../shared/table-schema.js";
import {
  visualTableErrorMessage,
  visualTableSpecSchema,
  VISUAL_TABLE_LIMITS,
} from "../shared/visual-table.js";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import cookie from "@fastify/cookie";
import rateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import { sendSettingsJson } from "./json-response.js";
import {
  randomBytes,
  randomUUID,
  createHash,
  timingSafeEqual,
} from "node:crypto";
import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { join } from "node:path";
import { z } from "zod";
import {
  ConnectionDiagnosticError,
  connectionValidationError,
  queryErrorText,
} from "./connectionErrors.js";
import {
  Database,
  migrate,
  retention,
  isSupportedWorkspaceSchema,
} from "./db.js";
import { loadKey, SecretBox, verifyEncryptionKey } from "./secrets.js";
import { resolveDataDir, resolvePort } from "./config.js";
import { readProjectSettings, watchProjectSettings } from "./shared-settings.js";
import { instanceProof } from "./runtime-instances.js";
import { ProjectStore } from "./project-store.js";
import { registerQueryExportSettings } from "./query-export-settings.js";
import { cleanStorage, getStorageUsage } from "./storage-usage.js";
import { getDefaultPresentationGrid, saveDefaultPresentationGrid } from "./presentation-grid-settings.js";
import { ProjectDocuments } from "./project-documents.js";
import { registerProjectRoutes } from "./project-routes.js";
import { registerResourceRoutes } from "./resource-routes.js";
import { createBlockReader, createResultStorage, resultPageBytes, oversizedPage } from "./result-storage.js";
import { registerChartDataRoutes } from "./chart-data-routes.js";
import { tableRequestSignal, withTableSlot } from "./table-scheduler.js";
import { createTableResponseCache } from "./table-response-cache.js";
import { registerProjectGitRoutes } from "./project-git-routes.js";
import { WorkspaceOperations } from "./workspace-operations.js";
import { registerWorkspaceSearchRoutes } from "./workspace-search.js";
import {
  mergeClickHouseOptions,
  publicClickHouseOptions,
  validateClickHouseConnection,
} from "./clickhouseOptions.js";
import {
  mergeTrinoOptions,
  publicTrinoOptions,
  validateTrinoConnection,
} from "./trinoOptions.js";
import { assertProjectGitIdle } from "./project-git.js";
import { SnapshotTables, snapshotPartial } from "./snapshot-tables.js";
import { createSortedResultPage } from "./sorted-result-page.js";
import { compactRunRow, hydrateDateRun } from "./date-batch-progress.js";
import { exportQueryFile } from "./query-export.js";
import { getQueryExportSettings } from "./query-export-settings.js";
import { validateSql } from "./sql.js";
import { TrinoAuthManager, type TrinoAuthContext } from "./trinoAuth.js";
import { registerMetadataRoutes, readPage } from "./metadata.js";
import { clickHouseSettingNameError } from "../shared/clickhouse-setting-validation.js";
import { createMetadataCache } from "./metadata-cache.js";
import { AgentManager } from "./agents/manager.js";
import { registerAgentRoutes } from "./agents/routes.js";
import {
  prepareDateBatch,
  performDateBatch,
  interruptQueryRuns,
} from "./date-batch.js";
import {
  executeEngine,
  engineMetadata,
  validateConnectionUrl,
  quoteIdentifier,
  quoteLiteral,
  type EngineConnection,
} from "./connectors.js";
import {
  sourceSchema,
  connectionSchema,
  jdbcOptionsSchema,
  boardKindSchema,
} from "./validation.js";
import type {
  QuerySource,
  QueryRun,
  ResultSet,
  SqlFunctionCatalog,
} from "../shared/types.js";
import type {
  AgentSqlActivity,
  AgentSqlRunActivity,
} from "../shared/agent-sql-activity.js";
export interface Limits {
  timeoutMs: number;
  maxRows: number;
  maxBytes: number;
  maxGlobalRuns: number;
  quotaBytes: number;
}
export interface AppOptions {
  dataDir?: string;
  projectRoot?: string;
  instanceId?: string;
  runtimeOrigin?: () => string;
  instanceProbeKey?: string;
  controlToken?: string;
  onShutdown?: () => void;
  encryptionKey?: Buffer;
  appOrigin?: string;
  cookieSecure?: boolean;
  limits?: Partial<Limits>;
  serveStatic?: boolean;
  logger?: boolean;
}
declare module "fastify" {
  interface FastifyInstance {
    miracle: {
      db: Database;
      closeRuns: () => Promise<void>;
    };
  }
  interface FastifyRequest {
    sessionId: string | null;
    csrfToken: string | null;
  }
}
const err = (status: number, message: string, code?: string) =>
  Object.assign(new Error(message), { statusCode: status, code });
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const resultDto = (r: any): ResultSet => ({
  id: r.id,
  columns: r.columns,
  rowCount: r.row_count,
  byteCount: Number(r.byte_count),
  createdAt: new Date(r.created_at).toISOString(),
  source: r.source,
});
const runDto = (r: any): QueryRun => ({
  id: r.id,
  status: r.status,
  source: r.source,
  resultSetId: r.result_set_id || undefined,
  error: r.error || undefined,
  startedAt: new Date(r.started_at).toISOString(),
  finishedAt: r.finished_at ? new Date(r.finished_at).toISOString() : undefined,
  rowCount: r.row_count ?? undefined,
  elapsedMs: r.elapsed_ms ?? undefined,
  batch: r.batch ?? undefined,
});
const agentSqlRunDto = (row: any): AgentSqlRunActivity => {
  const run = runDto(row),
    batch = run.batch;
  return {
    id: run.id,
    chatId: row.chat_id,
    turnId: row.turn_id,
    status: run.status,
    sql: run.source.sql,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    durationMs: run.elapsedMs,
    resultSetId: run.resultSetId,
    error: run.error,
    dateBatch: batch
      ? {
          total: batch.total,
          completed: batch.completed,
          succeeded: batch.succeeded,
          failed: batch.failed,
          currentDate: batch.currentDate,
          attempt: batch.attempt,
          maxAttempts: (run.source.dateRange?.retries ?? 0) + 1,
          currentStatus: batch.items.find(
            (item) => item.date === batch.currentDate,
          )?.status,
        }
      : undefined,
  };
};
const boardDto = (r: any) => ({
  id: r.id,
  name: r.name,
  revision: r.revision,
  document: r.document,
  updatedAt: new Date(r.updated_at).toISOString(),
});
const queryDto = (r: any) => ({
  id: r.id,
  name: r.name,
  revision: r.revision,
  ...r.source,
  updatedAt: new Date(r.updated_at).toISOString(),
});
const nameSchema = z.string().trim().min(1).max(200);
export async function buildApp(
  options: AppOptions = {},
): Promise<FastifyInstance> {
  // Fail configuration before constructing SQLite or generating the workspace key.
  options = z
    .object({
      dataDir: z.string().min(1).optional(),
      projectRoot: z.string().min(1).optional(),
      instanceId: z.string().min(1).optional(),
      runtimeOrigin: z
        .custom<() => string>((value) => typeof value === "function")
        .optional(),
      instanceProbeKey: z.string().min(1).optional(),
      controlToken: z
        .string()
        .min(1)
        .max(512)
        .regex(/^[\x21-\x7e]+$/)
        .optional(),
      onShutdown: z
        .custom<() => void>((value) => typeof value === "function")
        .optional(),
      encryptionKey: z
        .instanceof(Buffer)
        .refine(
          (value) => value.length === 32,
          "Workspace encryption key must contain exactly 32 bytes",
        )
        .optional(),
      appOrigin: z.string().min(1).optional(),
      cookieSecure: z.boolean().optional(),
      limits: z
        .object({
          timeoutMs: z.number().int().positive().optional(),
          maxRows: z.number().int().positive().optional(),
          maxBytes: z.number().int().positive().optional(),
          maxGlobalRuns: z.number().int().positive().optional(),
          quotaBytes: z.number().int().positive().optional(),
        })
        .optional(),
      serveStatic: z.boolean().optional(),
      logger: z.boolean().optional(),
    })
    .parse(options);
  const port = resolvePort();
  const dataDir = options.dataDir || resolveDataDir();
  const projectRoot = options.projectRoot || process.cwd();
  const instanceId = options.instanceId || randomUUID();
  const configuredOrigin =
    options.appOrigin || process.env.APP_ORIGIN || `http://127.0.0.1:${port}`;
  const originUrl = new URL(configuredOrigin);
  if (
    !["http:", "https:"].includes(originUrl.protocol) ||
    !["127.0.0.1", "localhost", "[::1]"].includes(originUrl.hostname) ||
    originUrl.username ||
    originUrl.password ||
    originUrl.pathname !== "/" ||
    originUrl.search ||
    originUrl.hash
  )
    throw new Error(
      "APP_ORIGIN must be an HTTP(S) loopback origin without credentials, path, query or fragment",
    );
  const appOrigin = originUrl.origin;
  const expectedHost = originUrl.host;
  const currentOrigin = () => options.runtimeOrigin?.() || appOrigin;
  const currentHost = () =>
    options.runtimeOrigin ? new URL(currentOrigin()).host : expectedHost;
  const sessionCookie = () =>
    `miracle_session_${new URL(currentOrigin()).port || (secure ? "443" : "80")}`;
  const secure = options.cookieSecure ?? originUrl.protocol === "https:";
  const envNum = (name: string, fallback: number) => {
    const value = Number(process.env[name] || fallback);
    if (!Number.isSafeInteger(value) || value <= 0)
      throw new Error(`Invalid ${name}`);
    return value;
  };
  const limits: Limits = {
    timeoutMs: envNum("QUERY_TIMEOUT_MS", 120000),
    maxRows: envNum("MAX_RESULT_ROWS", 50000),
    maxBytes: envNum("MAX_RESULT_BYTES", 20 * 1024 * 1024),
    maxGlobalRuns: 2,
    quotaBytes: envNum("RESULT_QUOTA_BYTES", 2 * 1024 ** 3),
    ...options.limits,
  };
  limits.maxGlobalRuns = Math.min(2, limits.maxGlobalRuns);
  const app = Fastify({
    logger: options.logger ?? false,
    bodyLimit: 2 * 1024 * 1024,
    trustProxy: false,
  });
  const initialFiles = existsSync(dataDir) ? readdirSync(dataDir) : [];
  // The exclusive connection owns even interrupted initialization recovery.
  const db = new Database(dataDir);
  const trinoAuth = new TrinoAuthManager();
  try {
    const schemaVersion = Number(
      db.sqlite.prepare("PRAGMA user_version").get()!.user_version,
    );
    const isNew =
      initialFiles.every((name) =>
        [
          "miracle.sqlite",
          "miracle.sqlite-wal",
          "miracle.sqlite-shm",
          "miracle.sqlite-journal",
          "encryption.key",
          ".encryption.key.pending",
        ].includes(name),
      ) &&
      schemaVersion === 0 &&
      db.sqlite
        .prepare(
          "SELECT name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'",
        )
        .all().length === 0;
    // Reject incomplete or unsupported schemas before accessing their settings.
    if (
      !isNew && !isSupportedWorkspaceSchema(schemaVersion)
    )
      migrate(db);
    const box = new SecretBox(loadKey(dataDir, isNew, options.encryptionKey));
    // A schema is established only together with its UUID and authenticated key.
    if (!isNew) verifyEncryptionKey(db, box);
    migrate(db, isNew ? () => verifyEncryptionKey(db, box, true) : undefined);
    verifyEncryptionKey(db, box);
    const workspaceId = db.query(
      "SELECT value FROM app_settings WHERE key='workspace_id'",
    ).rows[0].value as string;
    // Copies can share a workspace UUID. Only the same project and database
    // file may reconnect an open tab automatically after a process restart.
    const file = statSync(db.path, { bigint: true });
    const workspaceBinding = file.ino === 0n
      ? undefined
      : digest(JSON.stringify([
          realpathSync(projectRoot),
          realpathSync(db.path),
          String(file.dev),
          String(file.ino),
        ]));
    const projectStore = new ProjectStore(db, box, {
      workspaceId,
      instanceId,
      projectRoot,
      dataDir,
    });
    const snapshotTables = new SnapshotTables(db, limits.quotaBytes);
    interruptQueryRuns(db);
    retention(db);
    await app.register(cookie);
    // Files, query results and workspace polling share a loopback address.
    // Only the expensive endpoints below opt in, with independent budgets.
    await app.register(rateLimit, {
      global: false,
      timeWindow: 10_000,
      errorResponseBuilder: () =>
        err(429, "Слишком много запросов. Повторите попытку позже.", "RATE_LIMITED"),
    });
    app.decorateRequest("sessionId", null);
    app.decorateRequest("csrfToken", null);
    // Tabs share a host-only cookie. Bootstrap must return one matching pair,
    // even when several tabs reconnect before either Set-Cookie is applied.
    let browserSession:
      { token: string; id: string; csrf: string; expires: number } | undefined;
    const live = new Map<
      string,
      {
        controller: AbortController;
        cancel?: () => Promise<void>;
        promise?: Promise<void>;
      }
    >();
    app.setErrorHandler((e: any, req, reply) => {
      if (
        e instanceof z.ZodError &&
        /^\/api\/connections(?:\/|\?|$)/.test(req.url)
      )
        e = connectionValidationError(e);
      if (e instanceof ConnectionDiagnosticError)
        return reply
          .code(e.statusCode)
          .send({ error: e.message, code: e.code, details: e.details });
      if (e instanceof z.ZodError)
        return reply.code(400).send({
          error:
            req.url.split("?")[0] === "/api/visual-table/evaluate" ||
            e.issues[0]?.path.includes("visualTable")
              ? visualTableErrorMessage(e)
              : e.issues[0]?.message || "Некорректные данные",
        });
      if (e.errcode === 2067 || e.errcode === 1555)
        return reply
          .code(409)
          .send({ error: "Запись уже существует", code: "CONFLICT" });
      if (e.errcode === 787)
        return reply
          .code(409)
          .send({ error: "Ссылка на отсутствующий или используемый объект" });
      const status = e.statusCode || 500;
      if (status >= 500) app.log.error(e);
      return reply.code(status).send({
        error: status >= 500 ? "Внутренняя ошибка сервера" : e.message,
        code: typeof e.code === "string" ? e.code : undefined,
      });
    });
    app.addHook("onRequest", async (req, reply) => {
      if (req.headers.host !== currentHost())
        throw err(403, "Недопустимый Host");
      if (req.headers.origin && req.headers.origin !== currentOrigin())
        throw err(403, "Недопустимый Origin");
      if (req.headers["sec-fetch-site"] === "cross-site")
        throw err(403, "Недопустимый источник запроса");
      if (!req.url.startsWith("/api/")) return;
      reply.header("Cache-Control", "no-store");
      reply.header("X-Content-Type-Options", "nosniff");
      const path = req.url.split("?")[0];
      if (path === "/api/local/control" || path === "/api/health") return;
      // Removed account routes remain absent, including for callers without a session.
      if (/^\/api\/(auth|setup|users)(\/|$)/.test(path!))
        return reply.code(404).send({ error: "Маршрут не найден" });
      const sid = req.cookies[sessionCookie()];
      if (
        sid &&
        browserSession &&
        browserSession.expires > Date.now() &&
        digest(sid) === browserSession.id
      ) {
        req.sessionId = browserSession.id;
        req.csrfToken = browserSession.csrf;
      }
      if (path === "/api/session" && req.method === "GET") return;
      if (!req.sessionId)
        throw err(401, "Локальная сессия завершена", "LOCAL_SESSION_EXPIRED");
      const requestedWorkspace = req.headers["x-miracle-workspace"];
      const requestedBinding = req.headers["x-miracle-workspace-binding"];
      if (
        (requestedWorkspace !== undefined && requestedWorkspace !== workspaceId) ||
        (requestedBinding !== undefined && requestedBinding !== workspaceBinding)
      )
        throw err(
          409,
          "Рабочая область изменилась. Перезагрузите страницу",
          "WORKSPACE_CHANGED",
        );
      if (
        req.headers["x-miracle-instance"] !== undefined &&
        req.headers["x-miracle-instance"] !== instanceId
      )
        throw err(
          409,
          "По этому адресу работает новый экземпляр Miracle. Перезагрузите страницу",
          "INSTANCE_CHANGED",
        );
      if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
        const token = req.headers["x-csrf-token"];
        if (
          typeof token !== "string" ||
          !req.csrfToken ||
          Buffer.byteLength(token) !== Buffer.byteLength(req.csrfToken) ||
          !timingSafeEqual(Buffer.from(token), Buffer.from(req.csrfToken))
        )
          throw err(
            403,
            "Недопустимый CSRF токен",
            typeof token === "string" && /^[A-Za-z0-9_-]{43}$/.test(token)
              ? "LOCAL_SESSION_STALE"
              : undefined,
          );
      }
    });
    const need = (req: FastifyRequest) => {
      if (!req.sessionId)
        throw err(401, "Локальная сессия завершена", "LOCAL_SESSION_EXPIRED");
    };
    const uuid = (req: FastifyRequest, key = "id") =>
      z.uuid().parse((req.params as any)[key]);
    const operations = new WorkspaceOperations(projectStore, connection);
    projectStore.documents = new ProjectDocuments(projectStore, operations);
    projectStore.documents.initialize();
    registerProjectRoutes(app, projectStore, need, () => {
      // Only discard derived data. SQL, kernels and agents outlive navigation.
      tableResponses.clear();
      sortedResultPage.clear();
      try {
        db.sqlite.exec("PRAGMA shrink_memory");
      } catch (error) {
        app.log.warn(error);
      }
    });
    registerResourceRoutes(app, projectStore, need, () => live.size);
    registerProjectTerminal(app, projectRoot, currentOrigin, (cookies) => {
      const sid = app.parseCookie(cookies || "")[sessionCookie()];
      return sid && browserSession && browserSession.expires > Date.now() && digest(sid) === browserSession.id
        ? browserSession : undefined;
    });
    app.post("/api/editor-documents/query", async (req, reply) => {
      need(req);
      const editor = await operations.createQueryEditor(req.body);
      return reply.code(201).send(editor);
    });
    registerQueryExportSettings(app, projectStore);
    registerJdbcDrivers(app, need);
    const metadataCache = createMetadataCache(db);
    const storage = { store: projectStore, quotaBytes: limits.quotaBytes, tables: snapshotTables, metadata: metadataCache };
    let storageScan: ReturnType<typeof getStorageUsage> | undefined;
    app.get("/api/settings/storage", async (req) => {
      need(req);
      if (!storageScan) {
        const scan = getStorageUsage(storage).finally(() => {
          if (storageScan === scan) storageScan = undefined;
        });
        storageScan = scan;
      }
      return storageScan;
    });
    app.post("/api/settings/storage/cleanup", async (req, reply) => {
      need(req);
      storageScan = undefined;
      cleanStorage(storage, req.body, live.size > 0);
      tableResponses.clear();
      sortedResultPage.clear();
      return reply.code(204).send();
    });
    app.get("/api/settings/presentation-grid", async (req) => {
      need(req);
      return getDefaultPresentationGrid(db);
    });
    app.put("/api/settings/presentation-grid", async (req, reply) => {
      need(req);
      return sendSettingsJson(reply, saveDefaultPresentationGrid(db, req.body));
    });
    registerBoardImageRoutes(app, projectStore, need);
    const jupyterRuntime = new JupyterService(projectStore);
    const jupyter = registerJupyterRoutes(app, need, jupyterRuntime);
    registerJupyterProfiles(app, need, db, box, jupyterRuntime, (req) =>
      loopback(req.ip) && req.headers.origin === currentOrigin() &&
      req.headers["x-miracle-workspace"] === workspaceId &&
      req.headers["x-miracle-workspace-binding"] === workspaceBinding &&
      req.headers["x-miracle-instance"] === instanceId,
    );
    registerProjectGitRoutes(app, projectStore, need);
    app.get("/api/health", async (req, reply) => {
      const nonce = req.headers["x-miracle-probe"];
      if (
        options.instanceProbeKey &&
        typeof nonce === "string" &&
        /^[a-f0-9]{32}$/.test(nonce)
      ) {
        reply.header(
          "x-miracle-proof",
          instanceProof(
            options.instanceProbeKey,
            nonce,
            projectRoot,
            dataDir,
            new URL(currentOrigin()).origin,
          ),
        );
      }
      return { ok: true };
    });
    app.get("/api/session", async (_req, reply) => {
      if (!browserSession || browserSession.expires <= Date.now()) {
        const token = randomBytes(32).toString("base64url");
        browserSession = {
          token,
          id: digest(token),
          csrf: randomBytes(32).toString("base64url"),
          expires: Date.now() + 604800000,
        };
      }
      // Read the current pair here, rather than a hook's earlier TTL snapshot.
      reply.setCookie(sessionCookie(), browserSession.token, {
        httpOnly: true,
        secure,
        sameSite: "strict",
        path: "/",
        maxAge: Math.max(
          1,
          Math.ceil((browserSession.expires - Date.now()) / 1000),
        ),
      });
      return {
        workspaceId,
        workspaceBinding,
        instanceId,
        projectRoot,
        onboardingPending: db.query(
          "SELECT 1 FROM app_settings WHERE key='onboarding-pending'",
        ).rowCount > 0,
        sharedSettings: readProjectSettings(projectStore.context),
        visualTableApi: 2,
        queryRunSummary: true,
        csrfToken: browserSession.csrf,
        eventCursor: projectStore.eventCursor(),
      };
    });
    app.post("/api/onboarding/finish", async (req) => {
      need(req);
      return projectStore.atomic(() => {
        // Consume once, in the same transaction as the first board. Retries
        // can reopen a board but must never recreate a deleted one.
        const pending = db.query(
          "DELETE FROM app_settings WHERE key='onboarding-pending'",
        ).rowCount;
        const board = operations.boards("board")[0] ??
          (pending ? operations.createBoard({ name: "Новая доска" }) : null);
        return { board: board && { id: board.id, name: board.name } };
      });
    });
    app.post("/api/local/control", async (req, reply) => {
      const authorization = req.headers.authorization;
      const expected = options.controlToken
        ? `Bearer ${options.controlToken}`
        : "";
      if (
        !expected ||
        !authorization ||
        Buffer.byteLength(expected) !== Buffer.byteLength(authorization) ||
        !timingSafeEqual(Buffer.from(expected), Buffer.from(authorization))
      )
        throw err(401, "Invalid instance token");
      const { action } = z
        .object({ action: z.enum(["status", "stop"]) })
        .parse(req.body);
      if (action === "stop")
        reply.raw.once("finish", () => {
          setImmediate(() => {
            void app
              .close()
              .then(() => options.onShutdown?.())
              .catch((error) => app.log.error(error));
          });
        });
      return { ok: true };
    });
    function savedClickHouseOptions(r: any) {
      return r.clickhouse_options_encrypted
        ? JSON.parse(box.decrypt(r.clickhouse_options_encrypted))
        : undefined;
    }
    function savedTrinoOptions(r: any) {
      return r.trino_options_encrypted
        ? JSON.parse(box.decrypt(r.trino_options_encrypted))
        : undefined;
    }
    const savedJdbcSchema = z.object({
      url: z.string().refine((value) => !jdbcUrlError(value)),
      jdbc: jdbcOptionsSchema,
    });
    function savedJdbcOptions(r: any) {
      if (r.engine !== "jdbc") return;
      try {
        return savedJdbcSchema.parse(JSON.parse(box.decrypt(r.jdbc_options_encrypted)));
      } catch {
        // Keep the entry editable and other connections available. Without a
        // verified recipient we cannot launch Java or reuse the saved password.
        return undefined;
      }
    }
    function connectionDto(r: any) {
      const jdbc = savedJdbcOptions(r);
      return {
        id: r.id,
        name: r.name,
        engine: r.engine,
        url: r.engine === "jdbc" ? (jdbc?.url ?? "") : r.url,
        jdbc: jdbc?.jdbc,
        username: r.username,
        database: r.database_name || undefined,
        catalog: r.catalog || undefined,
        schema: r.schema_name || undefined,
        hasPassword: !!r.password_encrypted,
        clickhouse: publicClickHouseOptions(savedClickHouseOptions(r)),
        trino: publicTrinoOptions(savedTrinoOptions(r)),
        createdAt: new Date(r.created_at).toISOString(),
      };
    }
    function readConnection(id: string): EngineConnection {
      if (id === localDuckDBConnection.id)
        return {
          ...localDuckDBConnection,
          exportFolder: getQueryExportSettings(db).exportFolder,
          projectRoot,
          dataDir,
          password: "",
          snapshotFiles: () => snapshotTables.files(),
        };
      const r = db.query("SELECT * FROM connections WHERE id=?1", [id]).rows[0];
      if (!r) throw err(404, "Подключение не найдено");
      return {
        ...connectionDto(r),
        password: r.password_encrypted ? box.decrypt(r.password_encrypted) : "",
        clickhouse: savedClickHouseOptions(r),
        trino: savedTrinoOptions(r),
      };
    }
    // A login may yield during credential derivation. Never commit a stale
    // merge over a concurrent update or deletion of the saved profile.
    function assertUnchanged(id: string, before: EngineConnection) {
      if (!isDeepStrictEqual(readConnection(id), before))
        throw err(409, "Подключение изменилось. Повторите попытку.", "CONFLICT");
    }
    // Share only the token lookup, never the cleartext connection or a token.
    // Invalidate it on every write to the corresponding saved connection.
    const authContexts = new Map<string, Promise<TrinoAuthContext>>();
    async function connection(id: string): Promise<EngineConnection> {
      const c = readConnection(id);
      if (c.trino?.externalAuthentication) {
        let context = authContexts.get(id);
        if (!context) {
          context = trinoAuth.context(c, `saved:${id}`);
          authContexts.set(id, context);
          context.catch(() => {
            if (authContexts.get(id) === context) authContexts.delete(id);
          });
        }
        c.trinoAuth = await context;
        if (authContexts.get(id) !== context) throw err(409, "Подключение изменилось.", "CONFLICT");
      }
      return c;
    }
    app.get("/api/connections", async (req) => {
      need(req);
      const saved = db.query("SELECT * FROM connections ORDER BY created_at").rows.map(connectionDto);
      return [...saved, { ...localDuckDBConnection, exportFolder: getQueryExportSettings(db).exportFolder }];
    });
    function validateConnection(input: unknown, savedUrl?: string): EngineConnection {
      const b = connectionSchema.parse(input);
      try {
        if (b.engine === "jdbc") {
          const error = jdbcUrlError(b.url);
          if (error) throw new Error(error);
          if (!b.jdbc) throw new Error("Выберите JAR-файл JDBC-драйвера.");
          if (b.clickhouse || b.trino)
            throw new Error("Параметры ClickHouse и Trino недоступны для JDBC.");
        } else {
          if (b.jdbc) throw new Error("Выберите тип подключения JDBC для использования JAR-файлов.");
          b.url = validateConnectionUrl(b.url, savedUrl);
          validateClickHouseConnection(b);
          validateTrinoConnection(b);
        }
      } catch (e: any) {
        if (e instanceof ConnectionDiagnosticError) throw e;
        throw err(400, e.message);
      }
      return {
        ...b,
        password: b.password || "",
        clickhouse: b.clickhouse || undefined,
        trino: b.trino || undefined,
      };
    }
    function mergedConnection(
      old: EngineConnection,
      patch: z.infer<ReturnType<typeof connectionSchema.partial>>,
    ) {
      const recipient = {
        engine: patch.engine ?? old.engine,
        url: patch.url ?? old.url,
        username: patch.username ?? old.username,
        jdbc: patch.jdbc ?? (patch.engine && patch.engine !== old.engine ? undefined : old.jdbc),
      };
      // Public DTO flags never participate in merging: only decrypted saved options do.
      const merged = validateConnection({
        ...recipient,
        name: patch.name ?? old.name,
        password: patch.password,
        database: patch.database ?? old.database,
        catalog: patch.catalog ?? old.catalog,
        schema: patch.schema ?? old.schema,
        clickhouse: mergeClickHouseOptions(old.clickhouse, patch.clickhouse),
        trino: mergeTrinoOptions(old.trino, patch.trino),
      }, old.url);
      if (patch.password === undefined && old.password) {
        if (!sameSqlPasswordRecipient(old, recipient, old.url))
          throw new ConnectionDiagnosticError(
            "Для нового подключения введите пароль или выберите вход без пароля.",
            "CONNECTION_PASSWORD_REQUIRED",
          );
        merged.password = old.password;
      }
      return merged;
    }
    const encryptedOptions = (c: EngineConnection) =>
      c.clickhouse ? box.encrypt(JSON.stringify(c.clickhouse)) : null;
    const encryptedTrinoOptions = (c: EngineConnection) =>
      c.trino ? box.encrypt(JSON.stringify(c.trino)) : null;
    const encryptedJdbcOptions = (c: EngineConnection) =>
      c.jdbc ? box.encrypt(JSON.stringify({ url: c.url, jdbc: c.jdbc })) : null;
    const connectionWriteSchema = connectionSchema.extend({
      authSessionId: z.uuid().optional(),
    });
    const authInputSchema = connectionSchema.extend({
      id: z.uuid().optional(),
      authSessionId: z.uuid().optional(),
    });
    async function attachAuthentication(
      c: EngineConnection,
      id?: string,
      authSessionId?: string,
    ) {
      if (authSessionId)
        c.trinoAuth = await trinoAuth.sessionContext(
          c,
          authSessionId,
          id ? `saved:${id}` : undefined,
        );
      else if (id && c.trino?.externalAuthentication) c.trinoAuth = await trinoAuth.context(c, `saved:${id}`);
      return c;
    }
    const connectionProbe = { config: { rateLimit: { max: 30 } } };
    app.post("/api/connections/auth/start", connectionProbe, async (req) => {
      need(req);
      const {
        id,
        authSessionId: _,
        ...input
      } = authInputSchema.parse(req.body);
      if (!id) return trinoAuth.start(validateConnection(input));
      const old = readConnection(id);
      return trinoAuth.start(mergedConnection(old, input), `saved:${id}`, () => assertUnchanged(id, old));
    });
    app.post("/api/connections/auth/:id/poll", async (req) => {
      need(req);
      return trinoAuth.poll(uuid(req));
    });
    app.delete("/api/connections/auth/:id", async (req) => {
      need(req);
      trinoAuth.cancel(uuid(req));
      return { ok: true };
    });
    app.post("/api/connections", async (req, reply) => {
      need(req);
      const { authSessionId, ...input } = connectionWriteSchema.parse(req.body);
      const b = validateConnection(input);
      if (b.engine === "jdbc") jdbcFiles(b.jdbc);
      const login = authSessionId ? await trinoAuth.sessionContext(b, authSessionId) : undefined;
      login?.assertCurrent();
      const r = db.query(
        "INSERT INTO connections(id,name,engine,url,username,password_encrypted,database_name,catalog,schema_name,clickhouse_options_encrypted,trino_options_encrypted,jdbc_options_encrypted) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12) RETURNING *",
        [
          randomUUID(),
          b.name,
          b.engine,
          b.engine === "jdbc" ? "" : b.url,
          b.username,
          b.password ? box.encrypt(b.password) : "",
          b.database,
          b.catalog,
          b.schema,
          encryptedOptions(b),
          encryptedTrinoOptions(b),
          encryptedJdbcOptions(b),
        ],
      ).rows[0];
      login?.promote(`saved:${r.id}`);
      reply.code(201);
      return connectionDto(r);
    });
    app.patch("/api/connections/:id", async (req) => {
      need(req);
      const id = uuid(req);
      if (id === localDuckDBConnection.id)
        throw err(400, "Встроенное подключение нельзя изменить");
      const { authSessionId, ...patch } = connectionWriteSchema
        .partial()
        .parse(req.body);
      const old = readConnection(id);
      const b = mergedConnection(old, patch);
      if (b.engine === "jdbc") jdbcFiles(b.jdbc);
      const login = authSessionId
        ? await trinoAuth.sessionContext(b, authSessionId, `saved:${id}`)
        : undefined;
      if (login) {
        assertUnchanged(id, old);
        login.assertCurrent();
      }
      const r = db.query(
        "UPDATE connections SET name=?2,engine=?3,url=?4,username=?5,password_encrypted=?6,database_name=?7,catalog=?8,schema_name=?9,clickhouse_options_encrypted=?10,trino_options_encrypted=?11,jdbc_options_encrypted=?12 WHERE id=?1 RETURNING *",
        [
          id,
          b.name,
          b.engine,
          b.engine === "jdbc" ? "" : b.url,
          b.username,
          b.password ? box.encrypt(b.password) : "",
          b.database,
          b.catalog,
          b.schema,
          encryptedOptions(b),
          encryptedTrinoOptions(b),
          encryptedJdbcOptions(b),
        ],
      ).rows[0];
      authContexts.delete(id);
      metadataCache.connectionChanged(id);
      if (trinoAuth.changed(old, b))
        trinoAuth.invalidate(`saved:${id}`, authSessionId);
      login?.promote(`saved:${id}`);
      return connectionDto(r);
    });
    app.post("/api/connections/test", connectionProbe, async (req) => {
      need(req);
      const { id, authSessionId, ...input } = authInputSchema.parse(req.body);
      const c = await attachAuthentication(
        id
          ? mergedConnection(readConnection(id), input)
          : validateConnection(input),
        id,
        authSessionId,
      );
      try {
        const result = c.engine === "jdbc"
          ? await jdbcMetadata(c, "test", {}, req.signal)
          : await engineMetadata(c, "SELECT version()");
        return { ok: true, version: String(result.rows[0]?.[0] || "") };
      } catch (e: any) {
        if (e instanceof ConnectionDiagnosticError) throw e;
        throw err(400, e.message);
      }
    });
    app.delete("/api/connections/:id", async (req) => {
      need(req);
      const id = uuid(req);
      if (!db.query("DELETE FROM connections WHERE id=?1", [id]).rowCount)
        throw err(404, "Подключение не найдено");
      authContexts.delete(id);
      metadataCache.connectionChanged(id);
      trinoAuth.invalidate(`saved:${id}`);
      return { ok: true };
    });
    app.post("/api/connections/:id/test", connectionProbe, async (req) => {
      need(req);
      const c = await connection(uuid(req));
      try {
        const r = c.engine === "jdbc"
          ? await jdbcMetadata(c, "test", {}, req.signal)
          : await engineMetadata(c, "SELECT version()");
        return { ok: true, version: String(r.rows[0]?.[0] || "") };
      } catch (e: any) {
        if (e instanceof ConnectionDiagnosticError) throw e;
        throw err(400, e.message);
      }
    });
    app.get("/api/connections/:id/local-table", async (req) => {
      need(req);
      if (uuid(req) !== localDuckDBConnection.id)
        throw err(404, "Подключение не найдено");
      const { path } = z
        .object({ path: z.string().min(1).max(4096) })
        .parse(req.query);
      const { exportFolder } = getQueryExportSettings(db);
      const table = await localTableForPath({ ...projectStore.context, exportFolder }, path);
      if (!table) throw err(404, "Таблица не найдена в папке экспорта DuckDB");
      return table;
    });
    registerMetadataRoutes(app, { need, connection, cache: metadataCache });
    app.get("/api/connections/:id/clickhouse/settings", async (req) => {
      need(req);
      const c = await connection(uuid(req));
      if (c.engine !== "clickhouse")
        throw err(400, "Каталог параметров доступен только для ClickHouse");
      const result = await engineMetadata(
        c,
        "SELECT name FROM system.settings ORDER BY name",
        { signal: req.signal },
      );
      const names = result.rows.flatMap(([name]) =>
        typeof name === "string" && !clickHouseSettingNameError(name) ? [name] : [],
      );
      return { names };
    });
    app.get("/api/connections/:id/schema", async (req) => {
      need(req);
      const c = await connection(uuid(req));
      try {
        if (c.engine === "jdbc") {
          const { rows } = await jdbcMetadata(c, "allTables", {}, req.signal);
          return rows.map(([schema, name]) => ({ schema: String(schema), name: String(name) }));
        }
        const sql =
          c.engine === "clickhouse"
            ? "SELECT database, name FROM system.tables WHERE database NOT IN ('system','INFORMATION_SCHEMA','information_schema') ORDER BY database,name"
            : `SELECT table_catalog,table_schema,table_name FROM ${c.catalog ? quoteIdentifier(c.catalog) + "." : ""}information_schema.tables ORDER BY table_schema,table_name`;
        const r = await engineMetadata(c, sql);
        return r.rows.map((row) =>
          c.engine === "clickhouse"
            ? { schema: String(row[0]), name: String(row[1]) }
            : {
                ...(c.engine === "trino" ? { catalog: String(row[0]) } : {}),
                schema: String(row[1]),
                name: String(row[2]),
              },
        );
      } catch (e: any) {
        if (e instanceof ConnectionDiagnosticError) throw e;
        throw err(400, e.message);
      }
    });
    app.get("/api/connections/:id/columns", async (req) => {
      need(req);
      const c = await connection(uuid(req));
      const q = z
        .object({
          schema: z.string().max(200),
          table: z.string().max(200),
          catalog: z.string().max(200).optional(),
        })
        .parse(req.query);
      try {
        if (c.engine === "jdbc") {
          const { rows } = await jdbcMetadata(c, "columns", q, req.signal);
          return rows.map(([, name, type]) => ({ name: String(name), type: String(type ?? "") }));
        }
        const sql =
          c.engine === "clickhouse"
            ? `SELECT name,type FROM system.columns WHERE database=${quoteLiteral(q.schema, c.engine)} AND table=${quoteLiteral(q.table, c.engine)} ORDER BY position`
            : `SELECT column_name,data_type FROM ${q.catalog || c.catalog ? quoteIdentifier(q.catalog || c.catalog!) + "." : ""}information_schema.columns WHERE table_schema=${quoteLiteral(q.schema, c.engine)} AND table_name=${quoteLiteral(q.table, c.engine)} ORDER BY ordinal_position`;
        const r = await engineMetadata(c, sql);
        return r.rows.map((row) => ({
          name: String(row[0]),
          type: String(row[1]),
        }));
      } catch (e: any) {
        if (e instanceof ConnectionDiagnosticError) throw e;
        throw err(400, e.message);
      }
    });
    app.get(
      "/api/connections/:id/functions",
      async (req): Promise<SqlFunctionCatalog> => {
        need(req);
        const c = await connection(uuid(req));
        try {
          if (c.engine === "jdbc") return { functions: [], aggregateCombinators: [] };
          if (c.engine === "duckdb") {
            const result = await engineMetadata(
              c,
              "SELECT function_name, bool_or(function_type='aggregate') FROM duckdb_functions() GROUP BY function_name ORDER BY function_name",
            );
            return {
              functions: result.rows.map(([name, aggregate]) => ({
                name: String(name),
                isAggregate: aggregate === true,
              })),
              aggregateCombinators: [],
            };
          }
          if (c.engine === "trino") {
            const result = await engineMetadata(c, "SHOW FUNCTIONS");
            const functions = new Map<
              string,
              SqlFunctionCatalog["functions"][number]
            >();
            // SHOW FUNCTIONS lists one row per overload, in name/signature order.
            for (const [
              name,
              returnType,
              args,
              kind,
              ,
              description,
            ] of result.rows) {
              if (typeof name !== "string" || functions.has(name)) continue;
              functions.set(name, {
                name,
                isAggregate: kind === "aggregate",
                ...(kind === "window" ? { isWindow: true } : {}),
                syntax: `${name}(${args ?? ""}) → ${returnType}`,
                ...(description ? { description: String(description) } : {}),
              });
            }
            return {
              functions: [...functions.values()],
              aggregateCombinators: [],
            };
          }
          // These columns are available in older ClickHouse versions as well.
          // Generated combinations are not individual rows in system.functions.
          const [functions, combinators] = await Promise.all([
            engineMetadata(
              c,
              "SELECT name, is_aggregate FROM system.functions ORDER BY name",
            ),
            engineMetadata(
              c,
              "SELECT name FROM system.aggregate_function_combinators WHERE is_internal = 0 ORDER BY name",
            ),
          ]);
          return {
            functions: functions.rows.map((row) => ({
              name: String(row[0]),
              isAggregate: Number(row[1]) === 1,
            })),
            aggregateCombinators: combinators.rows.map((row) => String(row[0])),
          };
        } catch (e: any) {
          if (e instanceof ConnectionDiagnosticError) throw e;
          throw err(400, e.message);
        }
      },
    );
    registerWorkspaceSearchRoutes(app, projectStore, need);
    app.get("/api/queries", async (req) => {
      need(req);
      return operations.queries();
    });
    app.get("/api/queries/:id", async (req) => {
      need(req);
      return operations.query(uuid(req));
    });
    app.post("/api/queries", async (req, reply) => {
      need(req);
      const value = await operations.saveQuery(req.body);
      reply.code(201);
      return value;
    });
    app.patch("/api/queries/:id", async (req) => {
      need(req);
      return operations.saveQuery(req.body, uuid(req));
    });
    app.delete("/api/queries/:id", async (req) => {
      need(req);
      return operations.deleteQuery(uuid(req), req.body);
    });
    const resultStorage = createResultStorage(db);
    let activeExports = 0;
    async function startRun(
      source: QuerySource,
      mutationId: string = randomUUID(),
    ) {
      const engine = await connection(source.connectionId);
      let batch;
      try {
        batch = prepareDateBatch(source, engine);
      } catch (e: any) {
        throw err(400, e.message);
      }
      const id = randomUUID();
      let fresh = false;
      const created = projectStore.once("query-run", mutationId, source, () => {
        const r = db.query(
          "SELECT id FROM query_runs WHERE status IN ('running','cancelling')",
        );
        if (r.rows.length + activeExports >= limits.maxGlobalRuns)
          throw err(429, "Достигнут лимит одновременных запросов");
        fresh = true;
        const created = db.query(
          "INSERT INTO query_runs(id,status,source,batch) VALUES(?1,'running',?2,?3) RETURNING *",
          [id, source, batch],
        ).rows[0];
        // The actor comes from the authenticated MCP call's async context.
        // Attribution commits with creation and is never changed on replay.
        const actor = projectStore.work.assertActor();
        if (actor)
          db.query(
            "INSERT INTO agent_query_runs(run_id,chat_id,turn_id) VALUES(?1,?2,?3)",
            [id, actor.chatId, actor.turnId],
          );
        return created;
      });
      if (!fresh) {
        const current = db.query("SELECT * FROM query_runs WHERE id=?1", [
          created.id,
        ]).rows[0];
        return runDto(hydrateDateRun(db, current || created));
      }
      const state: {
        controller: AbortController;
        cancel?: () => Promise<void>;
        promise?: Promise<void>;
      } = { controller: new AbortController() };
      live.set(id, state);
      state.promise = batch
        ? performDateBatch({ db, id, engine, source, state, batch, limits })
            .catch((error) => app.log.error(error))
            .finally(() => {
              if (live.get(id) === state) live.delete(id);
            })
        : performRun(id, engine, source, state);
      return runDto(created);
    }
    async function performRun(
      id: string,
      engine: EngineConnection,
      source: QuerySource,
      state: {
        controller: AbortController;
        cancel?: () => Promise<void>;
      },
    ) {
      const started = Date.now();
      const stage = resultStorage.stage(id);
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        state.controller.abort();
        void state.cancel?.().catch(() => {});
      }, limits.timeoutMs);
      try {
        const output = await executeEngine(
          engine,
          source,
          id,
          limits,
          state.controller.signal,
          (fn) => {
            state.cancel = fn;
          },
          stage.add,
        );
        if (state.controller.signal.aborted) throw new Error("Запрос отменён");
        const resultId = randomUUID();
        const c = db;
        try {
          c.query("BEGIN");
          const run = c.query("SELECT status FROM query_runs WHERE id=?1", [id])
            .rows[0];
          if (run?.status !== "running" || state.controller.signal.aborted)
            throw new Error("Запрос отменён");
          const total = Number(
            c.query("SELECT COALESCE(sum(byte_count),0) size FROM result_sets")
              .rows[0].size,
          );
          if (total + output.byteCount > limits.quotaBytes)
            throw new Error(
              "Квота хранения результатов исчерпана. Удалите ненужные доски или дождитесь очистки истории",
            );
          c.query(
            "INSERT INTO result_sets(id,columns,row_count,byte_count,source) VALUES(?1,?2,?3,?4,?5)",
            [
              resultId,
              JSON.stringify(output.columns),
              stage.rowCount,
              output.byteCount,
              source,
            ],
          );
          stage.publish(resultId);
          c.query(
            "UPDATE query_runs SET status='completed',result_set_id=?2,row_count=?3,elapsed_ms=?4,finished_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?1",
            [id, resultId, stage.rowCount, Date.now() - started],
          );
          c.query("COMMIT");
        } catch (e) {
          c.query("ROLLBACK");
          throw e;
        }
      } catch (e: any) {
        await state.cancel?.().catch(() => {});
        const cancelled = state.controller.signal.aborted && !timedOut;
        const message = timedOut
          ? "Превышено время выполнения запроса"
          : cancelled
            ? "Запрос отменён"
            : queryErrorText(e, engine);
        db.query(
          "UPDATE query_runs SET status=?2,error=?3,elapsed_ms=?4,finished_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?1",
          [
            id,
            cancelled ? "cancelled" : "failed",
            message,
            Date.now() - started,
          ],
        );
      } finally {
        clearTimeout(timer);
        live.delete(id);
        stage.dispose();
      }
    }
    async function runQueryExport(
      source: QuerySource | { resultSetId: string },
      path: string,
      cancellation: AbortSignal,
    ) {
      cancellation.throwIfAborted();
      let engine: EngineConnection | undefined;
      if ("sql" in source) {
        engine = await connection(source.connectionId);
        cancellation.throwIfAborted();
        if (source.dateRange)
          throw err(400, "Экспорт поддерживает один SQL-запрос без запуска по датам");
        try {
          validateSql(source.sql, engine.engine);
        } catch (error) {
          throw err(400, (error as Error).message);
        }
      }
      const result = "resultSetId" in source ? getResult(source.resultSetId) : undefined;
      const exportLimits = {
        ...getQueryExportSettings(db),
        timeoutMs: limits.timeoutMs,
      };
      if (live.size >= limits.maxGlobalRuns)
        throw err(429, "Достигнут лимит одновременных запросов");
      const id = randomUUID();
      const controller = new AbortController();
      let cancel: (() => Promise<void>) | undefined;
      const timedOut = () =>
        controller.abort(new Error("Превышено время выполнения запроса"));
      const timer = setTimeout(timedOut, limits.timeoutMs);
      const signal = AbortSignal.any([controller.signal, cancellation]);
      activeExports++;
      const beforeWrite = (filePath: string) => {
        assertProjectGitIdle(projectStore.context);
        projectStore.work.checkProjectFileEntries([filePath], false);
        const targets = [{ kind: "file" as const, id: filePath }];
        if (filePath === exportLimits.exportFolder + "/" + path)
          projectStore.atomic(() => projectStore.work.write(targets));
      };
      const promise = "sql" in source
        ? exportQueryFile(
            { ...projectStore.context, exportFolder: exportLimits.exportFolder },
            engine!, source, path, exportLimits, signal,
            (fn) => { cancel = fn; },
            beforeWrite,
          )
        : snapshotTables.exportFile(
            projectStore.context, result!, path, exportLimits, signal, beforeWrite,
          );
      live.set(id, {
        controller,
        promise: promise.then(
          () => {},
          () => {},
        ),
      });
      try {
        return await promise;
      } catch (error) {
        await cancel?.().catch(() => {});
        if (signal.aborted)
          throw err(
            400,
            signal.reason?.message || "Экспорт отменён",
          );
        if ((error as { statusCode?: number }).statusCode) throw error;
        throw err(400, engine ? queryErrorText(error, engine) : "Не удалось преобразовать снимок в Parquet");
      } finally {
        clearTimeout(timer);
        live.delete(id);
        activeExports--;
      }
    }
    app.post("/api/query-exports", async (req, reply) => {
      need(req);
      const filename = z.string().min(1).max(4096);
      const input = z.union([
        z.strictObject({ resultSetId: z.uuid(), path: filename }),
        z.strictObject({ source: sourceSchema, path: filename }),
      ]).parse(req.body);
      const controller = new AbortController();
      const abort = () => controller.abort();
      reply.raw.once("close", abort);
      try {
        const receipt = await runQueryExport(
          "source" in input ? input.source : { resultSetId: input.resultSetId },
          input.path,
          controller.signal,
        );
        reply.code(201);
        return receipt;
      } finally {
        reply.raw.removeListener("close", abort);
      }
    });
    app.post("/api/query-runs", async (req, reply) => {
      need(req);
      const r = await startRun(
        sourceSchema.parse(req.body),
        z.object({ mutationId: z.uuid().optional() }).parse(req.body)
          .mutationId,
      );
      reply.code(202);
      return r;
    });
    app.get("/api/query-runs", async (req) => {
      need(req);
      const limit = z.coerce
        .number()
        .int()
        .min(1)
        .max(500)
        .default(100)
        .parse((req.query as any).limit);
      return db
        .query("SELECT * FROM query_runs ORDER BY started_at DESC LIMIT ?1", [
          limit,
        ])
        .rows.map((row) => runDto(hydrateDateRun(db, row)));
    });
    app.get(
      "/api/chats/:id/sql-activity",
      async (req): Promise<AgentSqlActivity> => {
        need(req);
        const chatId = uuid(req);
        projectStore.chat(chatId);
        const select =
          "SELECT q.*,a.chat_id,a.turn_id FROM agent_query_runs a JOIN query_runs q ON q.id=a.run_id WHERE a.chat_id=?1";
        const unfinished = db.query(
          `${select} AND q.status IN ('running','cancelling','paused') ORDER BY q.started_at DESC,q.id DESC`,
          [chatId],
        ).rows;
        const recent = db.query(
          `${select} AND q.status NOT IN ('running','cancelling','paused') ORDER BY q.started_at DESC,q.id DESC LIMIT 20`,
          [chatId],
        ).rows;
        return {
          runs: [...unfinished, ...recent].map((row) => agentSqlRunDto(hydrateDateRun(db, row))),
          activeCount: unfinished.filter(
            (run) => run.status === "running" || run.status === "cancelling",
          ).length,
        };
      },
    );
    app.get("/api/query-runs/:id", async (req) => {
      need(req);
      const id = uuid(req);
      if ((req.query as { summary?: string }).summary !== "1") return queryStatus(id);
      const row = compactRunRow(db, id);
      if (!row) throw err(404, "Выполнение не найдено");
      const { source: _, ...summary } = runDto(row);
      return summary;
    });
    function queryStatus(id: string) {
      const row = db.query("SELECT * FROM query_runs WHERE id=?1", [id])
        .rows[0];
      if (!row) throw err(404, "Выполнение не найдено");
      return runDto(hydrateDateRun(db, row));
    }
    async function agentQueryStatus(id: string, waitMs = 0) {
      const current = queryStatus(id);
      const completion = live.get(id)?.promise;
      if (
        !waitMs ||
        !completion ||
        !["running", "cancelling"].includes(current.status)
      )
        return current;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, waitMs);
        const settled = () => {
          clearTimeout(timer);
          resolve();
        };
        completion.then(settled, settled);
      });
      return queryStatus(id);
    }
    function cancelRun(id: string) {
      const run = queryStatus(id);
      if (run.status === "paused" && run.batch) {
        for (const item of run.batch.items)
          if (["pending", "running", "retrying"].includes(item.status))
            item.status = "cancelled";
        delete run.batch.currentDate;
        run.batch.attempt = 0;
        db.transaction(() => {
          db.query(
            "UPDATE result_sets SET created_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?1",
            [run.resultSetId],
          );
          db.query(
            "UPDATE query_runs SET status='cancelled',batch=?2,error='Пакет остановлен. Успешные результаты сохранены.',finished_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?1 AND status='paused'",
            [id, run.batch],
          );
        });
        return queryStatus(id);
      }
      const state = live.get(id);
      if (state) {
        db.query(
          "UPDATE query_runs SET status='cancelling' WHERE id=?1 AND status='running'",
          [id],
        );
        state.controller.abort();
        void state.cancel?.().catch(() => {});
      }
      return queryStatus(id);
    }
    app.post("/api/query-runs/:id/cancel", async (req) => {
      need(req);
      return cancelRun(uuid(req));
    });
    app.post("/api/query-runs/:id/resume", async (req, reply) => {
      need(req);
      const id = uuid(req);
      const previous = queryStatus(id);
      if (
        previous.status !== "paused" ||
        !previous.batch ||
        !previous.source.dateRange
      )
        throw err(
          409,
          "Продолжить можно только приостановленный запуск по датам",
        );
      const engine = await connection(previous.source.connectionId);
      try {
        prepareDateBatch(previous.source, engine);
      } catch (error) {
        throw err(400, (error as Error).message);
      }
      const resumed = db.transaction(() => {
        // Recheck after resolving the connection: another request may have
        // resumed or cancelled this run while this request was suspended.
        const current = queryStatus(id);
        if (current.status !== "paused" || !current.batch)
          throw err(409, "Запуск уже продолжен или остановлен");
        if (
          db.query(
            "SELECT id FROM query_runs WHERE status IN ('running','cancelling')",
          ).rowCount +
            activeExports >=
          limits.maxGlobalRuns
        )
          throw err(429, "Достигнут лимит одновременных запросов");
        const used = Number(
          db.query("SELECT COALESCE(sum(byte_count),0) size FROM result_sets")
            .rows[0].size,
        );
        if (used >= limits.quotaBytes)
          throw err(409, "Квота хранения результатов исчерпана");
        if (
          current.batch.succeeded > 0 &&
          (!current.resultSetId ||
            !db.query("SELECT id FROM result_sets WHERE id=?1", [
              current.resultSetId,
            ]).rowCount)
        )
          throw err(
            409,
            "Сохранённый результат недоступен. Запустите диапазон заново",
          );
        const batch = current.batch;
        const index = batch.items.findIndex(
          (item) => item.date === batch.currentDate,
        );
        if (
          index < 0 ||
          batch.items[index]!.status !== "failed" ||
          batch.items
            .slice(0, index)
            .some((item) => item.status !== "completed") ||
          batch.items.slice(index + 1).some((item) => item.status !== "pending")
        )
          throw err(409, "Состояние запуска не позволяет продолжить диапазон");
        const item = batch.items[index]!;
        item.status = "pending";
        item.attempts = 0;
        delete item.error;
        batch.failed = 0;
        batch.completed = batch.succeeded;
        batch.attempt = 0;
        db.query(
          "UPDATE query_runs SET status='running',batch=?2,error=NULL,finished_at=NULL WHERE id=?1 AND status='paused'",
          [id, batch],
        );
        return queryStatus(id);
      });
      const state: {
        controller: AbortController;
        cancel?: () => Promise<void>;
        promise?: Promise<void>;
      } = { controller: new AbortController() };
      live.set(id, state);
      state.promise = performDateBatch({
        db,
        id,
        engine,
        source: resumed.source,
        state,
        batch: resumed.batch!,
        limits,
        elapsedMs: resumed.elapsedMs,
      })
        .catch((error) => app.log.error(error))
        .finally(() => {
          if (live.get(id) === state) live.delete(id);
        });
      reply.code(202);
      return resumed;
    });
    function getResult(id: string) {
      const r = db.query("SELECT * FROM result_sets WHERE id=?1", [id]).rows[0];
      if (!r) throw err(404, "Результат не найден или срок хранения истёк");
      return resultDto(r);
    }
    async function agentResult(id: string) {
      const result = getResult(id);
      return { ...result, partial: snapshotPartial(db, result) };
    }
    async function materializeResult(id: string, cancellation: AbortSignal) {
      const result = await agentResult(id);
      cancellation.throwIfAborted();
      if (live.size >= limits.maxGlobalRuns)
        throw err(429, "Достигнут лимит одновременных запросов");
      const job = randomUUID();
      const controller = new AbortController();
      const signal = AbortSignal.any([
        controller.signal,
        cancellation,
        AbortSignal.timeout(limits.timeoutMs),
      ]);
      const promise = snapshotTables.materialize(result, signal);
      activeExports++;
      live.set(job, {
        controller,
        promise: promise.then(
          () => {},
          () => {},
        ),
      });
      try {
        return await promise;
      } finally {
        live.delete(job);
        activeExports--;
      }
    }
    async function rows(id: string, offset: number, limit: number) {
      return resultStorage.read(id, offset, limit);
    }
    registerChartDataRoutes(app, need, async (id: string): Promise<ResultSet> => getResult(id), rows);
    const sortedResultPage = createSortedResultPage(rows, createBlockReader(db));
    const sortId = z.string().min(1).max(10000);
    const sortOrder = z.enum(["asc", "desc"]);
    // SQLite's 2000-column limit permits 999 key/category pairs plus row and payload.
    const maxSortColumns = 999;
    const sortQuery = z.object({
      sort: z.union([sortId, z.array(sortId).min(1).max(maxSortColumns)]).optional(),
      direction: z.union([sortOrder, z.array(sortOrder).min(1).max(maxSortColumns)]).optional(),
    });
    const pageQuery = sortQuery.extend({
      offset: z.coerce.number().int().nonnegative().max(100000000).default(0),
      limit: z.coerce.number().int().min(1).max(5000).default(500),
    });
    function resultSort(result: ResultSet, query: z.infer<typeof sortQuery>) {
      const { sort, direction } = query;
      if (sort === undefined && direction === undefined) return;
      if (sort === undefined || direction === undefined)
        throw err(400, "Укажите столбец и направление сортировки вместе.");
      const ids = Array.isArray(sort) ? sort : [sort];
      const directions = Array.isArray(direction) ? direction : [direction];
      if (ids.length !== directions.length || new Set(ids).size !== ids.length)
        throw err(400, "Укажите одно направление для каждого столбца сортировки.");
      return ids.map((id, i) => {
        const index = result.columns.findIndex((column) => column.id === id);
        if (index < 0)
          throw err(400, "Столбец сортировки не найден в результате.");
        return { index, direction: directions[i] };
      });
    }
    app.get("/api/result-sets/:id", async (req) => {
      need(req);
      return getResult(uuid(req));
    });
    app.get("/api/result-sets/:id/rows", async (req, reply) => {
      need(req);
      const id = uuid(req);
      const q = pageQuery.parse(req.query);
      const result = getResult(id);
      const sort = resultSort(result, q);
      return resultRowsResponse(req, reply, {
        result,
        rows: sort
          ? await sortedResultPage(
              result,
              q.offset,
              q.limit,
              sort,
              tableRequestSignal(reply),
            )
          : await rows(id, q.offset, q.limit),
        offset: q.offset,
        total: result.rowCount,
      });
    });
    app.get("/api/result-sets/:id/chart", async (req, reply) => {
      need(req);
      const id = uuid(req);
      const result = await getResult(id);
      if (result.byteCount > resultPageBytes) throw oversizedPage();
      if (result.rowCount > CHART_POINT_LIMIT)
        throw err(
          422,
          "Для графика допустимо не более 5000 точек. Агрегируйте данные в SQL",
        );
      return withTableSlot(tableRequestSignal(reply), async () => ({
        result, rows: await rows(id, 0, result.rowCount),
      }));
    });
    app.get("/api/result-sets/:id/custom-chart", async (req, reply) => {
      need(req);
      const id = uuid(req);
      const result = await getResult(id);
      checkCustomChartMetadata(result.rowCount, result.columns.length, result.byteCount);
      return withTableSlot(tableRequestSignal(reply), async () => {
        const data = await rows(id, 0, result.rowCount);
        return customChartData(result.columns, data, result.rowCount);
      });
    });
    app.post("/api/result-sets/:id/custom-chart", async (req, reply) => {
      need(req);
      const input = z
        .object({
          table: tableSpecSchema.optional(),
          visibleColumns: z
            .array(z.string().min(1).max(10000))
            .max(2000)
            .optional(),
        })
        .strict()
        .parse(req.body);
      const id = uuid(req);
      const result = await getResult(id);
      checkTableSourceMetadata(
        result.rowCount,
        result.columns.length,
        result.byteCount,
      );
      return withTableSlot(tableRequestSignal(reply), async () => {
        const data = await rows(id, 0, result.rowCount);
        return preparedCustomChartData(
          result.columns, data, result.rowCount, input.table, input.visibleColumns,
        );
      });
    });
    app.get("/api/result-sets/:id/table", async (req, reply) => {
      need(req);
      const id = uuid(req);
      const result = getResult(id);
      const sort = resultSort(result, sortQuery.parse(req.query));
      if (
        result.rowCount > 50000 ||
        result.byteCount > 20 * 1024 * 1024 ||
        result.rowCount * result.columns.length > 1000000
      )
        throw err(
          422,
          "Для преобразований таблицы допустимы 50 000 строк, 20 MiB и 1 000 000 ячеек. Сократите результат в SQL.",
        );
      const signal = tableRequestSignal(reply);
      const data = sort
        ? await sortedResultPage(result, 0, result.rowCount, sort, signal)
        : await withTableSlot(signal, () => rows(id, 0, result.rowCount));
      if (data.length !== result.rowCount)
        throw err(
          422,
          "Снимок неполный. Повторите исходный SQL перед преобразованием таблицы.",
        );
      return resultRowsResponse(req, reply, { result, rows: data });
    });
    const tableResponses = createTableResponseCache();
    app.post("/api/visual-table/evaluate", async (req, reply) => {
      need(req);
      const input = z
        .object({
          table: visualTableSpecSchema,
          snapshot: z.literal(true).optional(),
          previewColumnId: z.string().min(1).max(200).optional(),
          validateAll: z.boolean().optional(),
          rangeColumns: z
            .array(z.string().min(1).max(200))
            .max(VISUAL_TABLE_LIMITS.columns)
            .optional(),
          resultSetId: z.uuid().optional(),
          offset: z
            .number()
            .int()
            .min(0)
            .max(
              VISUAL_TABLE_LIMITS.sourceRows + VISUAL_TABLE_LIMITS.manualRows,
            )
            .optional(),
          limit: z
            .number()
            .int()
            .min(1)
            .max(VISUAL_TABLE_LIMITS.maxPageSize)
            .optional(),
        })
        .strict()
        .parse(req.body);
      const resultId = input.table.sourceResultSetId;
      if (
        input.snapshot &&
        (input.offset !== undefined ||
          input.limit !== undefined ||
          input.validateAll ||
          input.previewColumnId ||
          input.rangeColumns)
      )
        throw err(
          422,
          "Для полного снимка нельзя указывать страницу или параметры предпросмотра.",
        );
      if (input.resultSetId !== undefined && input.resultSetId !== resultId)
        throw err(422, "Данные запроса не соответствуют источнику таблицы.");
      const cancellation = tableRequestSignal(reply);
      try {
        cancellation.throwIfAborted();
        // A running date batch may append to the same result ID. Capture the
        // version before entering the queue, but do not load its rows yet.
        const result = resultId ? getResult(resultId) : undefined;
        if (result)
          checkTableSourceMetadata(result.rowCount, result.columns.length, result.byteCount);
        const payload = await tableResponses.read(
          [input, result?.rowCount, result?.byteCount, result?.createdAt],
          cancellation,
          (signal) => withTableSlot(signal, async (slot) => {
            const source = result
              ? { result, rows: await rows(result.id, 0, result.rowCount) }
              : undefined;
            signal.throwIfAborted();
            const { evaluateVisualTable, evaluateVisualTableSnapshot } =
              await import("./visual-table.js");
            const options = { ...input, signal, source, slot };
            return input.snapshot
              ? evaluateVisualTableSnapshot(options)
              : evaluateVisualTable(options);
          }),
        );
        return reply.type("application/json; charset=utf-8").send(payload);
      } catch (error) {
        const failure = error as Error & { statusCode?: number; code?: string };
        const status = failure.statusCode;
        throw err(
          status && [404, 408, 422, 429].includes(status) ? status : 422,
          visualTableErrorMessage(error),
          failure.code,
        );
      }
    });
    app.get("/api/boards", async (req) => {
      need(req);
      const { kind } = z
        .object({ kind: boardKindSchema.optional() })
        .parse(req.query);
      return operations.boards(kind);
    });
    app.get("/api/boards/:id", async (req) => {
      need(req);
      return operations.board(uuid(req));
    });
    app.post("/api/boards", async (req, reply) => {
      need(req);
      const value = operations.createBoard(req.body);
      reply.code(201);
      return value;
    });
    app.post("/api/boards/:id/sql-result", async (req) => {
      need(req);
      return operations.replaceBoardResult(uuid(req), req.body);
    });
    app.patch("/api/boards/:id", async (req) => {
      need(req);
      const id = uuid(req);
      const body = req.body;
      if (body && typeof body === "object" && "operations" in body) {
        if ("document" in body) throw err(400, "Укажите документ или операции");
        return operations.patchBoard(id, body);
      }
      return operations.updateBoard(id, body);
    });
    app.delete("/api/boards/:id", async (req) => {
      need(req);
      return operations.deleteBoard(uuid(req), req.body);
    });
    app.get(
      "/api/boards/:id/nodes/:nodeId/custom-chart-status",
      async (req) => {
        need(req);
        const nodeId = z
          .string()
          .min(1)
          .max(200)
          .parse((req.params as any).nodeId);
        return operations.customChartStatus(uuid(req), nodeId);
      },
    );
    app.post(
      "/api/boards/:id/nodes/:nodeId/custom-chart-status",
      async (req) => {
        need(req);
        const nodeId = z
          .string()
          .min(1)
          .max(200)
          .parse((req.params as any).nodeId);
        return operations.reportCustomChartStatus(uuid(req), nodeId, req.body);
      },
    );
    const agentManager = new AgentManager(
      projectStore,
      operations,
      {
        jupyter,
        connections: () => [
          ...db.query(
            "SELECT id,name,engine,database_name,catalog,schema_name FROM connections",
          ).rows.map((r) => ({
            id: r.id,
            name: r.name,
            engine: r.engine,
            database: r.database_name || undefined,
            catalog: r.catalog || undefined,
            schema: r.schema_name || undefined,
          })),
          {
            id: localDuckDBConnection.id,
            name: localDuckDBConnection.name,
            engine: "duckdb",
            schema: "main",
            exportFolder: getQueryExportSettings(db).exportFolder,
          },
        ],
        schema: async (id, input) => {
          const query = z
            .object({
              kind: z.enum(["schemas", "tables", "columns"]).default("schemas"),
              schema: z.string().optional(),
              table: z.string().optional(),
              catalog: z.string().optional(),
              cursor: z.string().optional(),
              limit: z.number().int().min(1).max(500).default(100),
            })
            .parse(input || {});
          const { kind, ...paging } = query;
          return readPage(
            await connection(id),
            id,
            kind,
            paging,
            AbortSignal.timeout(30000),
          );
        },
        run: async (source, mutationId) => {
          const run = await startRun(source, mutationId);
          const actor = projectStore.work.assertActor();
          const ownedByTurn = Boolean(actor && db.query(
            "SELECT 1 FROM agent_query_runs WHERE run_id=?1 AND turn_id=?2",
            [run.id, actor.turnId],
          ).rowCount);
          return { ...run, ownedByTurn };
        },
        exportFile: runQueryExport,
        status: agentQueryStatus,
        cancel: cancelRun,
        result: agentResult,
        materializeResult,
        rows,
      },
      currentOrigin,
    );
    registerAgentRoutes(app, agentManager, need);
    const closeRuns = async () => {
      for (const state of live.values()) {
        state.controller.abort();
        void state.cancel?.().catch(() => {});
      }
      await Promise.allSettled([...live.values()].map((s) => s.promise));
    };
    app.decorate("miracle", { db, closeRuns });
    const cleaner = setInterval(() => {
      try {
        retention(db);
        metadataCache.prune();
        snapshotTables.prune();
      } catch (e) {
        app.log.error(e);
      }
    }, 3600000);
    cleaner.unref();
    const stopSettingsWatch = watchProjectSettings(projectStore.context, () => {
      try {
        projectStore.publish("settings.shared.changed", undefined, {});
      } catch (error) {
        app.log.warn({ err: error }, "Could not notify clients of changed project settings");
      }
    });
    app.addHook("onClose", async () => {
      stopSettingsWatch();
      trinoAuth.close();
      clearInterval(cleaner);
      tableResponses.clear();
      sortedResultPage.clear();
      await closeRuns();
      snapshotTables.prune(Infinity);
      await jupyterRuntime.close();
      projectStore.close();
      db.close();
    });
    if (options.serveStatic !== false) {
      const root = fileURLToPath(new URL("../../client/", import.meta.url));
      if (existsSync(root)) {
        await app.register(fastifyStatic, { root });
        app.setNotFoundHandler((req, reply) => {
          if (req.url.startsWith("/api/"))
            return reply.code(404).send({ error: "Маршрут не найден" });
          return reply.sendFile("index.html");
        });
      }
    }
    return app;
  } catch (error) {
    db.close();
    throw error;
  }
}
