// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SAVED_COLORS_STORAGE_KEY } from "../src/client/colors/saved-colors";
import { useSavedPalettes } from "../src/client/colors/saved-palettes";

const storageKey = "miracle.saved-palettes.v1";

describe("saved chart palettes", () => {
  let host: HTMLDivElement;
  let root: Root;
  let library: ReturnType<typeof useSavedPalettes>;
  let other: ReturnType<typeof useSavedPalettes>;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    localStorage.clear();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  async function mount() {
    function First() {
      library = useSavedPalettes();
      return null;
    }
    function Second() {
      other = useSavedPalettes();
      return null;
    }
    await act(async () =>
      root.render(
        createElement("div", {}, createElement(First), createElement(Second)),
      ),
    );
  }

  async function change(operation: () => boolean) {
    let result = false;
    await act(async () => {
      result = operation();
    });
    return result;
  }

  function storePalettes(palettes: unknown[]) {
    localStorage.setItem(storageKey, JSON.stringify({ version: 1, palettes }));
  }

  function signalStorage(key: string | null, storageArea = localStorage) {
    window.dispatchEvent(new StorageEvent("storage", { key, storageArea }));
  }

  it("keeps palette names and identities across remounts and leaves saved colors intact", async () => {
    const savedColors = JSON.stringify({
      version: 1,
      colors: [{ id: "old", name: "Мята", color: "#11CCAA" }],
    });
    localStorage.setItem(SAVED_COLORS_STORAGE_KEY, savedColors);
    await mount();
    expect(await change(() => library.create("  Продажи  "))).toBe(true);
    expect(await change(() => other.create("Запасы"))).toBe(true);
    const [first, second] = library.palettes;
    expect(first).toEqual({
      id: expect.any(String),
      name: "Продажи",
      colors: [],
    });
    expect(first.id).not.toBe(second.id);
    expect(other.palettes).toEqual(library.palettes);
    expect(await change(() => other.rename(first.id, "  Воронка  "))).toBe(
      true,
    );
    expect(await change(() => library.remove(second.id))).toBe(true);
    await act(async () => root.render(null));
    await mount();
    expect(library.palettes).toEqual([
      { id: first.id, name: "Воронка", colors: [] },
    ]);
    expect(localStorage.getItem(SAVED_COLORS_STORAGE_KEY)).toBe(savedColors);
  });

  it("edits ordered color slots independently, including repeated colors", async () => {
    await mount();
    await change(() => library.create("Палитра"));
    const [{ id }] = library.palettes;
    expect(await change(() => library.addColor(id, "#AbC"))).toBe(true);
    expect(await change(() => library.addColor(id, "aabbcc"))).toBe(true);
    expect(await change(() => library.addColor(id, "#F45B69"))).toBe(true);
    expect(await change(() => library.updateColor(id, 1, " #012345 "))).toBe(
      true,
    );
    expect(other.palettes[0].colors).toEqual(["#aabbcc", "#012345", "#f45b69"]);
    expect(await change(() => library.removeColor(id, 0))).toBe(true);
    expect(library.palettes[0].colors).toEqual(["#012345", "#f45b69"]);
  });

  it("rejects invalid names, colors, and indexes without changing storage", async () => {
    storePalettes([{ id: "a", name: "Основные", colors: ["#aabbcc"] }]);
    await mount();
    const stored = localStorage.getItem(storageKey);
    expect(await change(() => library.create("  "))).toBe(false);
    expect(await change(() => library.rename("a", "x".repeat(81)))).toBe(false);
    expect(await change(() => library.addColor("a", "transparent"))).toBe(
      false,
    );
    expect(await change(() => library.updateColor("a", 1, "#f45b69"))).toBe(
      false,
    );
    expect(await change(() => library.removeColor("a", 0.5))).toBe(false);
    expect(await change(() => library.remove("missing"))).toBe(false);
    expect(library.error).toBeTruthy();
    expect(localStorage.getItem(storageKey)).toBe(stored);
  });

  it("caps the number of ordered colors at 64 per palette", async () => {
    storePalettes([
      { id: "a", name: "Полная", colors: Array(63).fill("#aabbcc") },
    ]);
    await mount();
    expect(await change(() => library.addColor("a", "#ffffff"))).toBe(true);
    expect(await change(() => library.addColor("a", "#000000"))).toBe(false);
    expect(library.palettes[0].colors).toHaveLength(64);
  });

  it("merges a change with fresh storage before an external event arrives", async () => {
    storePalettes([{ id: "a", name: "Основные", colors: [] }]);
    await mount();
    storePalettes([
      { id: "a", name: "Продажи", colors: ["#abcdef"] },
      { id: "b", name: "Запасы", colors: [] },
    ]);
    expect(await change(() => library.addColor("a", "#012345"))).toBe(true);
    expect(other.palettes).toEqual([
      { id: "a", name: "Продажи", colors: ["#abcdef", "#012345"] },
      { id: "b", name: "Запасы", colors: [] },
    ]);
  });

  it("avoids editing a shifted color when another tab removes an earlier slot", async () => {
    storePalettes([
      { id: "a", name: "Основные", colors: ["#aabbcc", "#abcdef"] },
    ]);
    await mount();
    storePalettes([{ id: "a", name: "Основные", colors: ["#abcdef"] }]);
    expect(await change(() => library.updateColor("a", 0, "#012345"))).toBe(
      false,
    );
    expect(other.palettes[0].colors).toEqual(["#abcdef"]);
    expect(await change(() => other.updateColor("a", 0, "#012345"))).toBe(true);
  });

  it("protects the color being edited even after receiving a cross-tab update", async () => {
    const palette = { id: "a", name: "Основные", colors: ["#aabbcc", "#abcdef"] };
    storePalettes([palette]);
    await mount();
    const before = library.palettes[0].colors;
    await act(async () => {
      storePalettes([{ ...palette, colors: ["#abcdef"] }]);
      signalStorage(storageKey);
    });
    expect(await change(() => library.updateColor("a", 0, "#112233", before))).toBe(false);
    expect(await change(() => library.removeColor("a", 0, before))).toBe(false);
    expect(await change(() => library.addColor("a", "#445566", before))).toBe(false);
    expect(other.palettes[0].colors).toEqual(["#abcdef"]);
  });

  it("updates mounted consumers after external writes and clear events", async () => {
    await mount();
    await act(async () => {
      storePalettes([{ id: "external", name: "Внешняя", colors: ["#123456"] }]);
      signalStorage(storageKey, sessionStorage);
    });
    expect(library.palettes).toEqual([]);
    await act(async () => signalStorage(storageKey));
    expect(other.palettes[0].name).toBe("Внешняя");
    expect(library.palettes).toEqual(other.palettes);
    await act(async () => {
      localStorage.clear();
      signalStorage(null);
    });
    expect(library.palettes).toEqual([]);
    expect(other.palettes).toEqual([]);
  });

  it("preserves storage and visible data across read and write failures", async () => {
    storePalettes([{ id: "a", name: "Основные", colors: ["#aabbcc"] }]);
    await mount();
    const stored = localStorage.getItem(storageKey);
    const read = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(() => {
        throw new DOMException("Blocked", "SecurityError");
      });
    expect(await change(() => library.remove("a"))).toBe(false);
    expect(other.palettes[0].name).toBe("Основные");
    expect(other.error).toBeTruthy();
    read.mockRestore();
    const write = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new DOMException("Quota", "QuotaExceededError");
      });
    expect(await change(() => library.rename("a", "Новые"))).toBe(false);
    expect(other.palettes[0].name).toBe("Основные");
    expect(other.error).toBeTruthy();
    expect(localStorage.getItem(storageKey)).toBe(stored);
    write.mockRestore();
    expect(await change(() => library.rename("a", "Новые"))).toBe(true);
    expect(other.palettes[0].name).toBe("Новые");
    expect(other.error).toBeNull();
  });

  it("reports malformed entries while keeping readable palettes and colors", async () => {
    storePalettes([
      { id: "a", name: "Основные", colors: ["#abc", null, "#123456"] },
      { id: "a", name: "Дубликат", colors: [] },
      { id: "x".repeat(201), name: "Неверный ID", colors: ["#123456"] },
      null,
      { id: "b", name: "Пустая", colors: [] },
    ]);
    const stored = localStorage.getItem(storageKey);
    await mount();
    expect(library.palettes).toEqual([
      { id: "a", name: "Основные", colors: ["#aabbcc", "#123456"] },
      { id: "b", name: "Пустая", colors: [] },
    ]);
    expect(library.error).toBeTruthy();
    expect(localStorage.getItem(storageKey)).toBe(stored);
  });

  it("keeps a library written by a newer version intact", async () => {
    const raw = '{"version":2,"palettes":[]}';
    localStorage.setItem(storageKey, raw);
    await mount();
    expect(library.error).toBeTruthy();
    expect(await change(() => library.create("Новая"))).toBe(false);
    expect(localStorage.getItem(storageKey)).toBe(raw);
  });

  it("permits an explicit new palette when the stored JSON is malformed", async () => {
    localStorage.setItem(storageKey, "{broken");
    await mount();
    expect(library.error).toBeTruthy();
    expect(localStorage.getItem(storageKey)).toBe("{broken");
    expect(await change(() => library.create("Новая"))).toBe(true);
    expect(library.palettes[0].name).toBe("Новая");
    expect(library.error).toBeNull();
  });
});
