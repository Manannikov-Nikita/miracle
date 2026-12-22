import { z } from "zod";
import { questionsSchema } from "./interactions.js";
import type { AgentQuestion } from "../../shared/agent-interactions.js";

const choices = z
  .array(z.object({ const: z.string(), title: z.string().optional() }))
  .min(1)
  .max(30);
const enumeration = z.array(z.string().min(1)).min(1).max(30);
const field = z.object({
  type: z.enum(["string", "boolean", "number", "integer", "array"]),
  title: z.string().optional(),
  description: z.string().optional(),
  enum: enumeration.optional(),
  enumNames: z.array(z.string()).optional(),
  oneOf: choices.optional(),
  items: z
    .object({ enum: enumeration.optional(), anyOf: choices.optional() })
    .optional(),
  minimum: z.number().optional(),
  maximum: z.number().optional(),
  minLength: z.number().optional(),
  maxLength: z.number().optional(),
  minItems: z.number().optional(),
  maxItems: z.number().optional(),
  format: z.string().optional(),
});
const schema = z.object({
  type: z.literal("object"),
  properties: z.record(z.string(), field).default({}),
  required: z.array(z.string()).default([]),
});

export function mcpDecision(
  action: "accept" | "decline" | "cancel",
  content: Record<string, unknown> | null = null,
) {
  return { action, content: action === "accept" ? content : null, _meta: null };
}

function options(spec: z.infer<typeof field>) {
  if (spec.type === "boolean")
    return [
      { label: "Да", value: true },
      { label: "Нет", value: false },
    ];
  const values =
    spec.oneOf ??
    spec.items?.anyOf ??
    (spec.enum ?? spec.items?.enum ?? []).map((value, index) => ({
      const: value,
      title: spec.enumNames?.[index],
    }));
  const result = values.map(({ const: value, title }) => ({
    label: title || value,
    value,
  }));
  if (
    new Set(result.map((o) => o.label)).size !== result.length ||
    (spec.type === "array" && !result.length)
  )
    throw new Error("Unsupported MCP choices");
  return result;
}

export function mcpElicitation(input: unknown) {
  const request = z
    .object({
      serverName: z.string().min(1).max(160),
      message: z.string().min(1).max(7000),
      mode: z
        .enum(["form", "openai/form", "openaiForm", "url"])
        .default("form"),
      requestedSchema: z.unknown().optional(),
      url: z.string().optional(),
    })
    .parse(input);
  const title = "MCP · " + request.serverName;
  const message = title + "\n" + request.message;
  if (request.mode === "url") {
    const url = new URL(request.url!);
    if (url.protocol !== "https:" || url.username || url.password)
      throw new Error("Unsafe URL");
    return {
      questions: questionsSchema.parse([
        {
          id: "link",
          mcpServer: request.serverName,
          header: title,
          question: message,
          url: url.href,
          options: [{ label: "Продолжить" }],
          allowOther: false,
          multiSelect: false,
        },
      ]),
      reply: () => mcpDecision("accept"),
    };
  }
  const { properties, required } = schema.parse(request.requestedSchema);
  const fields = Object.entries(properties);
  if (fields.length > 20) throw new Error("Too many MCP fields");
  if (required.some((key) => !Object.hasOwn(properties, key)))
    throw new Error("Missing required property");
  if (!fields.length) return { approval: message };
  const decode = new Map<string, (answers: string[]) => unknown>();
  const questions = fields.map(([key, spec], index): AgentQuestion => {
    if (
      /password|passphrase|api[ _-]?key|secret|(?:access|refresh|auth)[ _-]?token|private[ _-]?key|^token\b|пароль|секретн|токен/i.test(
        key + " " + (spec.title || "") + " " + (spec.format || ""),
      )
    )
      throw new Error("Secret fields require URL mode");
    const id = "field" + index;
    const entries = options(spec);
    const label = spec.title || key;
    decode.set(key, (values) => {
      if (!values.length) return undefined;
      if (spec.type === "array") {
        if (
          values.length < (spec.minItems ?? 0) ||
          values.length > (spec.maxItems ?? 30)
        )
          throw new Error(label);
        return values.map((v) => entries.find((o) => o.label === v)!.value);
      }
      const value = values[0];
      if (entries.length) return entries.find((o) => o.label === value)!.value;
      if (spec.type === "integer" || spec.type === "number") {
        const n = Number(value);
        if (
          !Number.isFinite(n) ||
          (spec.type === "integer" && !Number.isSafeInteger(n)) ||
          n < (spec.minimum ?? -Infinity) ||
          n > (spec.maximum ?? Infinity)
        )
          throw new Error(label);
        return n;
      }
      if (
        value.length < (spec.minLength ?? 0) ||
        value.length > (spec.maxLength ?? 10000)
      )
        throw new Error(label);
      return value;
    });
    const details = [
      label,
      spec.description,
      spec.type === "integer"
        ? "Целое число"
        : spec.type === "number"
          ? "Число"
          : spec.format,
      spec.minimum !== undefined && "от " + spec.minimum,
      spec.maximum !== undefined && "до " + spec.maximum,
      spec.minLength !== undefined && "минимум символов " + spec.minLength,
      spec.maxLength !== undefined && "максимум символов " + spec.maxLength,
      spec.minItems !== undefined && "выбрать от " + spec.minItems,
      spec.maxItems !== undefined && "выбрать до " + spec.maxItems,
    ]
      .filter(Boolean)
      .join(" · ");
    return {
      id,
      mcpServer: request.serverName,
      optional: !required.includes(key),
      header: label.slice(0, 200),
      question: (index === 0 ? message + "\n" : "") + details,
      options: entries.map(({ label }) => ({ label })),
      multiSelect: spec.type === "array",
      allowOther: !entries.length,
    };
  });
  return {
    questions: questionsSchema.parse(questions),
    reply(answers: Record<string, string[]>) {
      const content = Object.fromEntries(
        fields
          .map(([key], i) => [key, decode.get(key)!(answers[questions[i].id])])
          .filter(([, value]) => value !== undefined),
      );
      return mcpDecision("accept", content);
    },
  };
}
