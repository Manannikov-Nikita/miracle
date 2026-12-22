// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import AgentWidget from "../src/client/agents/AgentWidget";
import {
  formatInlineWidget,
  parseInlineWidget,
  type InlineWidget,
} from "../src/shared/inline-widget";
import { markdownWidgets } from "../src/shared/markdown-result-blocks";
const widget: InlineWidget = {
  view: "bars",
  title: "Динамика",
  unit: "шт.",
  series: [
    { label: "Январь", items: [{ label: "Город", value: 10 }] },
    { label: "Февраль", items: [{ label: "<script>", value: -42 }] },
  ],
};
it("switches series, renders inert text and copies reusable Markdown", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"),
    root = createRoot(host);
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  try {
    await act(async () => root.render(createElement(AgentWidget, { widget })));
    expect(host.textContent).toContain("10 шт.");
    await act(async () => host.querySelectorAll("button")[1].click());
    expect(host.textContent).toContain("-42 шт.");
    expect(host.querySelector("script")).toBeNull();
    await act(async () => host.querySelectorAll("button")[2].click());
    const source = writeText.mock.calls[0][0];
    expect([...markdownWidgets("# Отчёт\n\n" + source)]).toEqual([widget]);
    expect(parseInlineWidget(source)).toEqual(widget);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
it("invalid, nested and incomplete cards remain source", () => {
  const fence = formatInlineWidget(widget);
  for (const text of [
    fence.slice(0, -1),
    fence.replace("bars", "script"),
    fence
      .split("\n")
      .map((l) => "> " + l)
      .join("\n"),
  ])
    expect([...markdownWidgets(text)]).toEqual([]);
});
