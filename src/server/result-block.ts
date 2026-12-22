import type { FastifyReply, FastifyRequest } from "fastify";
import {
  blockStride,
  maxBlockCells,
  resultBlockType,
  type BlockColumn,
  type BlockHeader,
  type ResultBlockPage,
} from "../shared/result-block.js";
import type { Cell } from "../shared/types.js";

// Pick a lossless vector from the actual JS cells. Decimal and Int64 text
// must never go through Number, even if the declared SQL type is numeric.
function classify(rows: Cell[][], index: number): BlockColumn | undefined {
  let low = Infinity;
  let high = -Infinity;
  let integer = true;
  let keys: Set<string | boolean> | undefined;
  const maxKeys = Math.min(255, rows.length >> 2);
  for (const row of rows) {
    const v = row[index];
    if (v === null) continue;
    if (typeof v === "number") {
      if (keys || !Number.isFinite(v)) return;
      low = Math.min(low, v);
      high = Math.max(high, v);
      if (!Number.isSafeInteger(v) || Object.is(v, -0)) integer = false;
    } else {
      if (low !== Infinity || (typeof v !== "string" && typeof v !== "boolean"))
        return;
      if (typeof v === "string" && v.length > 4096) return;
      if (!keys || keys.size <= maxKeys) (keys ??= new Set()).add(v);
    }
  }
  // Keep a few high-cardinality vectors (e.g. unique IDs) verbatim in
  // mixed, otherwise compressible pages. Bound extra work for long text.
  if (keys && keys.size > maxKeys)
    return {
      kind: "text",
      values: rows.map((r) => r[index] as string | boolean | null),
    };
  if (keys || low === Infinity)
    return { kind: "dictionary", values: [null, ...(keys ?? [])] };
  // The maximum integer of each width is reserved for null.
  const span = high - low;
  if (!integer || span >= 0xffffffff) return { kind: "f64" };
  return { kind: span < 255 ? "u8" : span < 65535 ? "u16" : "u32", base: low };
}

export function encodeResultBlock({
  rows,
  ...meta
}: ResultBlockPage): Buffer | undefined {
  const count = rows.length;
  const width = meta.result.columns.length;
  const cells = count * width;
  if (count < 128 || count > 50_000 || cells < 1024 || cells > maxBlockCells)
    return;
  if (rows.some((row) => row.length !== width)) return;
  const layout: BlockColumn[] = [];
  let payload = 0;
  let textColumns = 0;
  let textLength = 0;
  for (let i = 0; i < width; i++) {
    const column = classify(rows, i);
    if (!column) return;
    if (column.kind === "text" && ++textColumns > width / 3) return;
    if ("values" in column) {
      for (const value of column.values)
        if (typeof value === "string") textLength += value.length;
      // Avoid building a second, large JSON string for text-heavy tables.
      if (textLength > Math.min(2_000_000, cells * 8)) return;
    }
    payload += count * blockStride[column.kind];
    layout.push(column);
  }
  // Stored byteCount excludes the commas and outer brackets. For a slice,
  // sample bounded rows instead of serializing the entire page twice.
  let estimated = meta.result.byteCount;
  if (count !== meta.result.rowCount) {
    let bytes = 0;
    for (let i = 0; i < 16; i++)
      bytes += Buffer.byteLength(
        JSON.stringify(rows[Math.floor((i * count) / 16)]),
      );
    estimated = (bytes * count) / 16;
  }
  if (payload >= estimated * 0.9) return;
  const header = JSON.stringify({
    ...meta,
    count,
    layout,
  } satisfies BlockHeader);
  const length = Buffer.byteLength(header);
  if (length + 4 + payload >= estimated * 0.9) return;
  const buffer = Buffer.allocUnsafe(4 + length + payload);
  buffer.writeUInt32LE(length, 0);
  buffer.write(header, 4, length, "utf8");
  const view = new DataView(
    buffer.buffer,
    buffer.byteOffset,
    buffer.byteLength,
  );
  let pos = 4 + length;
  for (let col = 0; col < width; col++) {
    const spec = layout[col];
    if (spec.kind === "text") continue;
    if (spec.kind === "dictionary") {
      const codes = new Map<Cell, number>(spec.values.map((v, i) => [v, i]));
      for (const row of rows) buffer[pos++] = codes.get(row[col])!;
    } else if (spec.kind === "f64") {
      for (const row of rows) {
        view.setFloat64(pos, (row[col] as number | null) ?? NaN, true);
        pos += 8;
      }
    } else {
      const stride = blockStride[spec.kind];
      for (const row of rows) {
        const v = row[col] as number | null;
        const delta = v === null ? 0xffffffff : v - spec.base;
        if (stride === 1) buffer[pos] = delta;
        else if (stride === 2) view.setUint16(pos, delta, true);
        else view.setUint32(pos, delta, true);
        pos += stride;
      }
    }
  }
  return buffer;
}

export function resultRowsResponse(
  req: FastifyRequest,
  reply: FastifyReply,
  page: ResultBlockPage,
) {
  reply.header("Vary", "Accept");
  // Explicit opt-in only. Older clients, wildcards and q=0 keep JSON.
  if (
    req.headers.accept?.split(",", 1)[0].trim().toLowerCase() ===
    resultBlockType
  ) {
    const block = encodeResultBlock(page);
    if (block) return reply.type(resultBlockType).send(block);
  }
  return page;
}
