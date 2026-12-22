import type { Database } from "../db.js";

// 0.25.3 only recognizes board and Markdown references when cleaning temporary
// snapshots. This absolute key cannot be a relative project path. Nothing is
// written to disk or listed in the explorer, and each message owns one pin.
const prefix = "/agent-widget/";
const snapshot = "json_extract(details_json,'$.widget.resultSetId')";
const newSnapshot = "json_extract(NEW.details_json,'$.widget.resultSetId')";

/** Install only for projects using SQL widgets. Keep message and pin changes
 * in the same SQLite statement, including updates and deletions after rollback.
 * The existing result_set_id foreign key rejects dangling references. */
export function ensureWidgetPins(db: Database) {
  db.sqlite.exec(`
    CREATE TRIGGER IF NOT EXISTS agent_widget_pin AFTER INSERT ON agent_messages
    WHEN NEW.role='assistant' AND ${newSnapshot} IS NOT NULL
    BEGIN
      INSERT INTO markdown_result_refs(path,result_set_id)
        VALUES('${prefix}'||NEW.id,${newSnapshot});
    END;
    CREATE TRIGGER IF NOT EXISTS agent_widget_unpin AFTER DELETE ON agent_messages
    WHEN OLD.role='assistant' AND OLD.details_json IS NOT NULL
    BEGIN
      DELETE FROM markdown_result_refs WHERE path='${prefix}'||OLD.id;
    END;
    CREATE TRIGGER IF NOT EXISTS agent_widget_repin AFTER UPDATE OF role,details_json ON agent_messages
    WHEN (OLD.role='assistant' AND json_extract(OLD.details_json,'$.widget.resultSetId') IS NOT NULL)
      OR (NEW.role='assistant' AND ${newSnapshot} IS NOT NULL)
    BEGIN
      DELETE FROM markdown_result_refs WHERE path='${prefix}'||OLD.id;
      INSERT INTO markdown_result_refs(path,result_set_id)
        SELECT '${prefix}'||NEW.id,${newSnapshot}
        WHERE NEW.role='assistant' AND ${newSnapshot} IS NOT NULL;
    END;
  `);
}

/** Repair pre-beta messages once, using the partial agent_widget_snapshot
 * index. A previously missing snapshot must not prevent opening the project. */
export function restoreWidgetPins(db: Database) {
  const missing = `SELECT '${prefix}'||m.id,${snapshot} FROM agent_messages m
    WHERE m.role='assistant' AND ${snapshot} IS NOT NULL
      AND EXISTS (SELECT 1 FROM result_sets WHERE id=${snapshot})
      AND NOT EXISTS (SELECT 1 FROM markdown_result_refs WHERE path='${prefix}'||m.id)`;
  if (!db.query(missing + " LIMIT 1").rowCount) return;
  db.transaction(() => {
    ensureWidgetPins(db);
    db.query("INSERT INTO markdown_result_refs(path,result_set_id) " + missing);
  });
}
