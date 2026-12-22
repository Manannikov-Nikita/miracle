import type { Cell } from "../shared/types.js";
import type { QueryRowSink } from "./connectors.js";
import type { Database } from "./db.js";
import { problem } from "./project-store.js";

export const resultChunkRows = 500;
export const resultPageBytes = 20 * 1024 ** 2;
export const oversizedPage = () =>
  problem(
    422,
    "Слишком много данных для одной страницы. Сократите число строк или столбцов в SQL.",
    "RESULT_PAGE_TOO_LARGE",
  );

/** Legacy result blocks contain up to 500 rows. A date batch can span
 * many 20 MiB days inside one such block. In that case select only the
 * requested rows and bound each transfer before entering the JS heap. */
function* readWideChunk(
  db: Database,
  id: string,
  chunk: number,
  offset: number,
  count: number,
  maxBytes = resultPageBytes,
): Generator<{ row: Cell[]; bytes: number }> {
  const block = db.sqlite.prepare(`
    SELECT CASE WHEN octet_length(item.value)<=? THEN item.value END AS payload
    FROM result_chunks c, json_each(c.rows) item
    WHERE c.result_set_id=? AND c.chunk_index=?
    LIMIT ? OFFSET ?
  `);
  for (const { payload } of block.iterate(maxBytes, id, chunk, count, offset)) {
    if (typeof payload !== "string") throw oversizedPage();
    yield { row: JSON.parse(payload), bytes: Buffer.byteLength(payload) };
  }
}

/** Aligned block reader for full scans. A date run may append rows to the
 * last block during a scan. Keep the requested prefix exactly as it was. */
export function createBlockReader(db: Database) {
  const read = db.sqlite.prepare(`
    SELECT CASE WHEN octet_length(rows)<=? THEN rows END AS data
    FROM result_chunks WHERE result_set_id=? AND chunk_index=?
  `);
  return function* block(
    id: string,
    start: number,
    count: number,
  ): Generator<Cell[]> {
    const index = start / resultChunkRows;
    const record = read.get(resultPageBytes + resultChunkRows + 1, id, index);
    if (record?.data === null) {
      for (const { row } of readWideChunk(db, id, index, 0, count)) yield row;
    } else if (typeof record?.data === "string") {
      const rows = JSON.parse(record.data);
      if (Array.isArray(rows))
        for (let i = 0; i < Math.min(rows.length, count); i++) yield rows[i];
    }
  };
}

/** Connection-local scratch storage. Never keep a transaction open across a
 * network read. Only complete results are published to the workspace. */
export function createResultStorage(db: Database) {
  const { sqlite } = db;
  sqlite.exec(`
    CREATE TEMP TABLE IF NOT EXISTS pending_result_chunks (
      run_id TEXT NOT NULL, chunk_index INTEGER NOT NULL, rows TEXT NOT NULL,
      PRIMARY KEY(run_id,chunk_index)
    ) WITHOUT ROWID;
  `);
  const append = sqlite.prepare(
    "INSERT INTO temp.pending_result_chunks VALUES (?, ?, ?)",
  );
  const publish = sqlite.prepare(`
    INSERT INTO result_chunks(result_set_id,chunk_index,rows)
    SELECT ?,chunk_index,rows FROM temp.pending_result_chunks
    WHERE run_id=? ORDER BY chunk_index
  `);
  const clear = sqlite.prepare(
    "DELETE FROM temp.pending_result_chunks WHERE run_id=?",
  );
  const chunks = sqlite.prepare(`
    SELECT chunk_index, octet_length(rows) AS bytes,
           CASE WHEN octet_length(rows)<=? THEN rows END AS payload
    FROM result_chunks
    WHERE result_set_id=? AND chunk_index BETWEEN ? AND ? ORDER BY chunk_index
  `);

  function stage(runId: string) {
    const pending: string[] = [];
    let rowCount = 0,
      index = 0;
    const flush = () => {
      if (!pending.length) return;
      append.run(runId, index++, "[" + pending.join(",") + "]");
      pending.length = 0;
    };
    const add: QueryRowSink = (_columns, _row, json) => {
      pending.push(json);
      rowCount++;
      if (pending.length === resultChunkRows) flush();
    };
    return {
      add,
      get rowCount() {
        return rowCount;
      },
      publish(resultId: string) {
        if (!sqlite.isTransaction)
          throw new Error("Result publication requires a transaction");
        flush();
        if (Number(publish.run(resultId, runId).changes) !== index)
          throw new Error("Неполный результат SQL");
      },
      dispose() {
        pending.length = 0;
        if (index) clear.run(runId);
      },
    };
  }

  // Read only one raw chunk at a time. Avoid .all(), a full duplicate
  // flattened array and crossing the JS boundary with an oversized payload.
  function read(
    id: string,
    offset: number,
    limit: number,
    maxBytes = resultPageBytes,
  ) {
    const output: Cell[][] = [];
    if (!limit) return output;
    let bytes = 0;
    const start = Math.floor(offset / resultChunkRows);
    const end = Math.floor((offset + limit - 1) / resultChunkRows);
    for (const chunk of chunks.iterate(
      maxBytes + resultChunkRows + 1,
      id,
      start,
      end,
    )) {
      const base = Number(chunk.chunk_index) * resultChunkRows;
      const from = Math.max(0, offset - base);
      if (typeof chunk.payload !== "string") {
        const count = Math.min(resultChunkRows, offset + limit - base) - from;
        for (const item of readWideChunk(
          db,
          id,
          Number(chunk.chunk_index),
          from,
          count,
          maxBytes,
        )) {
          bytes += item.bytes;
          if (bytes > maxBytes) throw oversizedPage();
          output.push(item.row);
        }
        continue;
      }
      const data: Cell[][] = JSON.parse(chunk.payload);
      const to = Math.min(data.length, offset + limit - base);
      const full = from === 0 && to === data.length;
      // byte_count counts encoded rows, excluding array delimiters.
      if (full) bytes += Number(chunk.bytes) - data.length - 1;
      for (let i = from; i < to; i++) {
        if (!full) bytes += Buffer.byteLength(JSON.stringify(data[i]));
        output.push(data[i]);
      }
      if (bytes > maxBytes) throw oversizedPage();
    }
    return output;
  }
  return { stage, read };
}
