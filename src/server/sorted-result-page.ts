import { DatabaseSync } from "node:sqlite";
import { setImmediate } from "node:timers/promises";
import { sortResultRows } from "../shared/result-sort.js";
import { isDateColumn, isNumericColumn } from "../shared/column-types.js";
import { dateValue } from "../shared/date-values.js";
import { decimal, rawText } from "../shared/tableModel.js";
import type { Cell, Column, ResultSet } from "../shared/types.js";
import { oversizedPage, resultChunkRows, resultPageBytes } from "./result-storage.js";
import { withTableSlot } from "./table-scheduler.js";

type ReadRows = (id: string, offset: number, limit: number) => Promise<Cell[][]>;
type ReadBlock = (id: string, offset: number, limit: number) => Iterable<Cell[]> | Promise<Cell[][]>;
type ResultOrder = { index: number; direction: "asc" | "desc" };
type Projection = {
  read(offset: number, limit: number): Cell[][];
  close(): void;
};
type Entry = {
  key: string;
  controller: AbortController;
  projection: Promise<Projection>;
  loaded?: Projection;
  readers: number;
  timer?: NodeJS.Timeout;
};

// Encode a sort key in bytewise order without casting exact values to REAL.
// Use an explicit end marker for mantissas so negative prefixes also reverse.
function binaryKey(column: Column): (value: Cell) => Buffer | undefined {
  if (isDateColumn(column)) return (value) => {
    const instant = dateValue(value);
    // Calendar years 0000..9999 in nanoseconds fit within signed 80 bits.
    if (instant !== undefined)
      return Buffer.from((instant + (1n << 79n)).toString(16).padStart(20, "0"), "hex");
  };
  if (isNumericColumn(column)) return (value) => {
    const number = decimal(value);
    if (!number) return;
    if (number.isZero()) return Buffer.from([1]);
    const digits = number.abs().toExponential().split("e")[0].replace(".", "");
    const key = Buffer.alloc(4 + digits.length);
    key[0] = number.isNegative() ? 0 : 2;
    key.writeUInt16BE(number.e + 1000, 1);
    key.write(digits, 3, "ascii");
    if (number.isNegative())
      for (let i = 1; i < key.length; i++) key[i] ^= 0xff;
    return key;
  };
  // JS < compares UTF-16 code units, not UTF-8 bytes or a locale collation.
  return (value) => {
    const text = rawText(value);
    // Prefix every text key, including "", to avoid binding an empty native
    // buffer as SQL NULL. Preserve even embedded zero code units.
    const key = Buffer.allocUnsafe(2 + text.length * 2);
    key.writeUInt16LE(0);
    key.write(text, 2, "utf16le");
    return key.swap16();
  };
}

/** Private, disposable projection for a single sort. The workspace stays
 * read-only. SQLite manages the temporary file and a bounded page cache.
 * Keep the original offset as the final ascending key in both directions. */
async function prepare(
  readRows: ReadBlock, result: ResultSet, order: ResultOrder[], signal: AbortSignal,
): Promise<Projection> {
  // Only generated ordinals enter SQLite identifiers. Categories stay ascending
  // so invalid and null values are last independently at each level.
  const keys = order.map(({ index }) => binaryKey(result.columns[index]));
  const columns = order.map((_, i) => `category${i} INTEGER NOT NULL, key${i} BLOB NOT NULL`);
  const sort = order.map(({ direction }, i) =>
    `category${i}, key${i} ${direction === "asc" ? "ASC" : "DESC"}`).join(", ");
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`
      PRAGMA temp_store=FILE;
      CREATE TEMP TABLE sorted(
        ${columns.join(", ")},
        original INTEGER NOT NULL, payload TEXT NOT NULL,
        PRIMARY KEY(${sort}, original)
      ) WITHOUT ROWID;
      PRAGMA temp.cache_size=-4096;
      PRAGMA temp.journal_mode=OFF;
      BEGIN;
    `);
    const add = db.prepare(`INSERT INTO sorted VALUES(${"?,?,".repeat(order.length)}?,?)`);
    const empty = Buffer.from([0]);
    const args: (number | Buffer)[] = [];
    for (let start = 0; start < result.rowCount; start += resultChunkRows) {
      signal.throwIfAborted();
      const count = Math.min(resultChunkRows, result.rowCount - start);
      const rows = await readRows(result.id, start, count);
      let i = 0;
      for (const row of rows) {
        for (let k = 0; k < order.length; k++) {
          const value = row[order[k].index];
          const key = value == null ? undefined : keys[k](value);
          args[k * 2] = value == null ? 2 : key ? 0 : 1;
          args[k * 2 + 1] = key ?? empty;
        }
        add.run(...args, start + i++, JSON.stringify(row));
      }
      if (i !== count)
        throw Object.assign(new Error("Снимок неполный или больше недоступен."), { statusCode: 422 });
      // Yield after each bounded batch instead of a monolithic Array.sort.
      await setImmediate();
    }
    signal.throwIfAborted();
    db.exec("COMMIT");
    const page = db.prepare(`
      SELECT payload FROM sorted
      ORDER BY ${sort}, original
      LIMIT ? OFFSET ?
    `);
    return {
      read(offset, limit) {
        let bytes = 0;
        const rows: Cell[][] = [];
        for (const { payload } of page.iterate(limit, offset)) {
          bytes += Buffer.byteLength(payload as string);
          if (bytes > resultPageBytes) throw oversizedPage();
          rows.push(JSON.parse(payload as string));
        }
        return rows;
      },
      close: () => db.close(),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

export function createSortedResultPage(readRows: ReadRows, readBlock: ReadBlock = readRows) {
  let last: Entry | undefined;
  function retire(entry: Entry) {
    if (last === entry) last = undefined;
    clearTimeout(entry.timer);
    if (entry.readers) return;
    entry.controller.abort();
    entry.loaded?.close();
    entry.loaded = undefined;
  }

  async function read(
    result: ResultSet, offset: number, limit: number,
    order: ResultOrder[], signal?: AbortSignal,
  ): Promise<Cell[][]> {
    signal?.throwIfAborted();
    if (offset >= result.rowCount) return [];
    if (result.rowCount <= resultChunkRows && result.byteCount <= resultPageBytes) {
      const rows = await readRows(result.id, 0, result.rowCount);
      if (rows.length !== result.rowCount)
        throw Object.assign(new Error("Снимок неполный или больше недоступен."), { statusCode: 422 });
      // Stable passes from the least to the most significant column.
      return order.reduceRight((sorted, { index, direction }) =>
        sortResultRows(sorted, result.columns[index], index, direction), rows,
      ).slice(offset, offset + limit);
    }
    const key = JSON.stringify([
      result.id, result.rowCount, result.byteCount, result.createdAt, order,
    ]);
    if (last?.key !== key) {
      if (last) retire(last);
      const controller = new AbortController();
      const entry: Entry = {
        key, controller, readers: 0,
        projection: withTableSlot(controller.signal, () =>
          prepare(readBlock, result, order, controller.signal)),
      };
      last = entry;
      entry.projection.then((projection) => {
        entry.loaded = projection;
        if (!entry.readers) retire(entry);
      }, () => retire(entry));
    }
    const entry = last;
    clearTimeout(entry.timer);
    entry.readers++;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      signal?.removeEventListener("abort", release);
      if (--entry.readers > 0) return;
      if (last !== entry || !entry.loaded) retire(entry);
      else {
        entry.timer = setTimeout(() => retire(entry), 60000);
        entry.timer.unref();
      }
    };
    signal?.addEventListener("abort", release, { once: true });
    try {
      const projection = await entry.projection;
      signal?.throwIfAborted();
      return projection.read(offset, limit);
    } finally {
      release();
    }
  }
  return Object.assign(read, { clear: () => { if (last) retire(last); } });
}
