import { z } from "zod";

export type ToolAccess = "read" | "write" | "destructive";

export function toolAnnotations(access: ToolAccess, openWorldHint: boolean) {
  return {
    readOnlyHint: access === "read",
    destructiveHint: access === "destructive",
    openWorldHint,
  };
}

// MCP consumers use the standard UUID format. Repeating Zod's generated
// version/variant regex in every tool definition adds tokens to every turn.
export function toolInputSchema(schema: z.ZodType) {
  return z.toJSONSchema(schema, {
    io: "input",
    override: ({ jsonSchema }) => {
      if (jsonSchema.format === "uuid") delete jsonSchema.pattern;
    },
  });
}
