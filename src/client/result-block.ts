import {
  blockStride,
  maxBlockCells,
  type BlockHeader,
  type ResultBlockPage,
} from "../shared/result-block";
import type { Cell } from "../shared/types";

function invalid(): never {
  throw new Error("Сервер вернул некорректный блок таблицы");
}

export function decodeResultBlock(buffer: ArrayBuffer): ResultBlockPage {
  if (buffer.byteLength < 4) invalid();
  const view = new DataView(buffer);
  const length = view.getUint32(0, true);
  if (length > buffer.byteLength - 4) invalid();
  const json = new TextDecoder("utf-8", { fatal: true }).decode(
    new Uint8Array(buffer, 4, length),
  );
  const { count, layout, ...meta }: BlockHeader = JSON.parse(json);
  if (
    !Number.isSafeInteger(count) ||
    count < 1 ||
    count > 50_000 ||
    !Array.isArray(layout) ||
    !layout.length ||
    count * layout.length > maxBlockCells ||
    !Array.isArray(meta.result?.columns) ||
    layout.length !== meta.result.columns.length
  )
    invalid();
  // Validate the frame before allocating the final row arrays.
  let pos = 4 + length;
  let end = pos;
  for (const spec of layout) {
    if (
      !spec ||
      typeof spec.kind !== "string" ||
      !Object.hasOwn(blockStride, spec.kind)
    )
      invalid();
    if (spec.kind === "dictionary" || spec.kind === "text") {
      if (
        !Array.isArray(spec.values) ||
        (spec.kind === "text"
          ? spec.values.length !== count
          : spec.values.length === 0 || spec.values.length > 256) ||
        spec.values.some(
          (v) => v !== null && typeof v !== "string" && typeof v !== "boolean",
        )
      )
        invalid();
    } else if (spec.kind !== "f64" && !Number.isSafeInteger(spec.base))
      invalid();
    end += count * blockStride[spec.kind];
  }
  if (end !== buffer.byteLength) invalid();
  const rows = Array.from(
    { length: count },
    () => new Array<Cell>(layout.length),
  );
  for (let col = 0; col < layout.length; col++) {
    const spec = layout[col];
    if (spec.kind === "text") {
      for (let r = 0; r < count; r++) rows[r][col] = spec.values[r];
    } else if (spec.kind === "dictionary") {
      for (let r = 0; r < count; r++) {
        const v = spec.values[view.getUint8(pos++)];
        if (v === undefined) invalid();
        rows[r][col] = v;
      }
    } else if (spec.kind === "f64") {
      for (let r = 0; r < count; r++) {
        const v = view.getFloat64(pos, true);
        if (v === Infinity || v === -Infinity) invalid();
        rows[r][col] = Number.isNaN(v) ? null : v;
        pos += 8;
      }
    } else {
      const stride = blockStride[spec.kind];
      const sentinel = 2 ** (stride * 8) - 1;
      for (let r = 0; r < count; r++) {
        const v =
          stride === 1
            ? view.getUint8(pos)
            : stride === 2
              ? view.getUint16(pos, true)
              : view.getUint32(pos, true);
        const n = v === sentinel ? null : spec.base + v;
        if (n !== null && !Number.isSafeInteger(n)) invalid();
        rows[r][col] = n;
        pos += stride;
      }
    }
  }
  return { ...meta, rows };
}
