import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { mkdirSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import {
  agentImagesSchema,
  boardImagesSchema,
  agentQueryRunsSchema,
  projectSchema,
  workspace11Schema,
  workspace12Schema,
  workspace13Schema,
  projectDocumentSchema,
  agentModelSettingsMigration,
} from "./project-schema.js";
const timestamp = "(strftime('%Y-%m-%dT%H:%M:%fZ','now'))";
export const WORKSPACE_SCHEMA_VERSION = 13;
// Schema 9 shipped exclusively in 0.12.0-beta.1 with an incompatible layout.
export const isSupportedWorkspaceSchema = (version: number) =>
  Number.isInteger(version) &&
  version >= 1 &&
  version <= WORKSPACE_SCHEMA_VERSION &&
  version !== 9;
const jsonFields = new Set(["source", "document", "columns", "rows", "batch"]);
/** One prepared-statement connection owns the workspace until close. */
export class Database {
  readonly sqlite: DatabaseSync;
  readonly path: string;
  private closed = false;
  private commitEffects?: Set<() => void>;

  get transactionId(): object | undefined {
    return this.commitEffects;
  }

  afterCommit(effect: () => void) {
    if (this.commitEffects) this.commitEffects.add(effect);
    else effect();
  }
  constructor(readonly dataDir: string) {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    this.path = join(dataDir, "miracle.sqlite");
    this.sqlite = new DatabaseSync(this.path);
    try {
      this.sqlite.exec(
        "PRAGMA busy_timeout=0; PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT;",
      );
      if (
        Number(
          this.sqlite.prepare("PRAGMA user_version").get()!.user_version,
        ) === 9
      )
        throw new Error(
          "Unsupported workspace schema 9 from Miracle 0.12.0-beta.1",
        );
      this.sqlite.exec(
        "PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;",
      );
      // In WAL mode, retaining this exclusive connection also retains the WAL lock.
      this.sqlite.exec("BEGIN EXCLUSIVE; COMMIT;");
      chmodSync(this.path, 0o600);
    } catch (error) {
      this.sqlite.close();
      if ((error as Error).message.includes("locked"))
        throw new Error(
          "A Miracle server is already running for this workspace; stop it first",
          { cause: error },
        );
      throw error;
    }
  }
  query(
    sql: string,
    parameters: unknown[] = [],
  ): { rows: any[]; rowCount: number } {
    const statement = this.sqlite.prepare(sql);
    const values = parameters.map((value): SQLInputValue =>
      value === undefined || value === null
        ? null
        : typeof value === "object" && !(value instanceof Uint8Array)
          ? JSON.stringify(value)
          : typeof value === "boolean"
            ? Number(value)
            : (value as SQLInputValue),
    );
    // SQLite numbered parameters are named bindings, with explicit ?1… numbering.
    const bindings = Object.fromEntries(
      values.map((value, index) => [String(index + 1), value]),
    );
    if (statement.columns().length) {
      const rows = statement.all(bindings).map((row) => {
        const decoded: Record<string, unknown> = { ...row };
        for (const field of jsonFields)
          if (typeof decoded[field] === "string")
            decoded[field] = JSON.parse(decoded[field] as string);
        return decoded;
      });
      return { rows, rowCount: rows.length };
    }
    return { rows: [], rowCount: Number(statement.run(bindings).changes) };
  }
  transaction<T>(fn: () => T): T {
    this.sqlite.exec("BEGIN IMMEDIATE");
    const effects = new Set<() => void>();
    this.commitEffects = effects;
    let value: T;
    try {
      value = fn();
      this.sqlite.exec("COMMIT");
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    } finally {
      this.commitEffects = undefined;
    }
    for (const effect of effects) effect();
    return value;
  }
  close() {
    if (!this.closed) {
      this.closed = true;
      this.sqlite.close();
    }
  }
}
export function validateDocumentSchema(db: Database, version = WORKSPACE_SCHEMA_VERSION) {
  if (version >= 13)
    db.sqlite.prepare("SELECT jdbc_options_encrypted FROM connections LIMIT 0");
  if (version >= 11) {
    db.sqlite.prepare("SELECT path,result_set_id FROM markdown_result_refs LIMIT 0");
    db.sqlite.prepare("SELECT connection_id,page_key,saved_at,payload FROM connection_metadata_pages LIMIT 0");
  }
  // A declared current version must include its native document bindings.
  db.sqlite.prepare(
    "SELECT id,kind,title,path,previous_path,checksum,raw_text,source_hash,pending FROM project_documents LIMIT 0",
  );
}
/** Optional accelerators. Older workspaces need no data rewrite or schema bump. */
export function ensureAgentIndexes(db: Database) {
  db.sqlite.exec(`
    CREATE INDEX IF NOT EXISTS agent_widget_snapshot ON agent_messages(json_extract(details_json,'$.widget.resultSetId'))
      WHERE role='assistant' AND json_extract(details_json,'$.widget.resultSetId') IS NOT NULL;
    CREATE INDEX IF NOT EXISTS agent_steer_request ON agent_messages(json_extract(details_json,'$.steer.requestId'))
      WHERE json_extract(details_json,'$.steer.requestId') IS NOT NULL;
    CREATE INDEX IF NOT EXISTS agent_sending ON agent_messages(chat_id)
      WHERE json_extract(details_json,'$.steer.status')='sending';
    CREATE INDEX IF NOT EXISTS agent_questions ON agent_messages(chat_id)
      WHERE role='question' AND json_extract(details_json,'$.question.status')='pending';
    CREATE INDEX IF NOT EXISTS agent_partial_messages ON agent_messages(chat_id)
      WHERE role='assistant' AND details_json IS NOT NULL;
    CREATE INDEX IF NOT EXISTS agent_delta_events ON project_events(entity_id,id)
      WHERE type='agent.delta';
    CREATE INDEX IF NOT EXISTS agent_message_order ON agent_messages(chat_id);
    CREATE INDEX IF NOT EXISTS agent_turn_order ON agent_turns(chat_id);
    CREATE INDEX IF NOT EXISTS agent_message_turn ON agent_messages(turn_id);
  `);
}
export function migrate(db: Database, initialize?: () => void) {
  const version = Number(
    db.sqlite.prepare("PRAGMA user_version").get()!.user_version,
  );
  if (version === 9)
    throw new Error(
      "Unsupported workspace schema 9 from Miracle 0.12.0-beta.1",
    );
  if (version > WORKSPACE_SCHEMA_VERSION)
    throw new Error("Workspace schema is newer than this version of Miracle");
  if (version === WORKSPACE_SCHEMA_VERSION) return validateDocumentSchema(db);
  if (version >= 10) {
    validateDocumentSchema(db, version);
    db.transaction(() => {
      if (version === 10) db.sqlite.exec(workspace11Schema);
      if (version < 12) db.sqlite.exec(workspace12Schema);
      db.sqlite.exec(workspace13Schema);
    });
    return;
  }
  if (version >= 4 && version <= 8) {
    db.transaction(() => {
      if (version === 4)
        db.sqlite.exec(`
        ALTER TABLE agent_chats ADD COLUMN auto_approve INTEGER NOT NULL DEFAULT 0 CHECK(auto_approve IN (0,1));
        ${agentImagesSchema}
      `);
      if (version < 6) db.sqlite.exec(agentQueryRunsSchema);
      if (version < 7) db.sqlite.exec(agentModelSettingsMigration);
      db.sqlite.exec(
        `${boardImagesSchema} ${projectDocumentSchema} ${workspace11Schema} ${workspace12Schema} ${workspace13Schema}`,
      );
    });
    return;
  }
  if (version >= 1 && version <= 3) {
    db.transaction(() => {
      if (version === 1)
        db.sqlite.exec(
          "ALTER TABLE query_runs ADD COLUMN batch TEXT CHECK(batch IS NULL OR json_valid(batch));",
        );
      if (version < 3)
        db.sqlite.exec(
          "ALTER TABLE connections ADD COLUMN trino_options_encrypted TEXT;",
        );
      db.sqlite.exec(projectSchema);
    });
    return;
  }
  if (!initialize)
    throw new Error("Incomplete workspace schema; restore a complete backup");
  db.transaction(() => {
    db.sqlite.exec(`
 CREATE TABLE app_settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
 CREATE TABLE connections(id TEXT PRIMARY KEY,name TEXT NOT NULL,engine TEXT NOT NULL,url TEXT NOT NULL,username TEXT NOT NULL,password_encrypted TEXT NOT NULL,database_name TEXT,catalog TEXT,schema_name TEXT,clickhouse_options_encrypted TEXT,trino_options_encrypted TEXT,created_at TEXT NOT NULL DEFAULT ${timestamp});
 CREATE TABLE queries(id TEXT PRIMARY KEY,name TEXT NOT NULL,source TEXT NOT NULL CHECK(json_valid(source)),revision INTEGER NOT NULL DEFAULT 1,updated_at TEXT NOT NULL DEFAULT ${timestamp});
 CREATE TABLE query_runs(id TEXT PRIMARY KEY,status TEXT NOT NULL,source TEXT NOT NULL CHECK(json_valid(source)),result_set_id TEXT,error TEXT,started_at TEXT NOT NULL DEFAULT ${timestamp},finished_at TEXT,row_count INTEGER,elapsed_ms INTEGER,batch TEXT CHECK(batch IS NULL OR json_valid(batch)));
 CREATE TABLE result_sets(id TEXT PRIMARY KEY,columns TEXT NOT NULL CHECK(json_valid(columns)),row_count INTEGER NOT NULL,byte_count INTEGER NOT NULL,source TEXT NOT NULL CHECK(json_valid(source)),created_at TEXT NOT NULL DEFAULT ${timestamp});
 CREATE TABLE result_chunks(result_set_id TEXT NOT NULL REFERENCES result_sets(id) ON DELETE CASCADE,chunk_index INTEGER NOT NULL,rows TEXT NOT NULL CHECK(json_valid(rows)),PRIMARY KEY(result_set_id,chunk_index));
 CREATE TABLE boards(id TEXT PRIMARY KEY,name TEXT NOT NULL,revision INTEGER NOT NULL DEFAULT 1,document TEXT NOT NULL CHECK(json_valid(document)),updated_at TEXT NOT NULL DEFAULT ${timestamp});
 CREATE TABLE board_result_refs(board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,result_set_id TEXT NOT NULL REFERENCES result_sets(id) ON DELETE RESTRICT,PRIMARY KEY(board_id,result_set_id));
 CREATE INDEX runs_status ON query_runs(status); CREATE INDEX runs_started ON query_runs(started_at); CREATE INDEX refs_result ON board_result_refs(result_set_id);
 PRAGMA user_version=3;
 `);
    db.sqlite.exec(projectSchema);
    // Only a newly initialized workspace opts in. Existing projects and
    // completed setups both have no pending flag.
    db.query(
      "INSERT INTO app_settings(key,value) VALUES('workspace_id',?1),('onboarding-pending','1')",
      [randomUUID()],
    );
    initialize();
  });
}
/** Used for both scheduled retention and manual snapshot cleanup. */
export const snapshotKind = `CASE
  WHEN EXISTS (SELECT 1 FROM board_result_refs WHERE result_set_id = result_sets.id)
    OR EXISTS (SELECT 1 FROM markdown_result_refs WHERE result_set_id = result_sets.id)
    OR result_sets.id IN (
      SELECT json_extract(details_json,'$.widget.resultSetId') FROM agent_messages
      WHERE role='assistant' AND json_extract(details_json,'$.widget.resultSetId') IS NOT NULL)
    THEN 'pinned'
  WHEN result_sets.id IN (SELECT result_set_id FROM query_runs
                          WHERE status IN ('running','cancelling','paused'))
    THEN 'active'
  ELSE 'temporary' END`;

export function retention(db: Database) {
  db.transaction(() => {
    db.query(
      `DELETE FROM result_sets WHERE created_at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-24 hours')
       AND ${snapshotKind} = 'temporary'`,
    );
    db.query(
      "DELETE FROM query_runs WHERE started_at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-30 days') AND status NOT IN ('running','cancelling','paused')",
    );
  });
}
