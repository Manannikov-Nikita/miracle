import { EventEmitter } from "node:events";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";
import type { Database } from "./db.js";
import type { BoardDocument, QuerySource } from "../shared/types.js";
import type { SecretBox } from "./secrets.js";
import { dateRangeSchema } from "./validation.js";
import { EntityWork } from "./agents/entity-work.js";
import type {
  AgentContextSnapshot,
  AgentContextUpdate,
} from "../shared/agent-context.js";
import type {
  AgentChat,
  AgentConversation,
  AgentMessage,
  AgentProfile,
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
  })
  .strict();
export const editorFields = z.object({
  name: z.string().trim().min(1).max(200),
  sql: z.string().max(1000000),
  connectionId: z.union([z.uuid(), z.literal("")]),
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
});

const editorRows = `SELECT e.*, p.path AS project_path FROM editor_documents e
  LEFT JOIN project_documents p ON p.id=json_extract(e.document,'$.queryId')
  AND json_type(e.document,'$.projectPath')='text'`;

export class ProjectStore {
  documents?: import("./project-documents.js").ProjectDocuments;
  readonly events = new EventEmitter();
  readonly work = new EntityWork(this);
  private readonly trustDir: string;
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
  since(after: number, limit = 500): ProjectEvent[] {
    return this.db
      .query("SELECT * FROM project_events WHERE id>?1 ORDER BY id LIMIT ?2", [
        after,
        limit,
      ])
      .rows.map((r) => {
        const data = JSON.parse(r.payload);
        if (r.type === "board.updated" && data?.document)
          data.document = this.readBoardDocument(data.document);
        return {
          id: Number(r.id),
          type: r.type,
          entityId: r.entity_id || undefined,
          data,
        };
      });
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
    profile: Pick<AgentProfile, "id" | "command" | "provider">,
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
        ]),
      ),
    );
  }
  profile(id: string): AgentProfile {
    const r = this.db.query("SELECT * FROM agent_profiles WHERE id=?1", [id])
      .rows[0];
    if (!r) throw problem(404, "Профиль агента не найден");
    return this.profileRow(r);
  }
  private profileRow(r: Record<string, any>): AgentProfile {
    const profile = {
      id: r.id,
      name: r.name,
      provider: r.provider,
      command: this.box.decrypt(r.command_encrypted),
      createdAt: r.created_at,
      trusted: false,
    } as AgentProfile;
    profile.trusted = existsSync(this.trustPath(profile));
    return profile;
  }
  profiles(): AgentProfile[] {
    return this.db
      .query("SELECT * FROM agent_profiles ORDER BY created_at")
      .rows.map((row) => this.profileRow(row));
  }
  trustProfile(id: string): AgentProfile {
    const p = this.profile(id);
    mkdirSync(this.trustDir, { recursive: true, mode: 0o700 });
    writeFileSync(this.trustPath(p), "Configured locally\n", { mode: 0o600 });
    this.publish("profiles.changed", id, {});
    return { ...p, trusted: true };
  }
  saveProfile(input: unknown, id?: string): AgentProfile {
    const b = profileFields.parse(input);
    if (id) {
      const previous = this.profile(id);
      if (
        previous.provider !== b.provider &&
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
    return this.trustProfile(id);
  }
  deleteProfile(id: string) {
    this.profile(id);
    if (
      this.db.query("SELECT id FROM agent_chats WHERE profile_id=?1", [id])
        .rowCount
    )
      throw problem(409, "Профиль используется в сохранённых чатах");
    this.db.query("DELETE FROM agent_profiles WHERE id=?1", [id]);
    this.publish("profiles.changed", id, {});
    return { ok: true };
  }
  chat(id: string): AgentChat {
    const r = this.db.query("SELECT * FROM agent_chats WHERE id=?1", [id])
      .rows[0];
    if (!r) throw problem(404, "Чат не найден");
    return this.chatRow(r);
  }
  private chatRow(r: Record<string, any>): AgentChat {
    return {
      id: r.id,
      title: r.title,
      profileId: r.profile_id,
      provider: r.provider,
      autoApprove: Boolean(r.auto_approve),
      ...(r.model_settings_json !== null && r.model_settings_json !== undefined
        ? {
            modelSettings: agentModelSettingsSchema.parse(
              JSON.parse(r.model_settings_json),
            ),
          }
        : {}),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }
  chats(): AgentChat[] {
    return this.db
      .query("SELECT * FROM agent_chats ORDER BY updated_at DESC")
      .rows.map((row) => this.chatRow(row));
  }
  createChat(input: unknown): AgentChat {
    const b = z
      .object({
        profileId: z.uuid(),
        title: z.string().trim().min(1).max(200).optional(),
        autoApprove: z.boolean().default(false),
        modelSettings: agentModelSettingsSchema.optional(),
      })
      .parse(input);
    const p = this.profile(b.profileId);
    const id = randomUUID(),
      time = now();
    this.db.query(
      "INSERT INTO agent_chats(id,title,profile_id,provider,created_at,updated_at,auto_approve,model_settings_json) VALUES(?1,?2,?3,?4,?5,?5,?6,?7)",
      [
        id,
        b.title || "Новый чат",
        p.id,
        p.provider,
        time,
        b.autoApprove,
        b.modelSettings?.model || b.modelSettings?.reasoningEffort
          ? JSON.stringify(b.modelSettings)
          : null,
      ],
    );
    const chat = this.chat(id);
    this.publish("chat.updated", id, chat);
    return chat;
  }
  updateChat(id: string, input: unknown): AgentChat {
    const b = z
      .object({
        autoApprove: z.boolean().optional(),
        modelSettings: agentModelSettingsSchema.optional(),
      })
      .strict()
      .refine(
        (value) =>
          value.autoApprove !== undefined || value.modelSettings !== undefined,
      )
      .parse(input);
    const current = this.chat(id);
    if (
      b.modelSettings !== undefined &&
      this.db.query(
        "SELECT id FROM agent_turns WHERE chat_id=?1 AND status IN ('running','waiting')",
        [id],
      ).rowCount
    )
      throw problem(
        409,
        "Дождитесь завершения задачи перед изменением модели",
        "AGENT_BUSY",
      );
    return this.atomic(() => {
      // A default-only legacy chat has never changed its native settings.
      // Keep its compatible launch path even when its CLI cannot list models.
      const nextSettings =
        b.modelSettings === undefined
          ? current.modelSettings
          : current.provider === "codex" &&
              current.modelSettings === undefined &&
              !b.modelSettings.model &&
              !b.modelSettings.reasoningEffort
            ? undefined
            : b.modelSettings;
      const settingsChanged =
        b.modelSettings !== undefined &&
        JSON.stringify(current.modelSettings) !== JSON.stringify(nextSettings);
      const resetSession = current.provider === "claude" && settingsChanged;
      this.db.query(
        "UPDATE agent_chats SET auto_approve=?2,updated_at=?3,model_settings_json=?4,native_session_reset=CASE WHEN ?5 AND native_session_id IS NOT NULL THEN 1 ELSE native_session_reset END,native_session_id=CASE WHEN ?5 THEN NULL ELSE native_session_id END WHERE id=?1",
        [
          id,
          b.autoApprove ?? current.autoApprove ?? false,
          now(),
          nextSettings === undefined ? null : JSON.stringify(nextSettings),
          resetSession,
        ],
      );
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
    return {
      id: r.id,
      chatId: r.chat_id,
      status: r.status,
      context: JSON.parse(r.context_json),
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
  conversation(id: string): AgentConversation {
    const chat = this.chat(id);
    const messages = this.db
      .query("SELECT * FROM agent_messages WHERE chat_id=?1 ORDER BY rowid", [
        id,
      ])
      .rows.map((r) => ({
        id: r.id,
        chatId: r.chat_id,
        turnId: r.turn_id || undefined,
        role: r.role,
        content: r.content,
        details: r.details_json ? JSON.parse(r.details_json) : undefined,
        createdAt: r.created_at,
      }));
    const turns = this.db
      .query("SELECT * FROM agent_turns WHERE chat_id=?1 ORDER BY rowid", [id])
      .rows.map((row) => this.turnRow(row));
    return { chat, messages, turns };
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
