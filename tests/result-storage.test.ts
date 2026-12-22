import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { Database, migrate } from "../src/server/db.js";
import { createResultStorage } from "../src/server/result-storage.js";
import { collector } from "../src/server/connectors.js";
import { interruptQueryRuns } from "../src/server/date-batch.js";
import {
  compactRunRow,
  dateJournal,
} from "../src/server/date-batch-progress.js";
import type { DateBatchProgress } from "../src/shared/date-batch.js";

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const close of cleanup.splice(0)) close();
});
function setup() {
  const root = mkdtempSync(join(tmpdir(), "miracle-result-stage-"));
  const db = new Database(root);
  cleanup.push(() => {
    db.close();
    rmSync(root, { force: true, recursive: true });
  });
  migrate(db, () => {});
  return { db, storage: createResultStorage(db) };
}

it("streams interleaved runs without retaining rows and publishes only the committed snapshot", () => {
  const { db, storage } = setup();
  const a = storage.stage("a");
  const b = storage.stage("b");
  const limits = { maxRows: 1000, maxBytes: 100000, timeoutMs: 2000 };
  const first = collector(limits, a.add);
  const second = collector(limits, b.add);
  for (let i = 0; i < 501; i++) {
    first.add([], [i, "🍀"]);
    second.add([], [i, "ignored"]);
  }
  expect(first.rows).toEqual([]);
  expect(first.byteCount).toBeGreaterThan(501 * 4);
  expect(db.query("SELECT * FROM result_chunks").rows).toEqual([]);
  expect(db.query("SELECT 1 FROM temp.pending_result_chunks").rowCount).toBe(2);
  b.dispose();
  const commit = () => {
    db.query(
      "INSERT INTO result_sets(id,columns,row_count,byte_count,source) VALUES('result','[]',501,?1,'{}')",
      [first.byteCount],
    );
    a.publish("result");
  };
  db.transaction(commit);
  a.dispose();
  expect(db.query("SELECT 1 FROM temp.pending_result_chunks").rowCount).toBe(0);
  expect(storage.read("result", 499, 5, 40)).toEqual([
    [499, "🍀"],
    [500, "🍀"],
  ]);
  expect(storage.read("result", 0, 501, first.byteCount)).toHaveLength(501);
  expect(() => storage.read("result", 0, 501, first.byteCount - 1)).toThrow(
    /страницы/,
  );
});

it("removes staged chunks on rollback and stores empty snapshots without phantom rows", () => {
  const { db, storage } = setup();
  const stage = storage.stage("broken");
  stage.add([], [1], "[1]");
  expect(() => db.transaction(() => stage.publish("missing-result"))).toThrow();
  stage.dispose();
  expect(db.query("SELECT 1 FROM temp.pending_result_chunks").rowCount).toBe(0);
  const empty = storage.stage("empty");
  db.transaction(() => empty.publish("empty-result"));
  empty.dispose();
  expect(storage.read("empty-result", 0, 1)).toEqual([]);
});

it("folds only committed dates into the existing batch on restart", () => {
  const { db } = setup();
  interruptQueryRuns(db);
  const batch: DateBatchProgress = {
    total: 130,
    completed: 0,
    succeeded: 0,
    failed: 0,
    attempt: 0,
    items: Array.from({ length: 130 }, (_, i) => ({
      date: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10),
      status: "pending",
      attempts: 0,
    })),
  };
  db.query(
    "INSERT INTO query_runs(id,source,status,batch) VALUES('run','{}','running',?1)",
    [batch],
  );
  const journal = dateJournal(db, "run", batch)!;
  batch.completed = batch.succeeded = batch.attempt = 1;
  batch.currentDate = batch.items[0].date;
  Object.assign(batch.items[0], {
    status: "completed",
    elapsedMs: 120,
    attempts: 1,
  });
  db.transaction(() => journal.write(batch, 0, 120));
  journal.committed(batch.items[0]);
  batch.currentDate = batch.items[1].date;
  Object.assign(batch.items[1], {
    status: "running",
    activeStartedAt: new Date().toISOString(),
    attempts: 1,
  });
  journal.write(batch, 1, 150);
  expect(() =>
    db.transaction(() => {
      batch.items[1].status = "completed";
      journal.write(batch, 1, 200);
      throw new Error("interrupted write");
    }),
  ).toThrow("interrupted write");
  expect(compactRunRow(db, "run")?.batch).toMatchObject({
    item: { status: "running" },
    averageElapsedMs: 120,
  });
  interruptQueryRuns(db);
  const row = db.query("SELECT * FROM query_runs WHERE id='run'").rows[0];
  expect(row).toMatchObject({
    status: "interrupted",
    elapsed_ms: 150,
    batch: { completed: 1, succeeded: 1, attempt: 0 },
  });
  expect(row.batch.currentDate).toBeUndefined();
  expect(row.batch.items).toHaveLength(130);
  expect(row.batch.items[0]).toMatchObject({
    status: "completed",
    elapsedMs: 120,
  });
  expect(row.batch.items[1]).toEqual({
    date: batch.items[1].date,
    status: "interrupted",
    attempts: 1,
  });
  expect(db.query("SELECT * FROM query_date_progress").rowCount).toBe(0);
});
