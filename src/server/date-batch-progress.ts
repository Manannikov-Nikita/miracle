import type { DateBatchItem, DateBatchProgress } from "../shared/date-batch.js";
import type { Database } from "./db.js";

const threshold = 128;
export function useDateJournal(batch: DateBatchProgress) {
  return batch.total > threshold;
}

// Keep the original batch as a checkpoint. Only active, long-running batches
// have additional records. Paused and terminal runs retain the v13 layout.
export function ensureDateJournal(db: Database) {
  db.sqlite.exec(`
    CREATE TABLE IF NOT EXISTS query_date_progress (
      run_id TEXT NOT NULL REFERENCES query_runs(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      details TEXT NOT NULL,
      elapsed_ms INTEGER NOT NULL,
      PRIMARY KEY(run_id,position)
    ) WITHOUT ROWID;
  `);
}

function timings(batch: DateBatchProgress) {
  let total = 0,
    count = 0;
  for (const item of batch.items) {
    if (
      item.status === "completed" &&
      item.elapsedMs !== undefined &&
      Number.isFinite(item.elapsedMs) &&
      item.elapsedMs >= 0
    ) {
      total += item.elapsedMs;
      count++;
    }
  }
  return { total, count };
}

export function compactBatch(batch: DateBatchProgress) {
  const { items, ...summary } = batch;
  const { total, count } = timings(batch);
  return {
    ...summary,
    item: items.find((item) => item.date === batch.currentDate),
    averageElapsedMs: count ? total / count : undefined,
  };
}

export function dateJournal(
  db: Database,
  id: string,
  initial: DateBatchProgress,
) {
  if (!useDateJournal(initial)) return;
  const saved = timings(initial);
  const statement = db.sqlite.prepare(
    "INSERT OR REPLACE INTO query_date_progress VALUES(?,?,?,?)",
  );
  return {
    write(batch: DateBatchProgress, index: number, elapsed: number) {
      const { items, ...summary } = batch;
      const item = items[index];
      const completed =
        item.status === "completed" && item.elapsedMs !== undefined;
      const count = saved.count + Number(completed);
      const total = saved.total + (completed ? item.elapsedMs! : 0);
      statement.run(
        id,
        index,
        JSON.stringify({
          ...summary,
          item,
          averageElapsedMs: count ? total / count : undefined,
        }),
        elapsed,
      );
    },
    committed(item: DateBatchItem) {
      // Only advance the rolling average after SQLite has committed the date.
      if (item.elapsedMs !== undefined) {
        saved.total += item.elapsedMs;
        saved.count++;
      }
    },
    clear() {
      db.query("DELETE FROM query_date_progress WHERE run_id=?1", [id]);
    },
  };
}

/** Full status, history and crash recovery apply the same committed prefix. */
export function hydrateDateRun(db: Database, row: any) {
  if (
    !row?.batch ||
    !useDateJournal(row.batch) ||
    !["running", "cancelling"].includes(row.status)
  )
    return row;
  for (const delta of db.sqlite
    .prepare(
      "SELECT position,details,elapsed_ms FROM query_date_progress WHERE run_id=? ORDER BY position",
    )
    .iterate(row.id)) {
    const {
      item,
      averageElapsedMs: _,
      ...summary
    } = JSON.parse(String(delta.details));
    row.batch.items[Number(delta.position)] = item;
    Object.assign(row.batch, summary);
    row.elapsed_ms = delta.elapsed_ms;
  }
  if (row.result_set_id)
    row.row_count =
      db.query("SELECT row_count FROM result_sets WHERE id=?1", [
        row.result_set_id,
      ]).rows[0]?.row_count ?? row.row_count;
  return row;
}

export function compactRunRow(db: Database, id: string) {
  // Avoid loading the SQL text or the checkpoint for every progress poll.
  const row = db.query(
    `
    SELECT q.id,q.status,q.error,q.started_at,q.finished_at,q.result_set_id,
      COALESCE(r.row_count,q.row_count) AS row_count,
      COALESCE(p.elapsed_ms,q.elapsed_ms) AS elapsed_ms,
      p.details,CASE WHEN p.details IS NULL THEN q.batch END AS batch
    FROM query_runs q
    LEFT JOIN result_sets r ON r.id=q.result_set_id
    LEFT JOIN query_date_progress p ON p.run_id=q.id AND p.position=(
      SELECT MAX(position) FROM query_date_progress WHERE run_id=q.id
    )
    WHERE q.id=?1
  `,
    [id],
  ).rows[0];
  if (!row) return;
  row.batch = row.details
    ? JSON.parse(row.details)
    : row.batch
      ? compactBatch(row.batch)
      : undefined;
  return row;
}
