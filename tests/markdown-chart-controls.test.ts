// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import LegendPositionPicker from "../src/client/board/LegendPositionPicker";
import { readFileSync } from "node:fs";

afterEach(() => vi.unstubAllGlobals());

it("contains each absolute legend radio inside its own option when chart controls appear in Markdown", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const style = document.createElement("style");
  style.textContent = readFileSync("src/client/board/board.css", "utf8") + readFileSync("src/client/board/markdown-result.css", "utf8");
  document.head.append(style);
  const host = document.createElement("div");
  host.className = "md-result-settings";
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        createElement(LegendPositionPicker, { disabled: false, onChange() {} }),
      ),
    );
    const radios = host.querySelectorAll("input[type=radio]");
    expect(radios).toHaveLength(8);
    for (const radio of radios) {
      expect(getComputedStyle(radio).position).toBe("absolute");
      expect(getComputedStyle(radio.parentElement!).position).toBe("relative");
    }
    expect(
      getComputedStyle(host.querySelector(".board-legend-positions")!).display,
    ).toBe("grid");
  } finally {
    await act(async () => root.unmount());
    style.remove();
    host.remove();
  }
});
