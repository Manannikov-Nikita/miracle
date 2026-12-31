// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatShortcut, isMacPlatform } from "../src/client/shortcuts";
import { installTooltips } from "../src/client/tooltips";

describe("desktop keyboard legend", () => {
  it.each([
    ["Mod+K", "⌘K", "Ctrl+K"],
    ["Mod+Enter", "⌘↵", "Ctrl+Enter"],
    ["Mod+Alt+L", "⌥⌘L", "Ctrl+Alt+L"],
    ["Mod+Shift+G", "⇧⌘G", "Ctrl+Shift+G"],
    ["Mod+Backslash", "⌘\\", "Ctrl+\\"],
    ["Ctrl+Enter", "⌃↵", "Ctrl+Enter"],
    ["Shift+F5", "⇧F5", "Shift+F5"],
    ["ArrowRight", "→", "→"],
    ["Escape", "Esc", "Esc"],
    ["I I", "I I", "I I"],
  ])("formats %s for the local keyboard only", (keys, mac, win) => {
    expect(formatShortcut(keys, isMacPlatform("MacIntel"))).toBe(mac);
    expect(formatShortcut(keys, isMacPlatform("Win32"))).toBe(win);
    expect(formatShortcut(keys, isMacPlatform("Linux x86_64"))).toBe(win);
  });
});

const tooltip = () => document.querySelector<HTMLElement>('[role="tooltip"]');
const shortcut = () => tooltip()?.querySelector("kbd")?.textContent;
const point = (
  element: Element,
  type = "pointerover",
  relatedTarget: Element | null = null,
) =>
  element.dispatchEvent(new MouseEvent(type, { bubbles: true, relatedTarget }));
const tick = (ms = 500) => vi.advanceTimersByTime(ms);

describe("control tooltips", () => {
  let stop: () => void;
  beforeEach(() => {
    vi.useFakeTimers();
    stop = installTooltips(document);
  });
  afterEach(() => {
    stop();
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it.each([
    ["MacIntel", "⌘K", "⇧⌘G"],
    ["Win32", "Ctrl+K", "Ctrl+Shift+G"],
  ])(
    "uses the current window's platform on %s and updates visible shortcuts",
    async (platform, search, ungroup) => {
      stop();
      vi.spyOn(window.navigator, "platform", "get").mockReturnValue(platform);
      stop = installTooltips(document);
      document.body.innerHTML =
        '<button aria-label="Поиск по проекту" data-shortcut="Mod+K"></button>';
      const button = document.querySelector("button")!;
      point(button);
      tick();
      expect(shortcut()).toBe(search);
      button.dataset.shortcut = "Mod+Shift+G";
      button.setAttribute("aria-label", "Разгруппировать");
      await Promise.resolve();
      expect(shortcut()).toBe(ungroup);
      expect(tooltip()?.querySelector("span")?.textContent).toBe(
        "Разгруппировать",
      );
      delete button.dataset.shortcut;
      await Promise.resolve();
      expect(tooltip()?.querySelector("kbd")?.hidden).toBe(true);
    },
  );

  it("uses a single 500 ms delay from the icon edge, keeping native hints and descriptions intact", () => {
    document.body.innerHTML = `<button title="Поиск по проекту" aria-label="Поиск по проекту"
      aria-describedby="hint" data-shortcut="Mod+K"><svg><path/></svg></button>`;
    const button = document.querySelector("button")!;
    const path = document.querySelector("path")!;
    point(button);
    expect(button.title).toBe("");
    tick(250);
    point(button, "pointerout", path);
    point(path);
    tick(249);
    expect(tooltip()).toBeNull();
    tick(1);
    expect(tooltip()?.querySelector("span")?.textContent).toBe(
      "Поиск по проекту",
    );
    expect(shortcut()).toBe(formatShortcut("Mod+K"));
    expect(button.getAttribute("aria-describedby")).toBe(
      "hint " + tooltip()!.id,
    );
    point(path, "pointerout");
    expect(tooltip()).toBeNull();
    expect(button.title).toBe("Поиск по проекту");
    expect(button.getAttribute("aria-describedby")).toBe("hint");
  });

  it("restarts the timer when crossing tools and never shows a detached target", () => {
    document.body.innerHTML =
      '<button aria-label="A"></button><button aria-label="B"></button>';
    const [a, b] = document.querySelectorAll("button");
    point(a);
    tick(480);
    point(a, "pointerout", b);
    point(b);
    tick(499);
    expect(tooltip()).toBeNull();
    tick(1);
    expect(tooltip()?.textContent).toBe("B");
    point(a);
    a.remove();
    tick();
    expect(tooltip()).toBeNull();
  });

  it("handles disabled controls, portals and changing actions without stale hints", async () => {
    document.body.innerHTML =
      '<div title="Папка"><button disabled aria-label="Запуск" title="Нет подключения"></button></div>';
    const button = document.querySelector("button")!;
    point(button);
    tick();
    expect(tooltip()?.textContent).toBe("Нет подключения");
    button.title = "Остановить";
    await Promise.resolve();
    expect(tooltip()?.textContent).toBe("Остановить");
    expect(button.title).toBe("");
    point(button, "pointerout");
    expect(button.title).toBe("Остановить");
    button.removeAttribute("title");
    point(button);
    expect(button.getAttribute("title")).toBe("");
    tick();
    expect(tooltip()?.textContent).toBe("Запуск");
    point(button, "pointerout");
    expect(button.hasAttribute("title")).toBe(false);
  });

  it("shows a keyboard hint for Tab focus, hides it on Escape and does not steal focus", () => {
    document.body.innerHTML =
      '<button aria-label="Найти" aria-keyshortcuts="Meta+F Control+F"></button>';
    const button = document.querySelector("button")!;
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
    button.focus();
    tick();
    expect(shortcut()).toBe(formatShortcut("Mod+F"));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(tooltip()).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("uses actual tab order and offers close only for the active tab of the active column", () => {
    document.body.innerHTML = `<div class="workspace-tabs" data-shortcuts-active="true">
      <div class="query-tab"><button role="tab" title="Файл"></button>
        <button data-close-tab aria-label="Закрыть файл"></button></div>
      <div class="query-tab active"><button role="tab" title="Доска"></button>
        <button data-close-tab aria-label="Закрыть доску"></button></div></div>`;
    const [file, closeFile, board, closeBoard] =
      document.querySelectorAll("button");
    for (const [button, keys] of [
      [file, "Mod+1"],
      [closeFile, ""],
      [board, "Mod+2"],
      [closeBoard, "Mod+W"],
    ] as const) {
      point(button);
      tick();
      expect(shortcut()).toBe(formatShortcut(keys));
    }
    document
      .querySelector(".workspace-tabs")!
      .removeAttribute("data-shortcuts-active");
    point(board);
    tick();
    expect(shortcut()).toBe("");
  });

  it("does not interfere with chart data, editor popups, custom hints or touch dragging", () => {
    document.body.innerHTML = `<svg role="img" aria-label="График" tabindex="0"><path/></svg>
      <button data-tooltip="" aria-label="Подробности"></button>
      <div class="cm-editor"><button title="Редактор"></button>
        <span data-tooltip="Перейти к файлу" data-shortcut="Mod+клик"></span></div>`;
    for (const target of document.querySelectorAll("path,button")) {
      point(target);
      tick();
      expect(tooltip()).toBeNull();
    }
    const link = document.querySelector("span")!;
    link.dispatchEvent(
      new PointerEvent("pointerover", { bubbles: true, pointerType: "touch" }),
    );
    tick();
    expect(tooltip()).toBeNull();
    point(link);
    tick();
    expect(shortcut()).toBe(formatShortcut("Mod+клик"));
    link.dispatchEvent(new Event("pointerdown"));
    expect(tooltip()).toBeNull();
  });

  it("cancels on scroll and cleans up on unmount", () => {
    document.body.innerHTML = '<div><button title="Свойства"></button></div>';
    const button = document.querySelector("button")!;
    point(button);
    tick();
    button.parentElement!.dispatchEvent(new Event("scroll"));
    expect(tooltip()).toBeNull();
    point(button);
    stop();
    point(button);
    tick();
    expect(tooltip()).toBeNull();
    expect(button.title).toBe("Свойства");
  });
});
