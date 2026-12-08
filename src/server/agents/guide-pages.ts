import { z } from "zod";
import { problem } from "../project-store.js";

const pageSize = 1024;
const pageArgs = z.object({
  section: z.string().min(1).max(64).optional(),
  offset: z.number().int().nonnegative().optional(),
  limit: z.number().int().min(1).max(pageSize).optional(),
});

// Guides are process-lifetime constants. Each paged section has one JSON
// representation even when multiple agents read different offsets.
export function createGuideReader(guide: Record<string, unknown>) {
  const sections = Object.keys(guide);
  const pages = new Map<string, { json: string; bytes: number }>();
  return {
    properties: {
      section: { type: "string", enum: [...sections, "all"], description: "Read a topic directly, or all for paged JSON." },
      offset: { type: "integer", minimum: 0 },
      limit: { type: "integer", minimum: 1, maximum: pageSize },
    },
    read(input: unknown) {
      const { section, offset, limit } = pageArgs.parse(input);
      if (!section)
        return { sections, usage: "Pass section to read that topic." };
      if (section !== "all" && !Object.hasOwn(guide, section))
        throw problem(400, "Unknown guide section. Omit section to see the list.");
      const value = section === "all" ? guide : { [section]: guide[section] };
      let page = pages.get(section);
      if (!page) {
        const json = JSON.stringify(value);
        page = { json, bytes: Buffer.byteLength(json) };
        pages.set(section, page);
      }
      if (section !== "all" && offset === undefined && limit === undefined && page.bytes <= 8192)
        return value;
      const start = offset ?? 0;
      const part = page.json.slice(start, start + (limit ?? pageSize));
      const end = start + part.length;
      return {
        section, json: part, offset: start, totalLength: page.json.length,
        nextOffset: end < page.json.length ? end : null,
      };
    },
  };
}
