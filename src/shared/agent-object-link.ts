import { z } from "zod";

const prefix = "miracle://object?";
const identifier = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[^\u0000-\u001f\u007f]+$/u);
const path = z
  .string()
  .min(1)
  .max(4096)
  .refine(
    (value) =>
      !/[\\\u0000-\u001f\u007f]/u.test(value) &&
      !/^[a-z]:\//i.test(value) &&
      value
        .split("/")
        .every((part) => part !== "" && part !== "." && part !== ".."),
    "Expected a relative file path.",
  );
const line = z.number().int().positive().optional();
const canvasObject = {
  id: z.uuid(),
  nodeId: identifier.optional(),
  edgeId: identifier.optional(),
};
const hasOneObject = (value: { nodeId?: string; edgeId?: string }) =>
  !(value.nodeId && value.edgeId);
const canvasError = "Choose one node or one edge.";
const canvasLinks = [
  z
    .strictObject({ kind: z.literal("board"), ...canvasObject })
    .refine(hasOneObject, canvasError),
  z
    .strictObject({
      kind: z.literal("presentation"),
      ...canvasObject,
      slideId: identifier.optional(),
    })
    .refine(hasOneObject, canvasError),
] as const;
const localObjects = [
  z.strictObject({
    kind: z.literal("file"),
    path: path.refine(
      (value) =>
        !value
          .split("/")
          .some((part) => part === ".git" || part === ".miracle"),
      "Expected a project file.",
    ),
    line,
  }),
  z.strictObject({ kind: z.literal("query"), id: z.uuid(), line }),
  ...canvasLinks,
] as const;
export const agentCanvasLinkInputSchema = z.discriminatedUnion(
  "kind",
  canvasLinks,
);
const notebook = z.strictObject({
  kind: z.literal("notebook"),
  connectionId: z.uuid(),
  path: path.endsWith(".ipynb"),
  cellId: z.string().min(1).max(256).optional(),
});
const remoteFile = z.strictObject({
  kind: z.literal("remote-file"),
  connectionId: z.uuid(),
  path,
  line,
});

export const agentObjectLinkInputSchema = z.discriminatedUnion("kind", [
  ...localObjects,
  notebook,
  remoteFile,
]);
// Only the server knows which saved profile owns the live connection.
const savedProfile = { profileScope: z.uuid().optional() };
export const agentObjectLinkSchema = z.discriminatedUnion("kind", [
  ...localObjects,
  notebook.extend(savedProfile),
  remoteFile.extend(savedProfile),
]);

export type AgentObjectLink = z.infer<typeof agentObjectLinkSchema>;

/** URLSearchParams also escapes parentheses and brackets in Markdown destinations. */
export function formatAgentObjectLink(target: AgentObjectLink): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(
    agentObjectLinkSchema.parse(target),
  )) {
    if (value !== undefined) params.set(key, String(value));
  }
  return prefix + params.toString();
}

export function parseAgentObjectLink(
  href: string,
): AgentObjectLink | undefined {
  if (!href.startsWith(prefix) || href.length > 65536 || href.includes("#"))
    return;
  const fields: Record<string, unknown> = Object.create(null);
  for (const [key, value] of new URLSearchParams(href.slice(prefix.length))) {
    if (key in fields) return;
    if (key === "line") {
      if (!/^[1-9]\d*$/.test(value)) return;
      fields.line = Number(value);
    } else {
      fields[key] = value;
    }
  }
  const parsed = agentObjectLinkSchema.safeParse(fields);
  if (parsed.success) return parsed.data;
}
