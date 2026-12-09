import { expect, it } from "vitest";
import { highlightMarkdownCode } from "../src/client/markdown-code-highlight";

it("preserves UTF-16 offsets after an astral character and CRLF", () => {
  const code = '# 🐍\r\nvalue = "sample"';
  const string = highlightMarkdownCode("PYTHON3 extra", code).find(
    (token) => token.className === "md-code-string",
  );
  expect(string && code.slice(string.from, string.to)).toBe('"sample"');
});

it("keeps explicit plain or unknown labels and ordinary prose uncolored", () => {
  for (const language of ["plain", "text", "unknown", "miracle-result"])
    expect(
      highlightMarkdownCode(language, "SELECT count(*) FROM orders"),
    ).toEqual([]);
  expect(highlightMarkdownCode("", "Сводка заказов за первую неделю")).toEqual(
    [],
  );
});

it.each(["print('hello')", "import pandas as pd", "SELECT 1;"])(
  "recognizes a short unlabelled snippet: %s",
  (source) => {
    expect(highlightMarkdownCode("", source).length).toBeGreaterThan(0);
  },
);

it("bounds both grammar input and dense token output", () => {
  expect(highlightMarkdownCode("python", "x = 123\n".repeat(8192))).toEqual([]);
  expect(highlightMarkdownCode("json", "[" + "1,".repeat(3000) + "0]")).toEqual(
    [],
  );
});
