import { createRequire } from "node:module";

type Encoding = typeof import("gpt-tokenizer/encoding/o200k_base");
const load = createRequire(import.meta.url);
let encoding: Encoding | undefined;
// Provider control tokens in user content are ordinary text.
const literalText = { disallowedSpecial: new Set<string>() };
const blockSize = 16_384;

export function estimateContextText(text: string): number {
  if (!text.length) return 0;
  // Load the vocabulary only in projects with agent activity.
  if (!encoding) {
    encoding = load("gpt-tokenizer/encoding/o200k_base") as Encoding;
    encoding.setMergeCacheSize(1024);
  }
  let tokens = 0;
  for (let start = 0; start < text.length;) {
    // Limit temporary allocations on long tool output. Only merges that cross
    // a block boundary can differ from tokenizing the whole field at once.
    let end = Math.min(start + blockSize, text.length);
    if (end < text.length && /[\uDC00-\uDFFF]/u.test(text[end])) end--;
    tokens += encoding.countTokens(text.slice(start, end), literalText);
    start = end;
  }
  return tokens;
}
