import type { ResultPage } from "./types.js";

// v1: u32 LE header length, UTF-8 JSON metadata, then consecutive column
// vectors in little-endian order. The payload contains no JSON copy of rows.
export const resultBlockType = "application/vnd.miracle.rows-v1";
export const maxBlockCells = 1_000_000;
export type ResultBlockPage = Pick<ResultPage, "result" | "rows"> &
  Partial<Pick<ResultPage, "offset" | "total">>;
export type BlockColumn =
  | { kind: "u8" | "u16" | "u32"; base: number }
  | { kind: "f64" }
  | { kind: "dictionary"; values: (string | boolean | null)[] }
  | { kind: "text"; values: (string | boolean | null)[] };
export type BlockHeader = Omit<ResultBlockPage, "rows"> & {
  count: number;
  layout: BlockColumn[];
};
export const blockStride = {
  u8: 1,
  u16: 2,
  u32: 4,
  f64: 8,
  dictionary: 1,
  text: 0,
} as const;
