import { expect, it } from "vitest";
import { mcpElicitation } from "../src/server/agents/mcp-elicitation";
import { questionAnswers } from "../src/server/agents/interactions";

const base = { serverName: "reports", message: "Параметры отчёта" };
it("decodes titled options, multiple selections and omitted optional values", () => {
  const form = mcpElicitation({
    ...base,
    mode: "form",
    requestedSchema: {
      type: "object",
      properties: {
        region: { type: "string", oneOf: [{ const: "r", title: "Район" }] },
        months: {
          type: "array",
          items: {
            type: "string",
            anyOf: [
              { const: "jan", title: "Январь" },
              { const: "feb", title: "Февраль" },
            ],
          },
        },
        extra: { type: "string" },
      },
      required: ["region", "months"],
    },
  });
  const values = {
    field0: ["Район"],
    field1: ["Февраль", "Январь"],
    field2: [],
  };
  const answers = questionAnswers(form.questions!, { answers: values });
  expect(form.reply!(answers)).toEqual({
    action: "accept",
    content: { region: "r", months: ["feb", "jan"] },
    _meta: null,
  });
  expect(() =>
    questionAnswers(form.questions!, { answers: { ...values, field1: [] } }),
  ).toThrow();
  expect(questionAnswers(form.questions!, { answers: {} })).toEqual({});
});
it("requires a user decision for URL requests and rejects credentials", () => {
  const request = {
    ...base,
    mode: "url",
    url: "https://reports.test/continue",
  };
  const result = mcpElicitation(request);
  expect(result.questions![0].url).toBe(request.url);
  expect(result.reply!({ link: ["Продолжить"] })).toEqual({
    action: "accept",
    content: null,
    _meta: null,
  });
  for (const url of [
    "https://user:pass@example.org",
    "javascript:alert(1)",
    "http://example.org",
  ])
    expect(() => mcpElicitation({ ...request, url })).toThrow();
  expect(() =>
    mcpElicitation({
      ...base,
      mode: "form",
      requestedSchema: {
        type: "object",
        properties: { api_key: { type: "string" } },
      },
    }),
  ).toThrow();
});
