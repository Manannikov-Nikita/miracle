import { expect, it } from "vitest";
import { estimateContextText } from "../src/server/agents/context-tokenizer.js";

it.each([
  ["", 0],
  ["Привет, мир!", 5],
  ["0123456789", 4],
  ["😀", 1],
  ["<|endoftext|>", 7],
])("counts %j as ordinary text with o200k_base", (text, expected) => {
  expect(estimateContextText(text)).toBe(expected);
});

it("counts long tool output without splitting supplementary Unicode characters", () => {
  const block = "x".repeat(16_383);
  expect(estimateContextText(block + "😀")).toBe(
    estimateContextText(block) + estimateContextText("😀"),
  );
  expect(estimateContextText("x".repeat(1_048_576))).toBe(131_072);
});
