import { LOCAL_DUCKDB_ID } from "../../shared/local-duckdb.js";
import { MAX_PROJECT_FILE_BYTES, MAX_SQL_FILE_CHARACTERS } from "../../shared/project-files.js";
import { formatSql } from "../../shared/sql-format/index.js";
import { resolveSqlFormat, type SqlFormatLayers } from "../../shared/sql-format/preferences.js";
import type { Engine } from "../../shared/types.js";
import type { ProjectStore } from "../project-store.js";
import { readProjectSettings } from "../shared-settings.js";

function connectionEngine(store: ProjectStore, connectionId: unknown): Engine | undefined {
  if (connectionId === LOCAL_DUCKDB_ID) return "duckdb";
  if (typeof connectionId !== "string" || !connectionId) return;
  return store.db.query("SELECT engine FROM connections WHERE id=?1", [connectionId]).rows[0]?.engine;
}

// Keep the formatter outside the storage and execution paths. An agent may
// intentionally save unfinished SQL, or use syntax the parser doesn't know.
function formatted(store: ProjectStore, sql: string, engine: Engine | undefined, personal?: SqlFormatLayers) {
  if (sql.length > MAX_SQL_FILE_CHARACTERS || !sql.trim() || Buffer.byteLength(sql) > MAX_PROJECT_FILE_BYTES)
    return sql;
  // A turn may have started before a branch switch or a change to .mir.
  const layers = readProjectSettings(store.context).settings?.sqlFormat ?? personal;
  const options = resolveSqlFormat(layers?.general, engine && layers?.[engine]);
  if (options.disabled) return sql;
  try {
    // Unbound files use standard SQL with General settings only.
    const result = formatSql(sql, engine ?? "jdbc", options);
    if (!result.trim() || result.length > MAX_SQL_FILE_CHARACTERS || Buffer.byteLength(result) > MAX_PROJECT_FILE_BYTES)
      return sql;
    return result;
  } catch {
    return sql;
  }
}

export function agentSqlFields(
  store: ProjectStore,
  fields: Record<string, unknown>,
  layers?: SqlFormatLayers,
  editorId?: string,
) {
  if (typeof fields.sql !== "string") return fields;
  // createQueryEditor binds an empty connection to the local DuckDB instance.
  const connectionId = !editorId && fields.connectionId === ""
    ? LOCAL_DUCKDB_ID
    : fields.connectionId ?? (editorId ? store.editor(editorId).connectionId : undefined);
  return { ...fields, sql: formatted(store, fields.sql, connectionEngine(store, connectionId), layers) };
}

export function agentSqlFile(
  store: ProjectStore,
  path: string,
  content: string,
  layers?: SqlFormatLayers,
  dialect?: Engine,
) {
  const ref = store.documents?.lookup(path);
  if (ref?.kind === "query") {
    const connectionId = store.db.query(
      "SELECT json_extract(source,'$.connectionId') AS connectionId FROM queries WHERE id=?1",
      [ref.id],
    ).rows[0]?.connectionId;
    dialect = connectionEngine(store, connectionId);
  }
  return formatted(store, content, dialect, layers);
}
