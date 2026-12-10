import { describe, expect, it } from "vitest";
import {
  formatMarkdownResult,
  insertMarkdownResult,
  parseMarkdownResult,
} from "../src/shared/markdown-result";
import { markdownResultIds } from "../src/shared/markdown-result-blocks";
import {
  markdownResultPosition,
  mapMarkdownPosition,
  parseMarkdownPreview,
  planMarkdownPreview,
} from "../src/client/board/markdown-live-preview";

const id = "00000000-0000-4000-8000-000000000001";
const block = {
  resultSetId: id,
  view: "chart" as const,
  chart: { kind: "line" as const, x: "c0", y: ["c1"], legend: true },
};
const fence = formatMarkdownResult(block);
describe("inline Markdown results", () => {
  it("round trips ordinary Markdown and validates the same chart options as boards", () => {
    const source = insertMarkdownResult("# A\n\nTail", block, 3);
    expect(source).toBe("# A\n\n" + fence + "\n\nTail");
    expect(parseMarkdownResult(fence)).toEqual(block);
    expect(
      parseMarkdownResult(fence.replace('"line"', '"bogus"')),
    ).toBeUndefined();
    const parts = planMarkdownPreview(
      source,
      new Set(),
      parseMarkdownPreview(source),
      true,
    );
    expect(parts.filter((part) => part.kind === "result")).toEqual([
      { kind: "result", from: 5, to: 5 + fence.length, result: block },
    ]);
    expect(
      planMarkdownPreview(source, new Set()).some(
        (part) => part.kind === "result",
      ),
    ).toBe(false);
  });
  it("embeds the selected palette in the Markdown source", () => {
    const result = {
      ...block,
      chart: {
        ...block.chart,
        customPalette: { id: "local", name: "Отчёт", colors: ["#123abc"] },
      },
    };
    expect(parseMarkdownResult(formatMarkdownResult(result))).toEqual(result);
  });
  it("preserves selected text, maps the caret across unsaved edits and leaves code blocks intact", () => {
    const saved = "Intro\n\nTail",
      draft = "Intro new\n\nTail";
    expect(mapMarkdownPosition(draft, saved, draft.indexOf("Tail"))).toBe(
      saved.indexOf("Tail"),
    );
    expect(markdownResultPosition("123456", 4)).toBe(4);
    expect(markdownResultPosition("```js\nfoo\n```", 7)).toBe(13);
    expect(markdownResultPosition("```js\nfoo", 7)).toBe(0);
  });
  it("renders and retains the same top-level blocks after lists and HTML comments", () => {
    for (const prefix of [
      "- nested\n  ```md\n  example\n  ```",
      "<!--\n```text\n-->",
    ]) {
      const source = insertMarkdownResult(prefix, block);
      expect([...markdownResultIds(source)]).toEqual([id]);
      expect(
        planMarkdownPreview(
          source,
          new Set(),
          parseMarkdownPreview(source),
          true,
        ).filter((part) => part.kind === "result"),
      ).toHaveLength(1);
    }
    const header = "---\nname: expenses";
    expect(() => markdownResultPosition(header)).toThrow(/метаданные/);
    const hidden = header + "\n" + fence;
    expect([...markdownResultIds(hidden)]).toEqual([]);
    expect(
      planMarkdownPreview(
        hidden,
        new Set(),
        parseMarkdownPreview(hidden),
        true,
      ).some((part) => part.kind === "result"),
    ).toBe(false);
    expect(markdownResultPosition(header + "\n---")).toBe(header.length + 4);
  });
  it("preserves ordinary code examples, incomplete source and the selected line for editing", () => {
    for (const source of [
      "````md\n" + fence + "\n````",
      "~~~\n" + fence + "\n~~~",
      fence.replace(id, "missing"),
      fence.slice(0, -3),
    ]) {
      expect([...markdownResultIds(source)]).toEqual([]);
      expect(
        planMarkdownPreview(
          source,
          new Set(),
          parseMarkdownPreview(source),
          true,
        ).some((part) => part.kind === "result"),
      ).toBe(false);
    }
    expect([...markdownResultIds(fence + "\n\n" + fence)]).toEqual([id]);
    expect(
      planMarkdownPreview(
        fence,
        new Set([2]),
        parseMarkdownPreview(fence),
        true,
      ).some((part) => part.kind === "result"),
    ).toBe(false);
  });
});
