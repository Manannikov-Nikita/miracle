import { describe, expect, it } from "vitest";
import { z } from "zod";
import { textStyleSchema, textStyleRunSchema } from "../src/shared/text-style";
import type { ActiveAgent } from "../src/server/agents/manager.js";
import {
  queryReceipt,
  readDiagnostic,
  toolDiagnostic,
} from "../src/server/agents/tool-diagnostics.js";
import { ConnectionDiagnosticError } from "../src/server/connectionErrors.js";
import type { QueryRun } from "../src/shared/types.js";

const owner = () => ({ token: "SYNTHETIC_ACTIVE_TOKEN" }) as ActiveAgent;
function allText(actor: ActiveAgent, diagnosticId: string) {
  let text = "",
    offset: number | null = 0;
  while (offset !== null) {
    const page = readDiagnostic(actor, { diagnosticId, offset, limit: 777 });
    expect(page.text.length).toBeLessThanOrEqual(777);
    expect(page.text.isWellFormed()).toBe(true);
    text += page.text;
    offset = page.nextOffset;
  }
  return text;
}

describe("MCP diagnostics", () => {
  it("returns a short actionable error with parser location and engine identifiers", () => {
    const error = new ConnectionDiagnosticError(
      "Unexpected token",
      "ENGINE_QUERY_ERROR",
      "Code: 62. Failed at position 17 (line 2, column 4).",
    );
    expect(toolDiagnostic(owner(), error)).toEqual({
      error:
        "Unexpected token\nCode: 62. Failed at position 17 (line 2, column 4).",
      code: "ENGINE_QUERY_ERROR",
      engineCode: "62",
      position: { line: 2, column: 4, offset: 17 },
    });
    const parsed = z
      .object({ limit: z.number().max(5), offset: z.number() })
      .safeParse({ limit: 10, offset: "USER_INPUT_SHOULD_STAY_PRIVATE" });
    if (parsed.success) throw new Error("Expected validation failure");
    const diagnostic = toolDiagnostic(owner(), parsed.error);
    expect(diagnostic.code).toBe("VALIDATION_ERROR");
    expect(diagnostic.error).toContain("maximum 5");
    expect(diagnostic.error).toContain("offset: expected number");
    expect(diagnostic.error).not.toContain("USER_INPUT_SHOULD_STAY_PRIVATE");
  });

  it("points board authors to the palette without echoing invalid role names", () => {
    const result = textStyleSchema.safeParse({ textColor: "role:PRIVATE" });
    if (result.success) throw Error("Expected invalid color role");
    const message = toolDiagnostic(owner(), result.error, "board_patch").error;
    expect(message).toContain("get_color_palette");
    expect(message).toContain("#RRGGBB");
    expect(message).not.toContain("PRIVATE");
  });

  it("shows allowed text fields without reflecting unknown keys", () => {
    const result = z
      .object({ textStyle: textStyleSchema, textRuns: z.array(textStyleRunSchema) })
      .safeParse({
        textStyle: { PRIVATE_STYLE: 1 },
        textRuns: [{ start: 0, end: 3, bold: true, PRIVATE_RUN: true }],
      });
    if (result.success) throw Error("Expected invalid text style");
    const diagnostic = toolDiagnostic(owner(), result.error, "board_patch");
    expect(diagnostic.error).toContain("fontFamily");
    expect(diagnostic.error).toContain("start, end");
    expect(diagnostic.error).not.toContain("PRIVATE");
  });

  it("gives board agents the valid operation choices and hides authored record keys", () => {
    const operation = z.discriminatedUnion("type", [
      z.object({ type: z.literal("place") }),
      z.object({ type: z.literal("move") }),
    ]);
    const result = z.object({ operations: z.array(operation) }).safeParse({
      operations: [{ type: "PRIVATE_VALUE" }],
    });
    if (result.success) throw new Error("Expected invalid discriminator");
    const diagnostic = toolDiagnostic(owner(), result.error, "board_spatial");
    expect(diagnostic.error).toContain("operations[0].type");
    expect(diagnostic.error).toContain("place");
    expect(diagnostic.error).toContain("move");
    expect(diagnostic.error).not.toContain("PRIVATE_VALUE");

    const chart = z
      .object({ seriesColors: z.record(z.string(), z.string()) })
      .safeParse({ seriesColors: { PRIVATE_SERIES_NAME: 3 } });
    if (chart.success) throw new Error("Expected invalid series color");
    const details = toolDiagnostic(owner(), chart.error, "board_patch");
    expect(details.error).toContain("seriesColors");
    expect(details.error).not.toContain("PRIVATE_SERIES_NAME");
  });

  it("retains a bounded, sanitized head and tail, using handles local to each task", () => {
    const actor = owner();
    const raw = [
      "Initial parse error - password=PASSWORD_SENTINEL",
      "https://alice:URL_SECRET@fixture.invalid/db",
      "Authorization: Bearer AUTH_SECRET",
      "Cookie: session=COOKIE_1; user=COOKIE_2",
      'api_key: "API_KEY_SENTINEL"',
      actor.token,
      "-----BEGIN PRIVATE KEY-----\nPRIVATE_SENTINEL\n-----END PRIVATE KEY-----",
      "🚀".repeat(18000),
      "PRIVATE_MIDDLE_SHOULD_BE_OMITTED",
      "🚀".repeat(18000),
      "Unexpected final input at line 12:34, position 505. token=TAIL_SENTINEL",
    ].join("\n");
    const result = toolDiagnostic(actor, new Error(raw));
    expect(result.error.length).toBeLessThanOrEqual(400);
    expect(result.diagnosticTruncated).toBe(true);
    expect(result.position).toEqual({ line: 12, column: 34, offset: 505 });
    const text = allText(actor, result.diagnosticId!);
    expect(text.length).toBe(result.diagnosticLength);
    expect(text.length).toBeLessThanOrEqual(65536);
    expect(text).toContain("Initial parse error");
    expect(text).toContain("[... diagnostic middle omitted ...]");
    expect(text).toContain("Unexpected final input");
    expect(text).not.toMatch(
      /SENTINEL|COOKIE_[12]|AUTH_SECRET|URL_SECRET|PRIVATE_MIDDLE|ACTIVE_TOKEN/,
    );
    expect(toolDiagnostic(actor, new Error(raw)).diagnosticId).toBe(
      result.diagnosticId,
    );
    expect(() =>
      readDiagnostic(owner(), { diagnosticId: result.diagnosticId }),
    ).toThrow("Diagnostic unavailable");
  });

  it("returns compact batch progress and retrieves the complete sanitized failure on demand", () => {
    const actor = owner();
    const diagnostic = "Code: 417. line 7:11. " + "details ".repeat(1000);
    const run: QueryRun = {
      id: "run",
      status: "failed",
      startedAt: "now",
      source: { connectionId: "test", sql: "PRIVATE SQL BODY ".repeat(3500) },
      batch: {
        total: 501,
        completed: 501,
        succeeded: 500,
        failed: 1,
        attempt: 2,
        items: [
          ...Array.from({ length: 500 }, () => ({
            date: "2025-01-01",
            status: "completed" as const,
            attempts: 1,
          })),
          {
            date: "2025-01-02",
            status: "failed",
            attempts: 2,
            error: diagnostic,
          },
        ],
      },
    };
    const receipt = queryReceipt(actor, run);
    expect(Buffer.byteLength(JSON.stringify(receipt))).toBeLessThan(1100);
    expect(receipt).toMatchObject({
      status: "failed",
      engineCode: "417",
      position: { line: 7, column: 11 },
      batch: { failed: 1, failedDate: "2025-01-02" },
      diagnosticTruncated: false,
    });
    expect(receipt).not.toHaveProperty("source");
    expect(receipt.batch).not.toHaveProperty("items");
    expect(allText(actor, receipt.diagnosticId!)).toBe(diagnostic);
  });
});
