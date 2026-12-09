import { describe, expect, it } from "vitest";
import { resolve } from "node:path";
import { startClaudeTurn } from "../src/server/agents/claude.js";

function launch(scenario: string) {
  const messages: string[] = [];
  let observed!: () => void;
  const secondAnswer = new Promise<void>((resolve) => {
    observed = resolve;
  });
  const process = startClaudeTurn({
    provider: "claude",
    command: `FIXTURE_WAIT=${scenario} node "${resolve("tests/fixtures/agents/claude-background.mjs")}"`,
    cwd: ".",
    prompt: "Run job",
    mcp: { url: "http://127.0.0.1/mcp", token: "fixture" },
    onEvent(event) {
      if (event.type !== "message") return;
      messages.push(event.text);
      if (event.text === "Second answer") observed();
    },
  });
  return { process, messages, secondAnswer };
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
    const { process, secondAnswer, messages } = launch("steer");
    await secondAnswer;
    await process.steer!({ prompt: "Other work", clientRequestId: "changed" });
    await process.completion;
    expect(messages).toContain("Steer received");
  });
  it("cancels the native wait immediately", async () => {
    const { process, secondAnswer } = launch("cancel");
    await secondAnswer;
    const stopped = expect(process.completion).rejects.toMatchObject({
      code: "AGENT_CANCELLED",
    });
    await process.cancel();
    await stopped;
  });
});
