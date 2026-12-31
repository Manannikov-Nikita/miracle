import { EventEmitter } from "node:events";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";
import { agentPermissionModes, appendAgentText, type AgentTextDelta } from "../shared/agents.js";
import { activityItems } from "../shared/agent-activity-model.js";
import { codexActivitySubagent } from "../shared/agent-interactions.js";
import type { Database } from "./db.js";
import type { BoardDocument, QuerySource } from "../shared/types.js";
import type { SecretBox } from "./secrets.js";
import { dateRangeSchema } from "./validation.js";
import { claudeLinkKey, readClaudeProject } from "./agents/claude-project.js";
import { EntityWork } from "./agents/entity-work.js";
import { ensureWidgetPins } from "./agents/widget-pins.js";
import { mcpSettingsKey, mcpSettingsSchema, normalizeMcpSettings } from "./agents/mcp-settings.js";
import type {
  AgentContextSnapshot,
  AgentContextUpdate,
} from "../shared/agent-context.js";
import type {
  AgentChat,
  AgentConversation,
  AgentMessage,
  AgentModelSettings,
  AgentProfile,
  ClaudeProjectTrust,
  AgentTurn,
  EditorDocument,
  ProjectContext,
  ProjectEvent,
} from "../shared/agents.js";

export const problem = (statusCode: number, message: string, code?: string) =>
  Object.assign(new Error(message), { statusCode, code });
export const hash = (text: string) =>
  createHash("sha256").update(text).digest("hex");
export const now = () => new Date().toISOString();
const modelIdentifier = z
  .string()
  .trim()
  .min(1)
  .max(512)
  .regex(/^[^\s\x00-\x1f\x7f]+$/u);
export const agentModelSettingsSchema = z
  .object({
    model: modelIdentifier.optional(),
    reasoningEffort: modelIdentifier.optional(),
    economical: z.literal(true).optional(),
  })
  .strict();
const boardSqlSource = z.object({
  kind: z.enum(["board", "presentation"]),
  boardId: z.uuid(),
  nodeId: z.string().min(1).max(200),
  resultSetId: z.uuid(),
});
export const editorFields = z.object({
  name: z.string().trim().min(1).max(200),
  sql: z.string().max(1000000),
  connectionId: z.union([z.uuid(), z.literal("")]),
  boardSource: boardSqlSource.optional(),
  database: z.string().max(200).optional(),
  catalog: z.string().max(200).optional(),
  schema: z.string().max(200).optional(),
  queryId: z.uuid().optional(),
  queryRevision: z.number().int().nonnegative().optional(),
  resultSetId: z.uuid().optional(),
  runId: z.uuid().optional(),
  dateRange: dateRangeSchema.optional(),
});
export const profileFields = z.object({
  name: z.string().trim().min(1).max(120),
  provider: z.enum(["codex", "claude"]),
  command: z.string().trim().min(1).max(16384),
  mcpSettings: mcpSettingsSchema.optional(),
  allowClaudeHooks: z.boolean().optional(),
  claudeProjectRevision: z.string().min(1).max(128).optional(),
}).refine((p) => !p.allowClaudeHooks || p.provider === "claude", {
  path: ["allowClaudeHooks"],
  message: "Хуки Claude Code доступны только для профилей Claude.",
});
const claudeHooksKey = (id: string) => "agent-claude-hooks:" + id;
const profileRows = `SELECT p.*,s.value AS mcp_encrypted,h.value AS allow_claude_hooks FROM agent_profiles p
  LEFT JOIN app_settings s ON s.key='agent-mcp:' || p.id
  LEFT JOIN app_settings h ON h.key='agent-claude-hooks:' || p.id`;

const permissionMode = z.enum(agentPermissionModes);
const chatRows = `SELECT c.*,s.value AS economical FROM agent_chats c
  LEFT JOIN app_settings s ON s.key='agent-economical:' || c.id`;
function nativeSettings(settings?: AgentModelSettings) {
  if (!settings) return null;
  const { economical, ...native } = settings;
  return economical && !native.model && !native.reasoningEffort
    ? null
    : JSON.stringify(native);
}

const editorRows = `SELECT e.*, p.path AS project_path FROM editor_documents e
  LEFT JOIN project_documents p ON p.id=json_extract(e.document,'$.queryId')
  AND json_type(e.document,'$.projectPath')='text'`;

export class ProjectStore {
  documents?: import("./project-documents.js").ProjectDocuments;
  readonly events = new EventEmitter();
  readonly work = new EntityWork(this);
  private readonly trustDir: string;
  private readonly activity = new Map<string, NonNullable<AgentTurn["activitySummary"]>>();
  private closed = false;
  constructor(
    readonly db: Database,
    readonly box: SecretBox,
    readonly context: ProjectContext,
  ) {
    const root =
      process.env.MIRACLE_INSTALL_ROOT ||
      (process.platform === "darwin"
        ? join(homedir(), "Library", "Application Support", "Miracle")
        : join(
            process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"),
            "miracle",
          ));
    this.trustDir = join(root, "agent-trust");
    this.events.setMaxListeners(100);
    // Pre-beta builds stored this flag inline. Repair those rows on open,
    // even if the user goes back to stable without visiting the chats.
    const inline = "json_type(model_settings_json,'$.economical')='true'";
    if (db.query(`SELECT 1 FROM agent_chats WHERE ${inline} LIMIT 1`).rowCount)
      this.atomic(() => db.sqlite.exec(`
        INSERT OR REPLACE INTO app_settings(key,value)
          SELECT 'agent-economical:' || id,'1' FROM agent_chats WHERE ${inline};
        UPDATE agent_chats SET model_settings_json =
          NULLIF(json_remove(model_settings_json,'$.economical'),'{}') WHERE ${inline};
      `));
  }
  close() {
    this.closed = true;
    this.events.removeAllListeners();
  }
  atomic<T>(fn: () => T): T {
    return this.db.sqlite.isTransaction ? fn() : this.db.transaction(fn);
  }
  publish(
    type: string,
    entityId: string | undefined,
    data: unknown,
  ): ProjectEvent {
    if (entityId && (type === "queries.changed" || type === "board.updated" || type === "board.deleted"))
      this.documents?.stage(entityId);
    const payload = JSON.stringify(data);
    const row = this.db.query(
      "INSERT INTO project_events(type,entity_id,payload) VALUES(?1,?2,?3) RETURNING id",
      [type, entityId, payload],
    ).rows[0];
    const event = { id: Number(row.id), type, entityId, data };
    queueMicrotask(() => {
      if (this.closed) return;
      const committed = this.db.query(
        "SELECT payload,type FROM project_events WHERE id=?1",
        [event.id],
      ).rows[0];
      if (committed?.payload === payload && committed.type === type)
        this.events.emit("event", event);
    });
    return event;
  }
  resultSources(ids: Set<string>): Map<string, QuerySource> {
    if (!ids.size) return new Map();
    const { rows } = this.db.query(
      "SELECT id,source FROM result_sets WHERE id IN (SELECT value FROM json_each(?1))",
      [[...ids]],
    );
    return new Map(rows.map(({ id, source }) => [id, source]));
  }
  readBoardDocument(document: BoardDocument): BoardDocument {
    // Versioned cards could change the SQL independently of the snapshot, or
    // have a pending result whose rows the edited sheet never adopted.
    const ids = new Set<string>();
    for (const { data } of document.nodes) {
      if (data.kind !== "result") continue;
      const id = data.visualTable?.sourceResultSetId ?? data.resultSetId;
      if (
        id &&
        (id !== data.resultSetId ||
          !data.source ||
          data.sourceRevision !== undefined)
      )
        ids.add(id);
    }
    if (!ids.size) return document;
    const sources = this.resultSources(ids);
    const nodes = document.nodes.map((node) => {
      const data = node.data;
      const resultSetId =
        data.visualTable?.sourceResultSetId ?? data.resultSetId;
      if (data.kind !== "result" || !resultSetId || !ids.has(resultSetId))
        return node;
      const { sourceRevision, ...settings } = data;
      // An event can outlive a deleted board and its unreferenced result.
      const source =
        sources.get(resultSetId) ??
        (resultSetId === data.resultSetId ? data.source : undefined);
      return { ...node, data: { ...settings, resultSetId, source } };
    });
    return { ...document, nodes };
  }
  eventCursor(): number {
    return Number(this.db.query("SELECT COALESCE(MAX(id),0) AS id FROM project_events").rows[0].id);
  }
  since(after: number, limit = 500, byteBudget = Infinity): ProjectEvent[] {
    const events: ProjectEvent[] = [];
    // A single large event must make progress. Read no further payloads after
    // reaching the budget, even if the remaining 63 events are very large.
    for (const row of this.db.sqlite.prepare(
      "SELECT * FROM project_events WHERE id>? ORDER BY id LIMIT ?",
    ).iterate(after, limit)) {
      const payload = String(row.payload);
      const size = Buffer.byteLength(payload);
      if (events.length && size > byteBudget) break;
      byteBudget -= size;
      const data = JSON.parse(payload);
      if (row.type === "board.updated" && data?.document)
        data.document = this.readBoardDocument(data.document);
      events.push({
        id: Number(row.id),
        type: String(row.type),
        entityId: row.entity_id ? String(row.entity_id) : undefined,
        data,
      });
      if (byteBudget <= 0) break;
    }
    return events;
  }
  once<T>(scope: string, id: string, input: unknown, run: () => T): T {
    return this.atomic(() => {
      this.work.assertActor();
      const digest = hash(JSON.stringify(input));
      const saved = this.db.query(
        "SELECT * FROM project_mutations WHERE scope=?1 AND id=?2",
        [scope, id],
      ).rows[0];
      if (saved) {
        if (saved.input_hash !== digest)
          throw problem(
            409,
            "Идентификатор операции уже использован с другими данными",
            "MUTATION_CONFLICT",
          );
        const result = JSON.parse(saved.response);
        if (scope.startsWith("query") || scope.startsWith("board")) {
          // A receipt can predate an interrupted filesystem projection.
          const entityId = result?.id ?? scope.split(":")[1];
          if (entityId) this.documents?.retry(entityId);
        }
        if (result?.projectPath && result.queryId) this.documents?.retry(result.queryId);
        return result as T;
      }
      const value = run();
      this.db.query(
        "INSERT INTO project_mutations(scope,id,input_hash,response) VALUES(?1,?2,?3,?4)",
        [scope, id, digest, JSON.stringify(value)],
      );
      return value;
    });
  }
  private editorDocument(row: { document: EditorDocument; id: string; revision: number; updated_at: string; project_path?: string }): EditorDocument {
    const doc = row.document;
    return {
      ...doc,
      ...(row.project_path ? { projectPath: row.project_path } : {}),
      id: row.id,
      revision: row.revision,
      updatedAt: row.updated_at,
    };
  }
  editors(): EditorDocument[] {
    return this.db.query(editorRows + " ORDER BY e.rowid").rows.map((row) => this.editorDocument(row));
  }
  queryEditors(queryId: string): EditorDocument[] {
    return this.db.query(editorRows + " WHERE json_extract(e.document,'$.queryId')=?1 ORDER BY e.rowid", [queryId])
      .rows.map((row) => this.editorDocument(row));
  }
  bindQueryEditor(editorId: string, projectPath: string): EditorDocument {
    this.work.write([{ kind: "editor", id: editorId }]);
    const row = this.db.query(
      "UPDATE editor_documents SET document=json_set(document,'$.projectPath',?2),revision=revision+1,updated_at=?3 WHERE id=?1 RETURNING *",
      [editorId, projectPath, now()],
    ).rows[0];
    const editor = this.editorDocument(row);
    this.publish("editor.updated", editorId, editor);
    return editor;
  }
  editor(id: string): EditorDocument {
    const row = this.db.query(editorRows + " WHERE e.id=?1", [id]).rows[0];
    if (!row) throw problem(404, "Документ редактора не найден");
    return this.editorDocument(row);
  }
  readEditor(id: string): EditorDocument {
    const current = this.editor(id);
    if (!current.projectPath || !current.queryId || !this.documents) return current;
    this.documents.refresh(current.queryId);
    return this.editor(id);
  }
  relocateQueryEditors(queryId: string, path: string) {
    const moved = this.db.query(
      `UPDATE editor_documents SET document=json_set(document,'$.projectPath',?2),
        revision=revision+1,updated_at=?3 WHERE json_extract(document,'$.queryId')=?1
        AND json_extract(document,'$.projectPath')<>?2 RETURNING *`,
      [queryId, path, now()],
    ).rows;
    for (const row of moved)
      this.publish("editor.updated", row.id, this.editorDocument(row));
  }
  createEditor(input: unknown, projectPath?: string): EditorDocument {
    const b = editorFields.extend({ id: z.uuid().optional() }).parse(input);
    const id = b.id || randomUUID();
    const { id: _, ...document } = b;
    return this.atomic(() => {
      this.work.write([
        { kind: "editor", id },
        // Opening another editor is a read of its saved query. Later edits
        // check the stored queryId alias, so this view remains protected.
        ...(b.queryId && this.work.assertActor()
          ? [{ kind: "query" as const, id: b.queryId }]
          : []),
      ]);
      const existing = this.db.query(
        "SELECT id FROM editor_documents WHERE id=?1",
        [id],
      ).rows[0];
      if (existing) {
        const current = this.editor(id);
        if (
          JSON.stringify(editorFields.parse(current)) !==
          JSON.stringify(document)
        )
          throw problem(409, "Документ с этим идентификатором уже существует");
        return current;
      }
      this.db.query(
        "INSERT INTO editor_documents(id,document,updated_at) VALUES(?1,?2,?3)",
        [id, { ...document, projectPath }, now()],
      );
      const result = this.editor(id);
      this.publish("editor.updated", id, result);
      return result;
    });
  }
  updateEditor(id: string, input: unknown, fromQuery = false): EditorDocument {
    const b = editorFields
      .partial()
      .extend({
        baseRevision: z.number().int().positive(),
        mutationId: z.uuid(),
        database: z.string().max(200).nullable().optional(),
        catalog: z.string().max(200).nullable().optional(),
        schema: z.string().max(200).nullable().optional(),
        queryId: z.uuid().nullable().optional(),
        queryRevision: z.number().int().nonnegative().nullable().optional(),
        boardSource: boardSqlSource.nullable().optional(),
        resultSetId: z.uuid().nullable().optional(),
        runId: z.uuid().nullable().optional(),
        dateRange: dateRangeSchema.nullable().optional(),
      })
      .parse(input);
    return this.once(`editor:${id}`, b.mutationId, b, () => {
      this.work.write([
        { kind: "editor", id },
        ...(b.queryId ? [{ kind: "query" as const, id: b.queryId }] : []),
      ]);
      const current = this.editor(id);
      if (current.revision !== b.baseRevision)
        throw problem(
          409,
          "Документ изменён. Сохраните свою копию или загрузите актуальный текст",
          "REVISION_CONFLICT",
        );
      const { baseRevision, mutationId, ...patch } = b;
      const merged: Record<string, unknown> = { ...current, ...patch };
      for (const key of Object.keys(merged))
        if (merged[key] === null) delete merged[key];
      const document = editorFields.parse(merged);
      if (current.projectPath && this.documents && !fromQuery) {
        if (document.queryId !== current.queryId || document.queryRevision !== current.queryRevision)
          throw problem(409, "Нельзя изменить привязку файла запроса.", "REVISION_CONFLICT");
        document.queryRevision = this.documents.updateQueryEditor(current, document);
      }
      this.db.query(
        "UPDATE editor_documents SET document=?2,revision=revision+1,updated_at=?3 WHERE id=?1",
        [id, {
          ...document,
          projectPath: current.projectPath && document.queryId
            ? this.documents?.queryPath(document.queryId) ?? current.projectPath
            : undefined,
        }, now()],
      );
      const result = this.editor(id);
      this.publish("editor.updated", id, result);
      return result;
    });
  }
  deleteEditor(id: string, input: unknown) {
    const b = z
      .object({
        baseRevision: z.number().int().positive(),
        mutationId: z.uuid(),
      })
      .parse(input);
    return this.once(`editor-delete:${id}`, b.mutationId, b, () => {
      this.work.write([{ kind: "editor", id }]);
      if (this.editor(id).revision !== b.baseRevision)
        throw problem(409, "Документ изменён", "REVISION_CONFLICT");
      this.db.query("DELETE FROM editor_documents WHERE id=?1", [id]);
      this.publish("editor.deleted", id, { id });
      return { ok: true };
    });
  }
  importEditors(input: unknown): EditorDocument[] {
    const b = z
      .object({
        migrationId: z.string().min(1).max(200),
        documents: z.array(z.record(z.string(), z.unknown())).max(200),
      })
      .parse(input);
    return this.atomic(() => {
      if (
        this.db.query("SELECT id FROM editor_imports WHERE id=?1", [
          b.migrationId,
        ]).rowCount
      )
        return this.editors();
      for (const raw of b.documents) {
        const existing =
          typeof raw.id === "string"
            ? this.db.query("SELECT id FROM editor_documents WHERE id=?1", [
                raw.id,
              ]).rowCount
            : 0;
        if (existing) continue;
        this.createEditor({
          ...raw,
          queryRevision: raw.queryRevision ?? raw.revision,
        });
      }
      this.db.query("INSERT INTO editor_imports(id) VALUES(?1)", [
        b.migrationId,
      ]);
      return this.editors();
    });
  }
  private trustPath(
    profile: Pick<
      AgentProfile,
      "id" | "command" | "provider" | "mcpSettings" | "allowClaudeHooks"
    >,
  ) {
    return join(
      this.trustDir,
      hash(
        JSON.stringify([
          resolve(this.context.projectRoot),
          resolve(this.context.dataDir),
          profile.id,
          profile.provider,
          profile.command,
          // A 0.28.0 trust record did not cover running Claude hooks.
          ...(profile.mcpSettings ? [profile.mcpSettings] : []),
          ...(profile.allowClaudeHooks ? ["allowClaudeHooks"] : []),
        ]),
      ),
    );
  }
  // Project trust belongs to this local installation, separate from both
  // the database and command trust. Retain only the most recent approval.
  private claudeProjectTrustPath() {
    return join(this.trustDir, hash(JSON.stringify([
      "claude-project-v1",
      resolve(this.context.projectRoot),
      resolve(this.context.dataDir),
    ])));
  }
  // Legacy trust files contain just the revision. Extra lines authorize
  // reading individual link destinations, never launching an agent.
  private claudeConsent() {
    try {
      const [revision, ...links] = readFileSync(this.claudeProjectTrustPath(), "utf8").split("\n");
      return { revision, links: new Set(links) };
    } catch {
      return { revision: "", links: new Set<string>() };
    }
  }
  claudeProjectTrust(consent = this.claudeConsent()): ClaudeProjectTrust {
    const root = resolve(this.context.projectRoot);
    const review = readClaudeProject(root, consent.links);
    const trusted = !!review.revision && consent.revision === review.revision;
    return { ...review, root, trusted };
  }
  private projectChanged(reason?: string) {
    return problem(
      409,
      reason || "Проверьте настройки проекта Claude и подтвердите их в профиле агента.",
      "AGENT_CLAUDE_PROJECT_CHANGED",
    );
  }
  assertClaudeProjectTrusted(profile: AgentProfile) {
    if (profile.provider !== "claude") return;
    if (!existsSync(this.trustPath(profile)))
      throw problem(403, "Подтвердите команду агента на этом компьютере", "AGENT_PROFILE_UNTRUSTED");
    const project = this.claudeProjectTrust();
    if (!profile.trusted || !project.trusted || project.revision !== profile.claudeProjectRevision)
      throw this.projectChanged(project.error);
    return project;
  }
  profile(id: string): AgentProfile {
    const r = this.db.query(profileRows + " WHERE p.id=?1", [id])
      .rows[0];
    if (!r) throw problem(404, "Профиль агента не найден");
    return this.profileRow(r);
  }
  private profileRow(r: Record<string, any>, review?: ClaudeProjectTrust): AgentProfile {
    const project = r.provider === "claude" ? review ?? this.claudeProjectTrust() : undefined;
    const profile = {
      id: r.id,
      name: r.name,
      provider: r.provider,
      command: this.box.decrypt(r.command_encrypted),
      ...(r.mcp_encrypted != null && {
        mcpSettings: normalizeMcpSettings(r.provider, JSON.parse(this.box.decrypt(r.mcp_encrypted))),
      }),
      ...(project && {
        claudeProjectRevision: project.revision,
        allowClaudeHooks: r.allow_claude_hooks === null || r.allow_claude_hooks === "1",
      }),
      createdAt: r.created_at,
      trusted: false,
    } as AgentProfile;
    profile.trusted = (!project || project.trusted) && existsSync(this.trustPath(profile));
    return profile;
  }
  profiles(): AgentProfile[] {
    const rows = this.db.query(profileRows + " ORDER BY p.created_at").rows;
    const review = rows.some(r => r.provider === "claude") ? this.claudeProjectTrust() : undefined;
    return rows.map((row) => this.profileRow(row, review));
  }
  private approveClaudeProject(profile: AgentProfile, reviewedRevision?: string) {
    const consent = this.claudeConsent();
    const preview = this.claudeProjectTrust(consent);
    if (preview.error || preview.revision !== profile.claudeProjectRevision ||
        (reviewedRevision !== undefined
          ? reviewedRevision !== preview.revision
          : preview.files.length > 0 || !!preview.links?.length))
      throw this.projectChanged(preview.error);
    if (preview.trusted) return preview.revision;

    const links = new Set(preview.links?.map(claudeLinkKey));
    let project = preview;
    if ([...links].some(key => !consent.links.has(key))) {
      // Only a matching, explicit approval may open these destinations.
      // Recheck the original view after reading to reject a stale dialog.
      project = this.claudeProjectTrust({ revision: "", links });
      const current = this.claudeProjectTrust(consent);
      if (current.revision !== preview.revision) throw this.projectChanged(current.error);
    }
    const pending = project.error || project.links?.some(link => !links.has(claudeLinkKey(link)));
    // A linked folder can reveal more links. Keep only the permission to
    // inspect paths already shown and request review of the new ones.
    mkdirSync(this.trustDir, { recursive: true, mode: 0o700 });
    writeFileSync(this.claudeProjectTrustPath(),
      [pending ? "" : project.revision, ...links].join("\n"), { mode: 0o600 });
    if (pending) throw this.projectChanged(project.error);
    return project.revision;
  }
  trustProfile(id: string, reviewedRevision?: string): AgentProfile {
    const p = this.profile(id);
    if (p.provider === "claude")
      p.claudeProjectRevision = this.approveClaudeProject(p, reviewedRevision);
    mkdirSync(this.trustDir, { recursive: true, mode: 0o700 });
    writeFileSync(this.trustPath(p), "Configured locally\n", { mode: 0o600 });
    this.publish("profiles.changed", id, {});
    return { ...p, trusted: true };
  }
  saveProfile(input: unknown, id?: string): AgentProfile {
    const b = profileFields.parse(input);
    return this.atomic(() => this.writeProfile(b, id));
  }
  private writeProfile(b: z.infer<typeof profileFields>, id?: string): AgentProfile {
    const previous = id ? this.profile(id) : undefined;
    if (
      previous &&
      !previous.trusted &&
      b.provider === "claude" &&
      b.allowClaudeHooks === undefined
    )
      throw problem(403, "Проверьте хуки Claude Code и подтвердите профиль перед сохранением.");
    const mcp = normalizeMcpSettings(b.provider, b.mcpSettings ?? previous?.mcpSettings);
    if (id) {
      if (
        previous?.provider !== b.provider &&
        this.db.query("SELECT id FROM agent_chats WHERE profile_id=?1", [id])
          .rowCount
      )
        throw problem(409, "Для другого провайдера создайте новый профиль");
      if (
        this.db.query(
          "SELECT t.id FROM agent_turns t JOIN agent_chats c ON c.id=t.chat_id WHERE c.profile_id=?1 AND t.status IN ('running','waiting')",
          [id],
        ).rowCount
      )
        throw problem(
          409,
          "Дождитесь завершения задачи перед изменением профиля",
        );
      this.db.query(
        "UPDATE agent_profiles SET name=?2,provider=?3,command_encrypted=?4 WHERE id=?1",
        [id, b.name, b.provider, this.box.encrypt(b.command)],
      );
    } else {
      id = randomUUID();
      this.db.query("INSERT INTO agent_profiles VALUES(?1,?2,?3,?4,?5)", [
        id,
        b.name,
        b.provider,
        this.box.encrypt(b.command),
        now(),
      ]);
    }
    if (mcp) {
      this.db.query(
        "INSERT INTO app_settings(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        [mcpSettingsKey(id), this.box.encrypt(JSON.stringify(mcp))],
      );
    } else if (previous?.mcpSettings) {
      this.db.query("DELETE FROM app_settings WHERE key=?1", [mcpSettingsKey(id)]);
    }
    if (b.provider === "claude" && b.allowClaudeHooks !== undefined) {
      this.db.query("INSERT OR REPLACE INTO app_settings(key,value) VALUES(?1,?2)", [
        claudeHooksKey(id),
        b.allowClaudeHooks ? "1" : "0",
      ]);
    } else if (previous && previous.provider !== b.provider) {
      this.db.query("DELETE FROM app_settings WHERE key=?1", [claudeHooksKey(id)]);
    }
    return this.trustProfile(id, b.claudeProjectRevision);
  }
  deleteProfile(id: string) {
    this.profile(id);
    if (
      this.db.query("SELECT id FROM agent_chats WHERE profile_id=?1", [id])
        .rowCount
    )
      throw problem(409, "Профиль используется в сохранённых чатах");
    return this.atomic(() => {
      this.db.query("DELETE FROM app_settings WHERE key IN (?1,?2)", [
        mcpSettingsKey(id),
        claudeHooksKey(id),
      ]);
      this.db.query("DELETE FROM agent_profiles WHERE id=?1", [id]);
      this.publish("profiles.changed", id, {});
      return { ok: true };
    });
  }
  chat(id: string): AgentChat {
    const r = this.db.query(chatRows + " WHERE c.id=?1", [id])
      .rows[0];
    if (!r) throw problem(404, "Чат не найден");
    return this.chatRow(r);
  }
  private chatRow(r: Record<string, any>): AgentChat {
    const settings = r.model_settings_json == null
      ? undefined
      : agentModelSettingsSchema.parse(JSON.parse(r.model_settings_json));
    return {
      id: r.id,
      title: r.title,
      profileId: r.profile_id,
      provider: r.provider,
      permissionMode: this.chatPermission(r.id, r.profile_id),
      ...(r.economical === "1"
        ? { modelSettings: { ...settings, economical: true } }
        : settings && { modelSettings: settings }),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }
  chats(): AgentChat[] {
    return this.db
      .query(chatRows + " ORDER BY c.updated_at DESC")
      .rows.map((row) => this.chatRow(row));
  }
  private setEconomical(id: string, enabled: boolean) {
    const key = "agent-economical:" + id;
    if (enabled)
      this.db.query("INSERT OR REPLACE INTO app_settings(key,value) VALUES(?1,'1')", [key]);
    else this.db.query("DELETE FROM app_settings WHERE key=?1", [key]);
  }
  // A copied project or a legacy auto-approval must never grant native access.
  // Keep the user's choice alongside the local profile trust record.
  private permissionPath(id: string, profileId: string) {
    return join(this.trustDir, hash(JSON.stringify([
      "chat-permissions-v1", resolve(this.context.projectRoot),
      resolve(this.context.dataDir), profileId, id,
    ])));
  }
  private chatPermission(id: string, profileId: string) {
    const path = this.permissionPath(id, profileId);
    if (!existsSync(path)) return "manual";
    try {
      return permissionMode.parse(readFileSync(path, "utf8"));
    } catch {
      return "manual";
    }
  }
  private setPermissionMode(id: string, profileId: string, mode: AgentChat["permissionMode"]) {
    if (mode === undefined) return;
    const path = this.permissionPath(id, profileId);
    if (mode === "manual" && !existsSync(path)) return;
    mkdirSync(this.trustDir, { recursive: true, mode: 0o700 });
    writeFileSync(path, mode, { mode: 0o600 });
  }
  createChat(input: unknown): AgentChat {
    const b = z
      .object({
        profileId: z.uuid(),
        title: z.string().trim().min(1).max(200).optional(),
        permissionMode: permissionMode.optional(),
        modelSettings: agentModelSettingsSchema.optional(),
      })
      .strict()
      .parse(input);
    const p = this.profile(b.profileId);
    const id = randomUUID(),
      time = now();
    return this.atomic(() => {
      this.db.query(
        "INSERT INTO agent_chats(id,title,profile_id,provider,created_at,updated_at,model_settings_json) VALUES(?1,?2,?3,?4,?5,?5,?6)",
        [
          id,
          b.title || "Новый чат",
          p.id,
          p.provider,
          time,
          b.modelSettings?.model || b.modelSettings?.reasoningEffort
            ? nativeSettings(b.modelSettings)
            : null,
        ],
      );
      if (b.modelSettings?.economical) this.setEconomical(id, true);
      this.setPermissionMode(id, p.id, b.permissionMode);
      const chat = this.chat(id);
      this.publish("chat.updated", id, chat);
      return chat;
    });
  }
  updateChat(id: string, input: unknown): AgentChat {
    const b = z
      .object({
        permissionMode: permissionMode.optional(),
        modelSettings: agentModelSettingsSchema.optional(),
      })
      .strict()
      .refine(value => value.modelSettings !== undefined || value.permissionMode !== undefined)
      .parse(input);
    const current = this.chat(id);
    if (
      this.db.query(
        "SELECT id FROM agent_turns WHERE chat_id=?1 AND status IN ('running','waiting')",
        [id],
      ).rowCount
    )
      throw problem(
        409,
        b.modelSettings !== undefined
          ? "Дождитесь завершения задачи перед изменением модели"
          : "Дождитесь завершения задачи перед изменением разрешений чата",
        "AGENT_BUSY",
      );
    return this.atomic(() => {
      // A default-only legacy chat has never changed its native settings.
      // Keep its compatible launch path even when its CLI cannot list models.
      const nextSettings =
        b.modelSettings === undefined
          ? current.modelSettings
          : current.provider === "codex" &&
              (current.modelSettings === undefined || (current.modelSettings.economical &&
                !current.modelSettings.model && !current.modelSettings.reasoningEffort)) &&
              !b.modelSettings.model && !b.modelSettings.economical &&
              !b.modelSettings.reasoningEffort
            ? undefined
            : b.modelSettings;
      // For a legacy Claude session an explicit {} asks the CLI to return
      // to profile defaults. Toggling helpers alone must preserve the session.
      const resetLegacyDefaults = current.provider === "claude" &&
        current.modelSettings === undefined && b.modelSettings !== undefined &&
        !b.modelSettings.economical;
      const settingsChanged = b.modelSettings !== undefined && (
        resetLegacyDefaults ||
        current.modelSettings?.model !== nextSettings?.model ||
        current.modelSettings?.reasoningEffort !== nextSettings?.reasoningEffort
      );
      const resetSession = current.provider === "claude" && settingsChanged;
      this.db.query(
        "UPDATE agent_chats SET updated_at=?2,model_settings_json=?3,native_session_reset=CASE WHEN ?4 AND native_session_id IS NOT NULL THEN 1 ELSE native_session_reset END,native_session_id=CASE WHEN ?4 THEN NULL ELSE native_session_id END WHERE id=?1",
        [
          id,
          now(),
          nativeSettings(nextSettings),
          resetSession,
        ],
      );
      if (nextSettings?.economical !== current.modelSettings?.economical)
        this.setEconomical(id, !!nextSettings?.economical);
      this.setPermissionMode(id, current.profileId, b.permissionMode);
      if (settingsChanged) this.clearContextUsage(id);
      const chat = this.chat(id);
      this.publish("chat.updated", id, chat);
      return chat;
    });
  }
  turn(id: string): AgentTurn {
    const r = this.db.query("SELECT * FROM agent_turns WHERE id=?1", [id])
      .rows[0];
    if (!r) throw problem(404, "Задача не найдена");
    return this.turnRow(r);
  }
  private turnRow(r: Record<string, any>): AgentTurn {
    const { executionUsage, ...context } = JSON.parse(r.context_json);
    return {
      ...(executionUsage && { usage: executionUsage }),
      id: r.id,
      chatId: r.chat_id,
      status: r.status,
      context,
      error: r.error || undefined,
      createdAt: r.created_at,
      finishedAt: r.finished_at || undefined,
    };
  }
  activeTurns(): AgentTurn[] {
    return this.db
      .query(
        "SELECT * FROM agent_turns WHERE status IN ('running','waiting') ORDER BY rowid",
      )
      .rows.map((row) => this.turnRow(row));
  }
  activeTurn(chatId?: string): AgentTurn | null {
    const row = this.db.query(
      "SELECT * FROM agent_turns WHERE status IN ('running','waiting')" +
        (chatId === undefined ? "" : " AND chat_id=?1") +
        " ORDER BY rowid LIMIT 1",
      chatId === undefined ? [] : [chatId],
    ).rows[0];
    return row ? this.turnRow(row) : null;
  }
  message(
    chatId: string,
    turnId: string | undefined,
    role: AgentMessage["role"],
    content: string,
    details?: Record<string, unknown>,
  ): AgentMessage {
    const msg = {
      id: randomUUID(),
      chatId,
      turnId,
      role,
      content,
      details,
      createdAt: now(),
    };
    const widget = details?.widget;
    if (role === "assistant" && widget && typeof widget === "object" && "resultSetId" in widget)
      ensureWidgetPins(this.db);
    this.db.query("INSERT INTO agent_messages VALUES(?1,?2,?3,?4,?5,?6,?7)", [
      msg.id,
      chatId,
      turnId,
      role,
      content,
      details ? JSON.stringify(details) : null,
      msg.createdAt,
    ]);
    this.db.query("UPDATE agent_chats SET updated_at=?2 WHERE id=?1", [
      chatId,
      msg.createdAt,
    ]);
    this.publish("agent.event", chatId, msg);
    return msg;
  }
  // Append-only journal, plus a pointer in the same transaction. Geometric
  // checkpoints bound total SQLite rewrites to a multiple of the final length.
  appendAssistant(message: AgentMessage, text: string, checkpoint: boolean) {
    const offset = message.content.length;
    const content = message.content + text;
    this.atomic(() => {
      if (text) {
        const delta: AgentTextDelta = { id: message.id, chatId: message.chatId, offset, text };
        const { id } = this.publish("agent.delta", message.id, delta);
        if (!checkpoint)
          this.db.query(
            "UPDATE agent_messages SET details_json=json_object('streamStart',CAST(?2 AS INTEGER)) WHERE id=?1 AND details_json IS NULL",
            [message.id, id],
          );
      }
      if (checkpoint)
        this.db.query("UPDATE agent_messages SET content=?2,details_json=NULL WHERE id=?1",
          [message.id, content]);
    });
    return { ...message, content };
  }

  private messageRow(row: Record<string, any>): AgentMessage {
    const message: AgentMessage = {
      id: row.id,
      chatId: row.chat_id,
      turnId: row.turn_id || undefined,
      role: row.role,
      content: row.content,
      details: row.details_json ? JSON.parse(row.details_json) : undefined,
      createdAt: row.created_at,
    };
    const start = message.details?.streamStart;
    if (message.role === "assistant" && typeof start === "number") {
      for (const event of this.db.sqlite.prepare(
        "SELECT payload FROM project_events WHERE type='agent.delta' AND entity_id=? AND id>=? ORDER BY id",
      ).iterate(message.id, start)) {
        const delta: AgentTextDelta = JSON.parse(String(event.payload));
        const next = appendAgentText(message.content, delta);
        if (next === undefined || delta.id !== message.id || delta.chatId !== message.chatId)
          throw problem(500, "Журнал ответа агента неполон. Проверьте проект.");
        message.content = next;
      }
      message.details = undefined;
    }
    return message;
  }

  recoverAssistantStreams() {
    for (const row of this.db.query(
      "SELECT * FROM agent_messages WHERE role='assistant' AND details_json IS NOT NULL AND json_type(details_json,'$.streamStart') IN ('integer','real')",
    ).rows) {
      const message = this.messageRow(row);
      this.db.query("UPDATE agent_messages SET content=?2,details_json=NULL WHERE id=?1",
        [message.id, message.content]);
    }
  }

  *recentMessages(chatId: string, imagesOnly = false) {
    const filter = imagesOnly ? "role='user' AND json_type(details_json,'$.images')='array'"
      : "role IN ('user','assistant','question')";
    for (const row of this.db.sqlite.prepare(
      `SELECT * FROM agent_messages WHERE chat_id=? AND ${filter} ORDER BY rowid DESC`,
    ).iterate(chatId)) yield this.messageRow(row);
  }

  turnActions(chatId: string, turnId: string) {
    return this.db.query(
      "SELECT * FROM agent_messages WHERE chat_id=?1 AND turn_id=?2 AND role='action' ORDER BY rowid",
      [chatId, turnId],
    ).rows.map(row => this.messageRow(row));
  }

  conversation(id: string, page?: { before?: number }): AgentConversation {
    const chat = this.chat(id);
    if (!page) {
      const messages = this.db
        .query("SELECT * FROM agent_messages WHERE chat_id=?1 ORDER BY rowid", [id])
        .rows.map((row) => this.messageRow(row));
      const turns = this.db
        .query("SELECT * FROM agent_turns WHERE chat_id=?1 ORDER BY rowid", [id])
        .rows.map((row) => this.turnRow(row));
      return { chat, messages, turns };
    }
    // Never cut a running turn in half: questions, approvals and replies must
    // be present together. The public unpaged API remains backwards compatible.
    const rows = this.db.query(
      "SELECT rowid AS boundary,* FROM agent_turns WHERE chat_id=?1 AND rowid<?2 ORDER BY rowid DESC LIMIT 13",
      [id, page.before ?? Number.MAX_SAFE_INTEGER],
    ).rows;
    const earlierThan = rows.length > 12 ? rows[11].boundary as number : undefined;
    const turns = rows.slice(0, 12).reverse().map((row) => this.turnRow(row));
    // Keep the latest turn intact for the subagent panel. Older actions are
    // immutable, and their grouped counters can be cached without tool data.
    const eager: string[] = [];
    for (const turn of turns) {
      if ((!page.before && turn === turns.at(-1)) || turn.status === "running" || turn.status === "waiting") {
        eager.push(turn.id);
        continue;
      }
      let summary = this.activity.get(turn.id);
      if (!summary) {
        const actions = this.turnActions(id, turn.id);
        const items = activityItems(actions, turn);
        const subagentCount = new Set(actions.map(({ details }) =>
          details?.subagent?.id || codexActivitySubagent(details)?.id,
        ).filter(Boolean)).size;
        summary = {
          count: items.length,
          hasFailures: items.some(item => item.state === "failed"),
          ...(subagentCount && { subagentCount }),
        };
        if (this.activity.size >= 128) this.activity.delete(this.activity.keys().next().value!);
        this.activity.set(turn.id, summary);
      }
      turn.activitySummary = summary;
    }
    const messages = this.db.query(
      `SELECT * FROM agent_messages WHERE chat_id=?1 AND
        ((turn_id IN (SELECT value FROM json_each(?2)) AND
          (role!='action' OR turn_id IN (SELECT value FROM json_each(?3))))
          ${page.before ? "" : " OR turn_id IS NULL"}) ORDER BY rowid`,
      [id, turns.map((turn) => turn.id), eager],
    ).rows.map((row) => this.messageRow(row));
    return { chat, messages, turns, earlierThan };
  }
  *contextHistory(
    chatId: string,
    sessionKey: string,
  ): Generator<AgentContextSnapshot> {
    const records = this.db.sqlite
      .prepare(
        `SELECT json_extract(details_json,'$.contextUsage') AS usage,
              json_extract(details_json,'$.contextCheckpoint.sessionKey') AS session
       FROM agent_messages WHERE chat_id=? AND role='user'
       AND json_type(details_json,'$.contextUsage') IS NOT NULL ORDER BY rowid DESC`,
      )
      .iterate(chatId);
    for (const row of records) {
      if (!row.usage || (row.session && row.session !== sessionKey)) break;
      yield JSON.parse(String(row.usage));
    }
  }
  setContextUsage(
    chatId: string,
    turnId: string,
    snapshot: AgentContextSnapshot,
    checkpoint?: Record<string, unknown>,
  ) {
    this.atomic(() => {
      const root = this.db.query(
        "SELECT id,details_json FROM agent_messages WHERE chat_id=?1 AND turn_id=?2 AND role='user' AND json_extract(details_json,'$.steer') IS NULL ORDER BY rowid LIMIT 1",
        [chatId, turnId],
      ).rows[0];
      if (!root) return;
      this.writeContextUsage(
        chatId,
        root.id,
        root.details_json,
        snapshot,
        checkpoint,
      );
    });
  }
  clearContextUsage(chatId: string) {
    this.atomic(() => {
      const roots = this.db.query(
        "SELECT id,details_json FROM agent_messages WHERE chat_id=?1 AND json_type(details_json,'$.contextUsage')='object' ORDER BY rowid",
        [chatId],
      ).rows;
      for (const root of roots)
        this.writeContextUsage(chatId, root.id, root.details_json, null);
    });
  }
  private writeContextUsage(
    chatId: string,
    messageId: string,
    detailsJson: string | null,
    contextUsage: AgentContextSnapshot | null,
    checkpoint?: Record<string, unknown>,
  ) {
    const details = detailsJson ? JSON.parse(detailsJson) : {};
    this.db.query("UPDATE agent_messages SET details_json=?2 WHERE id=?1", [
      messageId,
      JSON.stringify({
        ...details,
        ...(checkpoint ? { contextCheckpoint: checkpoint } : {}),
        contextUsage,
      }),
    ]);
    const update: AgentContextUpdate = { chatId, messageId, contextUsage };
    this.publish("agent.context.updated", chatId, update);
  }
}
