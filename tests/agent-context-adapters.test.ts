import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  startAgentTurn,
  type AgentAdapterOptions,
  type AdapterEvent,
} from "../src/server/agents/adapter.js";

const dirs: string[] = [];
const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
async function runTurn(
  provider: "codex" | "claude",
  fixture: object,
  sessionId = "root-session",
  resumedClaudeContext?: AgentAdapterOptions["resumedClaudeContext"],
  resumeSessionId = sessionId,
) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "miracle-context-")));
  dirs.push(cwd);
  const path = join(cwd, "messages.json");
  writeFileSync(path, JSON.stringify({ ...fixture, sessionId }));
  const events: AdapterEvent[] = [];
  const process = startAgentTurn({
    provider,
    command: `CODEX_HOME=${quote(join(cwd, "codex-home"))} FIXTURE_PROVIDER=${provider} FIXTURE_MESSAGES=${quote(path)} ${quote(globalThis.process.execPath)} ${quote(resolve("tests/fixtures/agents/context-provider.mjs"))}`,
    cwd,
    prompt: "Inspect context",
    ...("compact" in fixture ? { compact: true, resumeSessionId } : {}),
    ...(resumedClaudeContext ? { resumeSessionId, resumedClaudeContext } : {}),
    mcp: { url: "http://127.0.0.1/mcp", token: "fixture-token" },
    onEvent: (event) => events.push(event),
  });
  await expect(process.completion).resolves.toEqual({
    sessionId,
  });
  return events;
}
async function run(provider: "codex" | "claude", fixture: object) {
  return (await runTurn(provider, fixture)).filter(
    (event) => event.type === "context-usage",
  );
}
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

const codexUsage = (used: unknown, window: unknown = 4000, params = {}) => ({
  method: "thread/tokenUsage/updated",
  params: {
    threadId: "root-session",
    turnId: "root-turn",
    tokenUsage: {
      last: { totalTokens: used },
      total: { totalTokens: 9_000_000 },
      modelContextWindow: window,
    },
    ...params,
  },
});
let responseNumber = 0;
const claudeMessage = (
  usage: unknown,
  model: unknown = "root-model",
  extra = {},
) => ({
  type: "assistant",
  message: { id: `response-${++responseNumber}`, model, usage, content: [] },
  ...extra,
});

describe("provider context telemetry", () => {
  it.each(["claude", "codex"] as const)("executes native /compact in a resumed %s session", async provider => {
    const events = await runTurn(provider, {
      compact: true,
      messages: [{ type: "system", subtype: "compact_boundary" }],
    });
    expect(events.filter(event => event.type === "context-compacted")).toHaveLength(1);
  });
  it("forwards compaction only from the active root turn across Codex protocol versions", async () => {
    const params = {
      threadId: "root-session",
      turnId: "root-turn",
      item: { type: "contextCompaction", id: "boundary" },
    };
    const events = await runTurn("codex", {
      messages: [
        { method: "item/completed", params: { ...params, turnId: "previous" } },
        {
          method: "thread/compacted",
          params: { ...params, threadId: "child" },
        },
        { method: "item/started", params },
        { method: "item/completed", params },
        { method: "thread/compacted", params },
      ],
    });
    expect(
      events.filter((event) => event.type === "context-compacted"),
    ).toHaveLength(1);
    const legacy = await runTurn("codex", {
      messages: [{ method: "thread/compacted", params }],
    });
    expect(
      legacy.filter((event) => event.type === "context-compacted"),
    ).toHaveLength(1);
  });

  it("counts the local Codex header on first telemetry and drops it on model reroute", async () => {
    const threadId = "019bc9b8-d93a-7ac6-9691-91bb3d33c146";
    const events = await runTurn(
      "codex",
      {
        localHeader: true,
        messages: [
          codexUsage(650, 4000, { threadId }),
          {
            method: "model/rerouted",
            params: { threadId, turnId: "root-turn", toModel: "next" },
          },
          codexUsage(600, 4000, { threadId }),
        ],
      },
      threadId,
    );
    const measurements = events.filter(
      (event) => event.type === "context-usage",
    );
    expect(measurements[0]).toHaveProperty("codexBaseInstructionTokens", 1);
    expect(measurements[1]).not.toHaveProperty("codexBaseInstructionTokens");
    expect(JSON.stringify(events)).not.toContain("LOCAL_PRIVATE_TRANSCRIPT");
  });

  it("uses latest Codex context, including early notifications, without cumulative spend or other turns", async () => {
    expect(
      await run("codex", {
        beforeStart: [codexUsage(640)],
        messages: [
          codexUsage(900, 8000, { threadId: "child-session" }),
          codexUsage(800, 8000, { turnId: "old-turn" }),
          codexUsage(480),
        ],
      }),
    ).toEqual([
      {
        type: "context-usage",
        usage: { provider: "codex", usedTokens: 640, contextWindow: 4000 },
      },
      {
        type: "context-usage",
        usage: { provider: "codex", usedTokens: 480, contextWindow: 4000 },
      },
    ]);
  });

  it("reports the root request's token components and effective model", async () => {
    const last = {
      totalTokens: 120,
      inputTokens: 100,
      cachedInputTokens: 50,
      cacheWriteInputTokens: 12,
      outputTokens: 20,
      reasoningOutputTokens: 10,
    };
    const [measurement] = await run("codex", {
      model: "thread-model",
      messages: [
        {
          method: "model/rerouted",
          params: {
            threadId: "root-session",
            turnId: "root-turn",
            toModel: "effective-model",
          },
        },
        codexUsage(120, 4000, {
          tokenUsage: { last, total: { totalTokens: 100000 } },
        }),
      ],
    });
    expect(measurement.usage).toEqual({
      provider: "codex",
      model: "effective-model",
      usedTokens: 120,
      tokenDetails: {
        inputTokens: 100,
        cachedInputTokens: 50,
        cacheCreationInputTokens: 12,
        outputTokens: 20,
        reasoningOutputTokens: 10,
      },
    });
  });

  it("keeps a valid Codex total even if optional details are invalid", async () => {
    const [measurement] = await run("codex", {
      model: "thread-model",
      messages: [
        codexUsage(30, 4000, {
          tokenUsage: {
            last: {
              totalTokens: 30,
              inputTokens: 22,
              outputTokens: 8,
              cachedInputTokens: 23,
              reasoningOutputTokens: -1,
            },
          },
        }),
      ],
    });
    expect(measurement.usage).toEqual({
      provider: "codex",
      model: "thread-model",
      usedTokens: 30,
      tokenDetails: { inputTokens: 22, outputTokens: 8 },
    });
  });

  it("accepts zero/over-limit Codex usage and leaves absent or invalid capacity unknown", async () => {
    expect(
      await run("codex", {
        messages: [
          codexUsage(0, null),
          codexUsage(5000, 4000),
          codexUsage(42, 0),
          codexUsage(43, 4.5),
          codexUsage(44, "4000"),
        ],
      }),
    ).toEqual([
      { type: "context-usage", usage: { provider: "codex", usedTokens: 0 } },
      {
        type: "context-usage",
        usage: { provider: "codex", usedTokens: 5000, contextWindow: 4000 },
      },
      { type: "context-usage", usage: { provider: "codex", usedTokens: 42 } },
      { type: "context-usage", usage: { provider: "codex", usedTokens: 43 } },
      { type: "context-usage", usage: { provider: "codex", usedTokens: 44 } },
    ]);
  });

  it("ignores malformed Codex measurements without breaking successful completion", async () => {
    expect(
      await run("codex", {
        messages: [
          ...[null, "10", -1, 1.5, Number.MAX_SAFE_INTEGER + 1].map((value) =>
            codexUsage(value),
          ),
          JSON.stringify(codexUsage("NONFINITE")).replace(
            '"NONFINITE"',
            "1e400",
          ),
          codexUsage(1, 4000, { tokenUsage: null }),
        ],
      }),
    ).toEqual([]);
  });

  it("reads a root context report over the control channel even when assistant usage is absent", async () => {
    const categories = [
      { name: "System prompt", tokens: 672, kind: "used" },
      { name: "Autocompact buffer", tokens: 1000, kind: "buffer" },
      { name: "Free space", tokens: 2328, kind: "free" },
      { name: "Deferred tools", tokens: 300, kind: "deferred" },
    ];
    const events = await run("claude", {
      messages: [
        claudeMessage({ input_tokens: 9090 }, "child-model", {
          agent_id: "child",
        }),
      ],
      result: { usage: { input_tokens: 700_000 } },
      context: {
        totalTokens: 672,
        maxTokens: 4000,
        model: "root-model",
        categories: [
          ...categories,
          { name: "broken", tokens: -4, kind: "used" },
        ],
        memoryFiles: [{ path: "private-path" }],
      },
    });
    expect(events).toEqual([
      {
        type: "context-usage",
        usage: {
          provider: "claude",
          model: "root-model",
          usedTokens: 672,
          contextWindow: 4000,
          categories,
        },
      },
    ]);
  });

  it.each(["exit", "silent", { totalTokens: -10, maxTokens: 4444 }])(
    "keeps the successful turn and latest root input when the control report is unavailable (%j)",
    async (context) => {
      const events = await run("claude", {
        messages: [
          { type: "system", subtype: "init", model: "root-model" },
          {
            type: "assistant",
            message: {
              usage: {
                input_tokens: 42,
                cache_creation_input_tokens: null,
                cache_read_input_tokens: 8,
              },
              content: [],
            },
          },
        ],
        result: { modelUsage: { "root-model": { contextWindow: 4000 } } },
        context,
      });
      expect(events.at(-1)).toMatchObject({
        usage: {
          model: "root-model",
          usedTokens: 50,
          contextWindow: 4000,
          tokenDetails: { inputTokens: 50, cachedInputTokens: 8 },
        },
        refresh: true,
      });
    },
  );

  it.each(["2.1.256", null])(
    "uses only the stream on a Claude CLI without known local summary support (%s)",
    async (claudeVersion) => {
      const events = await run("claude", {
        claudeVersion,
        messages: [claudeMessage({ input_tokens: 123 })],
        context: { totalTokens: 900, maxTokens: 4000, model: "root-model" },
      });
      expect(events).toHaveLength(1);
      expect(events[0]?.usage.usedTokens).toBe(123);
    },
  );

  it("uses the current Claude report for occupancy and its last-root API usage for request counts", async () => {
    const report = {
      totalTokens: 700,
      maxTokens: 5000,
      model: "root-model",
      categories: [],
    };
    const messages = [claudeMessage({ input_tokens: 40, output_tokens: 2 })];
    const observed = await run("claude", { messages, context: report });
    expect(observed.at(-1)?.usage).toEqual({
      provider: "claude",
      usedTokens: 700,
      contextWindow: 5000,
      model: "root-model",
      categories: [],
      tokenDetails: { inputTokens: 40, outputTokens: 2 },
    });
    const native = await run("claude", {
      messages,
      context: {
        ...report,
        apiUsage: {
          input_tokens: 50,
          cache_read_input_tokens: 100,
          output_tokens: 8,
        },
      },
    });
    expect(native.at(-1)?.usage.tokenDetails).toEqual({
      inputTokens: 150,
      cachedInputTokens: 100,
      outputTokens: 8,
    });
    const changed = await run("claude", {
      messages,
      context: { ...report, model: "another-model" },
    });
    expect(changed.at(-1)?.usage.tokenDetails).toBeUndefined();
  });

  it("counts a full Claude tool result and resets attribution only at root compaction boundaries", async () => {
    const events = await runTurn("claude", {
      messages: [
        {
          type: "assistant",
          message: {
            content: [
              { type: "tool_use", id: "tool-1", name: "Read", input: {} },
            ],
          },
        },
        {
          type: "user",
          message: {
            content: [
              {
                type: "tool_result",
                tool_use_id: "tool-1",
                content: "SELECT 1; ".repeat(6000),
              },
            ],
          },
        },
        {
          type: "system",
          subtype: "compact_boundary",
          parent_tool_use_id: "child",
        },
        { type: "system", subtype: "compact_boundary" },
      ],
    });
    const action = events.find(
      (e) => e.type === "action" && e.details?.phase === "completed",
    );
    expect(
      action?.type === "action" && action.details?.contextResultTokens,
    ).toBeGreaterThan(6000);
    expect(events.filter((e) => e.type === "context-compacted")).toHaveLength(
      1,
    );
  });

  it("uses latest Claude root input including cache, with capacity only from its model", async () => {
    expect(
      await run("claude", {
        messages: [
          claudeMessage({
            input_tokens: 100,
            cache_creation_input_tokens: 200,
            cache_read_input_tokens: 300,
            output_tokens: 900,
          }),
          claudeMessage({
            input_tokens: 10,
            cache_creation_input_tokens: 20,
            cache_read_input_tokens: 30,
            output_tokens: 800,
          }),
          claudeMessage({ input_tokens: 999 }, "child-model", {
            parent_tool_use_id: "child-tool",
          }),
          claudeMessage({ input_tokens: 998 }, "child-model", {
            agent_id: "child",
          }),
        ],
        result: {
          usage: { input_tokens: 500_000 },
          modelUsage: {
            "child-model": { inputTokens: 900_000, contextWindow: 8000 },
            "root-model": { inputTokens: 700_000, contextWindow: 4000 },
          },
        },
      }),
    ).toEqual([
      {
        type: "context-usage",
        usage: {
          provider: "claude",
          usedTokens: 600,
          model: "root-model",
          tokenDetails: {
            inputTokens: 600,
            cacheCreationInputTokens: 200,
            cachedInputTokens: 300,
            outputTokens: 900,
          },
        },
      },
      {
        type: "context-usage",
        usage: {
          provider: "claude",
          usedTokens: 60,
          model: "root-model",
          tokenDetails: {
            inputTokens: 60,
            cacheCreationInputTokens: 20,
            cachedInputTokens: 30,
            outputTokens: 800,
          },
        },
      },
      {
        type: "context-usage",
        refresh: true,
        usage: {
          provider: "claude",
          usedTokens: 60,
          model: "root-model",
          contextWindow: 4000,
          tokenDetails: {
            inputTokens: 60,
            cacheCreationInputTokens: 20,
            cachedInputTokens: 30,
            outputTokens: 800,
          },
        },
      },
    ]);
  });

  it("retains Claude's root model from message_start while ignoring child streams", async () => {
    expect(
      await run("claude", {
        messages: [
          {
            type: "stream_event",
            event: {
              type: "message_start",
              message: { id: "response", model: "stream-model" },
            },
          },
          {
            type: "stream_event",
            agent_id: "child",
            event: {
              type: "message_start",
              message: { model: "child-model", usage: { input_tokens: 999 } },
            },
          },
          {
            type: "assistant",
            message: {
              id: "response",
              usage: { input_tokens: 0, cache_read_input_tokens: 20 },
              content: [],
            },
          },
        ],
        result: {
          modelUsage: {
            "stream-model": { contextWindow: 4000 },
            "child-model": { contextWindow: 8000 },
          },
        },
      }),
    ).toEqual([
      {
        type: "context-usage",
        usage: {
          provider: "claude",
          usedTokens: 20,
          model: "stream-model",
          tokenDetails: { inputTokens: 20, cachedInputTokens: 20 },
        },
      },
      {
        type: "context-usage",
        refresh: true,
        usage: {
          provider: "claude",
          usedTokens: 20,
          model: "stream-model",
          contextWindow: 4000,
          tokenDetails: { inputTokens: 20, cachedInputTokens: 20 },
        },
      },
    ]);
  });

  it("retains Claude stream input usage without adding output deltas", async () => {
    expect(
      await run("claude", {
        messages: [
          {
            type: "stream_event",
            event: {
              type: "message_start",
              message: {
                id: "stream",
                model: "root-model",
                usage: {
                  input_tokens: 10,
                  cache_creation_input_tokens: 20,
                  cache_read_input_tokens: 30,
                },
              },
            },
          },
          {
            type: "stream_event",
            event: { type: "message_delta", usage: { output_tokens: 1000 } },
          },
          {
            type: "result",
            agent_id: "child",
            subtype: "success",
            is_error: false,
            modelUsage: { "root-model": { contextWindow: 9000 } },
          },
        ],
        result: { modelUsage: { "root-model": { contextWindow: 4000 } } },
      }),
    ).toEqual([
      {
        type: "context-usage",
        usage: {
          provider: "claude",
          usedTokens: 60,
          model: "root-model",
          tokenDetails: {
            inputTokens: 60,
            cacheCreationInputTokens: 20,
            cachedInputTokens: 30,
          },
        },
      },
      {
        type: "context-usage",
        refresh: true,
        usage: {
          provider: "claude",
          usedTokens: 60,
          model: "root-model",
          tokenDetails: {
            inputTokens: 60,
            cacheCreationInputTokens: 20,
            cachedInputTokens: 30,
            outputTokens: 1000,
          },
        },
      },
      {
        type: "context-usage",
        refresh: true,
        usage: {
          provider: "claude",
          usedTokens: 60,
          model: "root-model",
          contextWindow: 4000,
          tokenDetails: {
            inputTokens: 60,
            cacheCreationInputTokens: 20,
            cachedInputTokens: 30,
            outputTokens: 1000,
          },
        },
      },
    ]);
  });

  it("does not infer a Claude root model even from a single result model", async () => {
    const events = await run("claude", {
      messages: [
        {
          type: "assistant",
          message: { id: "response", content: [], usage: { input_tokens: 42 } },
        },
      ],
      result: { modelUsage: { "only-model": { contextWindow: 4000 } } },
    });
    expect(events.length).toBeGreaterThan(0);
    expect(
      events.every(
        (event) =>
          event.type === "context-usage" &&
          event.usage.model === undefined &&
          event.usage.contextWindow === undefined,
      ),
    ).toBe(true);
  });

  it.each([
    undefined,
    { input_tokens: 1, cache_read_input_tokens: 10, output_tokens: 1 },
  ])(
    "keeps the final corrected stream counters when the initial usage is %j",
    async (initial) => {
      const start = { id: "corrected", model: "root-model", usage: initial };
      const events = await run("claude", {
        messages: [
          {
            type: "stream_event",
            event: { type: "message_start", message: start },
          },
          {
            type: "stream_event",
            event: {
              type: "message_delta",
              usage: {
                input_tokens: 4,
                cache_read_input_tokens: 20,
                output_tokens: 10,
              },
            },
          },
          { type: "assistant", message: { ...start, content: [] } },
        ],
      });
      expect(events.length).toBeGreaterThan(0);
      expect(events.at(-1)?.usage).toMatchObject({
        usedTokens: 24,
        tokenDetails: {
          inputTokens: 24,
          cachedInputTokens: 20,
          outputTokens: 10,
        },
      });
    },
  );

  it.each(["root-model", "new-model"])(
    "keeps the previous measurement only on the same model while %s has no counters",
    async (model) => {
      const events = await runTurn("claude", {
        messages: [
          claudeMessage({ input_tokens: 11 }),
          {
            type: "stream_event",
            event: { type: "message_start", message: { id: "new-id", model } },
          },
        ],
        result: { modelUsage: { "root-model": { contextWindow: 9000 } } },
        context: { model, totalTokens: 500, maxTokens: 4000, apiUsage: null },
      });
      const samples = events.filter(
        (e) => e.type === "context-usage" || e.type === "context-invalidated",
      );
      expect(
        samples.map((e) =>
          e.type === "context-usage" ? e.usage.usedTokens : e.type,
        ),
      ).toEqual(
        model === "root-model"
          ? [11, 11, 500]
          : [11, "context-invalidated", 500],
      );
      expect(samples.at(-1)).not.toHaveProperty("usage.tokenDetails");
    },
  );

  it("keeps live stream input across zero placeholders and accepts a smaller real measurement", async () => {
    const root = { id: "stream", model: "root-model" };
    const events = await run("claude", {
      messages: [
        {
          type: "stream_event",
          event: {
            type: "message_start",
            message: {
              ...root,
              usage: { input_tokens: 20, cache_read_input_tokens: 3000 },
            },
          },
        },
        {
          type: "stream_event",
          event: {
            type: "message_delta",
            usage: {
              input_tokens: 0,
              cache_read_input_tokens: 0,
              output_tokens: 17,
            },
          },
        },
        {
          type: "assistant",
          message: { ...root, usage: { input_tokens: 0 }, content: [] },
        },
        claudeMessage({ input_tokens: 0, output_tokens: 1 }),
        claudeMessage({ input_tokens: 15, cache_creation_input_tokens: 100 }),
      ],
      context: { totalTokens: 0, maxTokens: 4000, model: "root-model" },
    });
    expect(events.map((e) => e.usage.usedTokens)).toEqual([
      3020, 3020, 115, 115,
    ]);
    expect(events[1]?.usage.tokenDetails?.outputTokens).toBe(17);
    expect(events.at(-1)?.usage.contextWindow).toBe(4000);
  });

  it("uses a live summary window for the latest root and following requests while continuing the turn", async () => {
    const events = await runTurn("claude", {
      messages: [claudeMessage({ input_tokens: 420 })],
      liveContext: {
        beforeResponse: [claudeMessage({ input_tokens: 452 })],
        report: {
          totalTokens: 200,
          maxTokens: 4000,
          model: "root-model",
          categories: [],
        },
        afterResponse: [claudeMessage({ input_tokens: 500 })],
      },
    });
    expect(
      events
        .filter((e) => e.type === "context-usage")
        .map((e) => [e.usage.usedTokens, e.usage.contextWindow]),
    ).toEqual([
      [420, undefined],
      [452, undefined],
      [452, 4000],
      [500, 4000],
    ]);
    expect(events.at(-1)).toMatchObject({ type: "message", text: "Finished" });
  });

  it("discards a late live report crossing a compaction boundary", async () => {
    const events = await runTurn("claude", {
      messages: [claudeMessage({ input_tokens: 420 })],
      liveContext: {
        beforeResponse: [{ type: "system", subtype: "compact_boundary" }],
        report: { totalTokens: 300, maxTokens: 4000, model: "root-model" },
      },
    });
    expect(
      events
        .filter((e) => e.type === "context-usage")
        .map((e) => e.usage.usedTokens),
    ).toEqual([420]);
    expect(events).toContainEqual({ type: "context-compacted" });
    expect(events.at(-1)).toMatchObject({ type: "message", text: "Finished" });
  });

  it("withholds placeholder-only telemetry until a positive native report arrives", async () => {
    const events = await run("claude", {
      messages: [claudeMessage({ input_tokens: 0, output_tokens: 8 })],
      liveContext: {
        report: { totalTokens: 610, maxTokens: 4000, model: "root-model" },
      },
    });
    expect(events.map((e) => e.usage.usedTokens)).toEqual([610]);
    expect(events[0]?.usage.tokenDetails).toBeUndefined();
  });

  it("accepts measured assistant replay after placeholder start and delta for the same request", async () => {
    const root = { id: "stream", model: "root-model" };
    const zero = {
      input_tokens: 0,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
    };
    const events = await run("claude", {
      messages: [
        {
          type: "stream_event",
          event: { type: "message_start", message: { ...root, usage: zero } },
        },
        {
          type: "stream_event",
          event: {
            type: "message_delta",
            usage: { ...zero, output_tokens: 8 },
          },
        },
        {
          type: "assistant",
          message: {
            ...root,
            content: [],
            usage: { input_tokens: 15, cache_read_input_tokens: 400 },
          },
        },
      ],
    });
    expect(events.map((e) => e.usage.usedTokens)).toEqual([415]);
    expect(events[0]?.usage.tokenDetails?.outputTokens).toBe(8);
  });

  it("applies a live summary under the effective root model when init announced an alias", async () => {
    const events = await run("claude", {
      messages: [{ type: "system", subtype: "init", model: "sonnet" }],
      liveContext: {
        report: { totalTokens: 330, maxTokens: 8000, model: "full-model" },
        afterResponse: [
          claudeMessage({}, "full-model"),
          claudeMessage({ input_tokens: 540 }, "full-model"),
        ],
      },
    });
    expect(
      events.map((e) => [e.usage.usedTokens, e.usage.contextWindow]),
    ).toEqual([
      [330, 8000],
      [540, 8000],
    ]);
  });

  it("uses the saved window on resume and drops it when the root model changes before reporting counters", async () => {
    const stream = await runTurn(
      "claude",
      {
        claudeVersion: "2.1.200",
        messages: [
          { type: "system", subtype: "init", model: "sonnet" },
          claudeMessage({ input_tokens: 0 }),
          claudeMessage({ input_tokens: 340 }),
          claudeMessage({ input_tokens: 0 }, "next-model"),
          claudeMessage({ input_tokens: 145 }, "next-model"),
        ],
      },
      "root-session",
      { model: "root-model", contextWindow: 4000 },
    );
    expect(
      stream
        .filter(
          (e) => e.type === "context-invalidated" || e.type === "context-usage",
        )
        .map((e) =>
          e.type === "context-invalidated"
            ? e.type
            : [e.usage.usedTokens, e.usage.contextWindow],
        ),
    ).toEqual([[340, 4000], "context-invalidated", [145, undefined]]);
    const changed = await runTurn(
      "claude",
      {
        messages: [claudeMessage({}, "next-model")],
      },
      "root-session",
      { model: "root-model", contextWindow: 4000 },
    );
    expect(changed).toContainEqual({ type: "context-invalidated" });
  });

  it("discards saved capacity when Claude initializes a different native session", async () => {
    const stream = await runTurn(
      "claude",
      { messages: [claudeMessage({ input_tokens: 70 })] },
      "root-session",
      { model: "root-model", contextWindow: 4000 },
      "stale-session",
    );
    const sample = stream.find((e) => e.type === "context-usage");
    expect(sample?.usage.usedTokens).toBe(70);
    expect(sample?.usage.contextWindow).toBeUndefined();
  });

  it("requests the new root model's capacity during a resumed turn after the initial window was already known", async () => {
    const stream = await runTurn(
      "claude",
      {
        messages: [claudeMessage({ input_tokens: 300 })],
        liveContext: {
          delayedMessages: [claudeMessage({ input_tokens: 245 }, "next-model")],
          report: { totalTokens: 330, maxTokens: 8000, model: "next-model" },
        },
      },
      "root-session",
      { model: "root-model", contextWindow: 4000 },
    );
    expect(
      stream
        .filter((e) => e.type === "context-usage")
        .map((e) => [e.usage.usedTokens, e.usage.contextWindow]),
    ).toEqual([
      [300, 4000],
      [245, undefined],
      [245, 8000],
    ]);
  });

  it("keeps the last actual Claude request when the CLI emits a synthetic assistant message", async () => {
    const events = await run("claude", {
      claudeVersion: "2.1.200",
      messages: [
        claudeMessage({ input_tokens: 120 }, "root-model"),
        claudeMessage({ input_tokens: 0, output_tokens: 0 }, "<synthetic>"),
      ],
      result: { modelUsage: { "root-model": { contextWindow: 8000 } } },
    });
    expect(events.map((e) => e.usage.usedTokens)).toEqual([120, 120]);
    expect(events.at(-1)?.usage.contextWindow).toBe(8000);
  });

  it.each([
    {},
    { "other-model": { contextWindow: 8000 } },
    { "root-model": { contextWindow: -1 } },
    { "root-model": { contextWindow: Number.MAX_SAFE_INTEGER + 1 } },
  ])(
    "does not infer Claude capacity from absent, unrelated or invalid model usage: %j",
    async (modelUsage) => {
      const events = await run("claude", {
        messages: [claudeMessage({ input_tokens: 42 })],
        result: { modelUsage },
      });
      expect(events.length).toBeGreaterThan(0);
      expect(
        events.every(
          (event) =>
            event.type === "context-usage" &&
            event.usage.usedTokens === 42 &&
            event.usage.contextWindow === undefined,
        ),
      ).toBe(true);
    },
  );

  it("ignores invalid Claude usage without turning cumulative results into a context measurement", async () => {
    expect(
      await run("claude", {
        messages: [
          ...[
            null,
            {},
            { input_tokens: -1 },
            { input_tokens: "10" },
            { input_tokens: 1.5 },
            { input_tokens: 5, cache_read_input_tokens: -1 },
            {
              input_tokens: Number.MAX_SAFE_INTEGER,
              cache_creation_input_tokens: 1,
            },
          ].map((usage) => claudeMessage(usage)),
          JSON.stringify(claudeMessage({ input_tokens: "NONFINITE" })).replace(
            '"NONFINITE"',
            "1e400",
          ),
        ],
        result: {
          usage: { input_tokens: 9000 },
          modelUsage: {
            "root-model": { inputTokens: 9000, contextWindow: 4000 },
          },
        },
      }),
    ).toEqual([]);
  });

  it.each(["codex", "claude"] as const)(
    "%s older protocol completes with no telemetry",
    async (provider) => {
      expect(await run(provider, {})).toEqual([]);
    },
  );
});
