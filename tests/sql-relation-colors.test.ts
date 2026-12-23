// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { saveAppearance } from "../src/client/appearance";
import { contrastRatio } from "../src/client/board/chart-surface";
import { SAVED_COLORS_STORAGE_KEY } from "../src/client/colors/saved-colors";
import SqlRelationColors from "../src/client/components/SqlRelationColors";

it("keeps SQL relation colors independent of saved colors and readable in each theme", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const saved = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
  });
  const host = document.createElement("div");
  const root = createRoot(host);
  const colors = () => host.textContent.match(/#[0-9a-f]{6}/gi) ?? [];
  try {
    await act(async () =>
      root.render(createElement(SqlRelationColors, { editor: null })),
    );
    const original = colors();
    expect(new Set(original).size).toBeGreaterThanOrEqual(8);
    await act(async () => {
      window.localStorage.setItem(
        SAVED_COLORS_STORAGE_KEY,
        JSON.stringify({
          version: 1,
          colors: [{ id: "saved", name: "Saved", color: "#123456" }],
        }),
      );
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: SAVED_COLORS_STORAGE_KEY,
        }),
      );
    });
    expect(colors()).toEqual(original);
    for (const [theme, background] of [
      ["miracle", "#27292d"],
      ["blueprint", "#1d2b42"],
      ["material-dark", "#211f26"],
      ["material-light", "#f3edf7"],
    ] as const) {
      await act(async () => {
        saveAppearance(theme);
      });
      expect(colors()).toHaveLength(original.length);
      for (const color of colors())
        expect(contrastRatio(color, background)).toBeGreaterThanOrEqual(4.5);
    }
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
