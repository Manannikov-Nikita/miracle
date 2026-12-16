import { setImmediate } from "node:timers/promises";
import { sortResultRows } from "../shared/result-sort.js";
import type { Cell, ResultSet } from "../shared/types.js";

type ReadRows = (
  id: string,
  offset: number,
  limit: number,
) => Promise<Cell[][]>;
const chunkSize = 500;

export function createSortedResultPage(readRows: ReadRows) {
  // Only keep the last permutation, never the data. A growing date batch
  // retains its result ID but appends rows, including to a partial last chunk.
  let last: { key: string; order: Promise<Uint32Array> } | undefined;

  async function chunk(result: ResultSet, start: number) {
    const expected = Math.min(chunkSize, result.rowCount - start);
    const rows = await readRows(result.id, start, expected);
    if (rows.length !== expected)
      throw Object.assign(new Error("Снимок неполный или больше недоступен."), {
        statusCode: 422,
      });
    return rows;
  }

  async function buildOrder(
    result: ResultSet,
    index: number,
    direction: "asc" | "desc",
  ) {
    // SQL pages may be much wider than the full-table transformation limit.
    // Read one chunk at a time and retain just the sort key and source offset.
    const keys: [Cell, number][] = [];
    for (let start = 0; start < result.rowCount; start += chunkSize) {
      if (start && start % (10 * chunkSize) === 0) await setImmediate();
      const rows = await chunk(result, start);
      for (let i = 0; i < rows.length; i++)
        keys.push([rows[i][index], start + i]);
    }
    const sorted = sortResultRows(keys, result.columns[index], 0, direction);
    return Uint32Array.from(sorted, (entry) => entry[1]);
  }

  return async (
    result: ResultSet,
    offset: number,
    limit: number,
    index: number,
    direction: "asc" | "desc",
  ) => {
    if (offset >= result.rowCount) return [];
    if (result.rowCount <= chunkSize) {
      const data = await chunk(result, 0);
      return sortResultRows(
        data,
        result.columns[index],
        index,
        direction,
      ).slice(offset, offset + limit);
    }
    const key = JSON.stringify([
      result.id,
      result.rowCount,
      result.byteCount,
      index,
      direction,
    ]);
    if (last?.key !== key) {
      const order = buildOrder(result, index, direction);
      last = { key, order };
      order.catch(() => {
        if (last?.order === order) last = undefined;
      });
    }
    const page = (await last.order).subarray(offset, offset + limit);
    // Fetch each contributing chunk at most once, even for interleaved rows.
    const positions = new Map<number, number[]>();
    page.forEach((source, position) => {
      const start = source - (source % chunkSize);
      const group = positions.get(start) ?? [];
      group.push(position);
      positions.set(start, group);
    });
    const output: Cell[][] = [];
    for (const [start, group] of positions) {
      const rows = await chunk(result, start);
      for (const position of group)
        output[position] = rows[page[position] - start];
    }
    return output;
  };
}
