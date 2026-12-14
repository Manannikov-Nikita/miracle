// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { ChartSpec } from "../src/shared/types";
import LegendPositionPicker from "../src/client/board/LegendPositionPicker";

afterEach(() => vi.unstubAllGlobals());

it("keeps each legend position selectable within the Markdown control strip", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const style = document.createElement("style");
  style.textContent =
    readFileSync("src/client/board/board-base.css", "utf8") +
    readFileSync("src/client/board/board.css", "utf8") +
    readFileSync("src/client/board/markdown-result.css", "utf8");
  document.head.append(style);
  const host = document.createElement("div");
  host.className = "md-result-settings";
  document.body.append(host);
  const root = createRoot(host);
  function Settings() {
    const [placement, setPlacement] = useState<
      Pick<ChartSpec, "legendPosition" | "legendAlign">
    >({});
    return createElement(LegendPositionPicker, {
      position: placement.legendPosition,
      align: placement.legendAlign,
      disabled: false,
      onChange: setPlacement,
    });
  }
  try {
    await act(async () => root.render(createElement(Settings)));
    const group = host.querySelector<HTMLElement>(
      '[role="radiogroup"][aria-label="Положение легенды"]',
    );
    expect(group).not.toBeNull();
    expect(getComputedStyle(group!).display).toBe("grid");
    const radios = [
      ...group!.querySelectorAll<HTMLInputElement>('input[type="radio"]'),
    ];
    expect(radios).toHaveLength(8);
    const selected = () =>
      radios.filter((radio) => radio.checked).map((radio) => radio.ariaLabel);
    expect(selected()).toEqual(["Сверху по центру"]);
    for (const radio of radios) {
      expect(getComputedStyle(radio).position).toBe("absolute");
      expect(getComputedStyle(radio.parentElement!).position).toBe("relative");
      await act(async () => radio.click());
      expect(selected()).toEqual([radio.ariaLabel]);
    }
  } finally {
    await act(async () => root.unmount());
    style.remove();
    host.remove();
  }
});
