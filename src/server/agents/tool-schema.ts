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
    compact?: boolean;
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
      // Both a literal and an enum of strings exclude every other type.
      if (!options.compact) return;
      if (jsonSchema.type === "string" &&
          (typeof jsonSchema.const === "string" ||
            (Array.isArray(jsonSchema.enum) && jsonSchema.enum.every(value => typeof value === "string"))))
        delete jsonSchema.type;
      // On nullable scalars the length and numeric constraints apply only
      // to the non-null type. Keep refs, enums and compound schemas intact.
      if (jsonSchema.anyOf?.length === 2) {
        const [value, empty] = jsonSchema.anyOf;
        if (typeof value === "object" && typeof value.type === "string" &&
            ["number", "integer", "boolean", "string"].includes(value.type) &&
            typeof empty === "object" && empty.type === "null" && Object.keys(empty).length === 1 &&
            Object.keys(value).every(key => ["type", "minLength", "maxLength", "minimum", "maximum"].includes(key))) {
          delete jsonSchema.anyOf;
          Object.assign(jsonSchema, value, { type: [value.type, "null"] });
        }
      }
    },
  });
}
