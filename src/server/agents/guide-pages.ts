import { z } from "zod";
import { problem } from "../project-store.js";

const pageSize = 1024;
const pageArgs = z.object({
  section: z.string().min(1).max(64).optional(),
  offset: z.number().int().nonnegative().optional(),
  limit: z.number().int().min(1).max(pageSize).optional(),
});

export const guideProperties = {
  section: {
    type: "string",
    description: "Section name, or all for paged JSON.",
  },
  offset: { type: "integer", minimum: 0 },
  limit: { type: "integer", minimum: 1, maximum: pageSize },
};

export function readGuide(guide: Record<string, unknown>, input: unknown) {
  const { section, offset, limit } = pageArgs.parse(input);
  if (!section)
    return {
      sections: Object.keys(guide),
      usage: "Pass section to read that topic.",
    };
  if (section !== "all" && !Object.hasOwn(guide, section))
    throw problem(400, "Unknown guide section. Omit section to see the list.");
  const value = section === "all" ? guide : { [section]: guide[section] };
  const json = JSON.stringify(value);
  if (
    section !== "all" &&
    offset === undefined &&
    limit === undefined &&
    Buffer.byteLength(json) <= 8192
  )
    return value;
  const start = offset ?? 0;
  const part = json.slice(start, start + (limit ?? pageSize));
  const end = start + part.length;
  return {
    section,
    json: part,
    offset: start,
    totalLength: json.length,
    nextOffset: end < json.length ? end : null,
  };
}
