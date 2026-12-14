// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { NotebookMarkdown } from "../src/client/jupyter/NotebookMarkdown";
import { wikiCompletion } from "../src/client/markdown-wiki";

it("completes at the caret and preserves aliases, closing delimiters and following text", () => {
  const source = "См. [[про|мой отчёт]] и текст";
  expect(wikiCompletion(source, source.indexOf("о|"))).toEqual({
    start: 4, end: source.indexOf(" и текст"), query: "пр", alias: "|мой отчёт",
  });
  expect(wikiCompletion(source, source.indexOf("мой"))).toBeUndefined();
  expect(wikiCompletion("text [[", 7)?.query).toBe("");
  expect(wikiCompletion("[[go]", 4)?.end).toBe(5);
  expect(wikiCompletion("[[go and text", 4)?.end).toBe(4);
  for (const text of ["\\[[go", "`[[go`", "$[[go$", "[see [[go](page)", "~~~\n[[go", "    [[go"]) {
    expect(wikiCompletion(text, text.indexOf("go") + 2)).toBeUndefined();
  }
});

it("opens the literal wiki target from the notebook without using the alias as a path", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const onOpenWiki = vi.fn();
  const source = "См. **[[ отчёты/_май_ 2026.ipynb | Итоги мая ]]**, [[../source.sql]] и [[project:readme.md]].";
  try {
    await act(async () => root.render(createElement(NotebookMarkdown, { source, onOpenWiki })));
    const buttons = host.querySelectorAll<HTMLButtonElement>("button.jupyter-markdown-link");
    expect([...buttons].map((button) => button.textContent)).toEqual(["Итоги мая", "source.sql", "readme.md"]);
    expect(buttons[0].title).toBe("отчёты/_май_ 2026.ipynb");
    expect(onOpenWiki).not.toHaveBeenCalled();
    buttons[0].click();
    buttons[1].dispatchEvent(new MouseEvent("click", { bubbles: true, altKey: true }));
    expect(onOpenWiki.mock.calls).toEqual([
      ["отчёты/_май_ 2026.ipynb", false],
      ["../source.sql", true],
    ]);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("keeps Markdown escapes, code, math, ordinary links and incomplete links out of wiki navigation", () => {
  const source = [
    "\\[[skip.sql]] and `[[inline]]` and $[[math]]$",
    "```text\n[[block]]\n```",
    "[go [[label]]](https://example.org) and [other](other.ipynb)",
    "[[ |empty]] and [[unfinished",
    "[[ok.sql|<img src=x onerror=alert(1)>]]",
  ].join("\n\n");
  const html = renderToStaticMarkup(createElement(NotebookMarkdown, {
    source,
    onOpenWiki: vi.fn(),
    onOpen: vi.fn(),
  }));
  const doc = new DOMParser().parseFromString(html, "text/html");
  expect(doc.querySelector("a")?.textContent).toBe("go [[label]]");
  expect(doc.querySelector("code")?.textContent).toBe("[[inline]]");
  expect(doc.querySelector("pre")?.textContent).toContain("[[block]]");
  expect(doc.querySelector("img, [onerror]")).toBeNull();
  expect([...doc.querySelectorAll("button")].map((button) => button.textContent)).toEqual([
    "other", "<img src=x onerror=alert(1)>",
  ]);
});

it("preserves source text when the markdown view cannot open wiki links", () => {
  const source = "[[notebook.ipynb|Notebook]]";
  expect(renderToStaticMarkup(createElement(NotebookMarkdown, { source }))).toContain(source);
});
