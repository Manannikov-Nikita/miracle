import { readFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { z } from "zod";
import { problem } from "../project-store.js";

// Resolve the installed application, even when the working directory is a user's project.
const manifest = findPackageJSON(import.meta.url);
if (!manifest) throw new Error("Cannot locate the Miracle package manifest.");
export const miracleVersion = z.string().min(1).parse(
  JSON.parse(readFileSync(manifest, "utf8")).version,
);

const pageSize = 1024;
const sectionUsage = "For one section omit offset and limit. Large sections and section 'all' return paged JSON.";
const pageUsage = `Pages contain up to ${pageSize} UTF-16 code units. Concatenate the json chunks and pass nextOffset as offset until nextOffset is null.`;
const pageArgs = z.strictObject({
  section: z.string().min(1).max(64).optional(),
  offset: z.number().int().nonnegative().optional(),
  limit: z.number().int().min(1).optional(),
});

// Guides are process-lifetime constants. Each paged section has one JSON
// representation even when multiple agents read different offsets.
export function createGuideReader(guide: Record<string, unknown>) {
  const sections = Object.keys(guide);
  const pages = new Map<string, { json: string; bytes: number }>();
  return {
    properties: {
      section: { type: "string", enum: [...sections, "all"], description: "Omit for the index. " + sectionUsage },
      offset: { type: "integer", minimum: 0 },
      limit: { type: "integer", minimum: 1, description: "Requested page size. " + pageUsage },
    },
    read(input: unknown) {
      const { section, offset, limit } = pageArgs.parse(input);
      if (!section)
        return { miracleVersion, sections, usage: sectionUsage + " " + pageUsage };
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
      const length = Math.min(limit ?? pageSize, pageSize);
      const part = page.json.slice(start, start + length);
      const end = start + part.length;
      return {
        section, json: part, offset: start, totalLength: page.json.length,
        nextOffset: end < page.json.length ? end : null,
      };
    },
  };
}
