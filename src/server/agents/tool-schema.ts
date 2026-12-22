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
export function toolInputSchema(
  schema: z.ZodType,
  options: {
    compactEnums?: boolean;
    target?: "draft-7";
    metadata?: z.core.$ZodRegistry<z.core.JSONSchemaMeta>;
  } = {},
) {
  return z.toJSONSchema(schema, {
    io: "input",
    ...(options.metadata && { metadata: options.metadata }),
    ...(options.target && { target: options.target }),
    override: ({ jsonSchema }) => {
      if (jsonSchema.format === "uuid") delete jsonSchema.pattern;
      // Large table and chart schemas must fit one discovery response.
      // A string-only enum already rules out every other JSON type.
      if (options.compactEnums && jsonSchema.type === "string" &&
          Array.isArray(jsonSchema.enum) && jsonSchema.enum.every(value => typeof value === "string"))
        delete jsonSchema.type;
    },
  });
}
