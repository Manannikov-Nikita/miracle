import { describe, expect, it } from "vitest";
import { resolve } from "node:path";
import { startClaudeTurn } from "../src/server/agents/claude.js";

function launch(scenario: string) {
  const messages: string[] = [];
  let observed!: () => void;
  const nativeWait = new Promise<void>((resolve) => {
    observed = resolve;
  });
  const process = startClaudeTurn({
    provider: "claude",
    command: `FIXTURE_WAIT=${scenario} node "${resolve("tests/fixtures/agents/claude-background.mjs")}"`,
    cwd: ".",
    prompt: "Run job",
    mcp: { url: "http://127.0.0.1/mcp", token: "fixture" },
    onEvent(event) {
      if (event.type === "message") messages.push(event.text);
      // The assistant text can arrive before its structured result. Only the
      // second background-resumed event confirms entry into the native wait.
      if (event.type === "background-resumed" && !event.prompt) observed();
    },
  });
  return { process, messages, nativeWait };
}

describe("Claude native task notifications", () => {
  it.each(["receipt", "task-output"])(
    "preserves stdin for a polled job (%s) and consumes its native follow-up",
    async (scenario) => {
      const { process, messages } = launch(scenario);
      await process.completion;
      expect(messages).toEqual(["Second answer", "Observed terminal output"]);
    },
  );
  it("lets a deliberately unpolled service remain running", async () => {
    const { process, messages } = launch("daemon");
    await process.completion;
    expect(messages).toEqual(["Second answer"]);
  });
  it("accepts a user change of direction during the native wait", async () => {
    const { process, nativeWait, messages } = launch("steer");
    await nativeWait;
    await Promise.all([
      process.completion,
      process.steer!({ prompt: "Other work", clientRequestId: "changed" }),
    ]);
    expect(messages).toContain("Steer received");
  });
  it("cancels the native wait immediately", async () => {
    const { process, nativeWait } = launch("cancel");
    await nativeWait;
    const stopped = expect(process.completion).rejects.toMatchObject({
      code: "AGENT_CANCELLED",
    });
    await process.cancel();
    await stopped;
  });
});
