import { z } from "zod";

const input = z.object({
  offset: z.number().int().nonnegative().safe().optional(),
  limit: z.number().int().min(1).max(100).optional(),
});

export const listProperties = {
  offset: { type: "integer", minimum: 0 },
  limit: { type: "integer", minimum: 1, maximum: 100 },
};

// Small catalogs keep the original array shape. Explicit cursors always get an envelope.
export function listPage(all: unknown[], args: unknown) {
  const { offset, limit } = input.parse(args);
  const start = offset ?? 0;
  const items: unknown[] = [];
  const page = {
    items,
    offset: start,
    total: all.length,
    nextOffset: null as number | null,
  };
  let used =
    Buffer.byteLength(JSON.stringify({ ...page, nextOffset: all.length })) + 4;
  for (const item of all.slice(start, start + (limit ?? 50))) {
    let entry = item;
    let size = Buffer.byteLength(JSON.stringify(entry)) + 1;
    if (used + size > 8192) {
      if (items.length) break;
      // Preserve the entry identity when an unusually long name exhausts a page.
      const fields = item as { id?: string; name?: string; windowId?: string; kind?: string };
      entry = {
        id: fields.id,
        ...(fields.windowId ? { windowId: fields.windowId, kind: fields.kind } : {}),
        name: fields.name?.slice(0, 128),
        truncated: true,
      };
      size = Buffer.byteLength(JSON.stringify(entry)) + 1;
    }
    items.push(entry);
    used += size;
  }
  const end = start + items.length;
  if (end < all.length) page.nextOffset = end;
  if (offset === undefined && limit === undefined && page.nextOffset === null)
    return items;
  return page;
}
