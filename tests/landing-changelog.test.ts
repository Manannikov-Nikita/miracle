import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";
import { injectChangelog } from "../scripts/landing-changelog.mjs";
import config from "../landing/vite.config";

// Exercise the real screenshot viewer without loading the interactive tour.
vi.mock("../landing/Workspace", () => ({
  Workspace: () => null,
  loadNotebook: vi.fn(),
}));

async function mount(html: string, version: string) {
  const { window } = new JSDOM(html);
  const { document } = window;
  // The sparkline waits for a non-empty plot area. JSDOM has no layout.
  Object.defineProperties(window.HTMLElement.prototype, {
    clientWidth: { value: 420 },
    clientHeight: { value: 220 },
  });
  window.HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  window.HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", window);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.getElementById("landing")!);
  onTestFinished(async () => {
    await act(async () => root.unmount());
    window.close();
    vi.unstubAllGlobals();
  });
  vi.resetModules();
  const { Changelog, currentRelease } = await import("../landing/changelog");
  expect(currentRelease).toBe("v" + version);
  await act(async () => {
    root.render(createElement(Changelog));
    await import("../landing/ReleaseCharts");
  });
  const notes = document.getElementById("changelog")!;
  const items = [
    ...notes.querySelectorAll<HTMLDetailsElement>(".changelog-entry"),
  ];
  expect(items.filter((item) => item.open).map((item) => item.id)).toEqual([
    "changelog-" + version,
  ]);
  expect(notes.querySelector(".changelog-archive")).toBeNull();
  expect(notes.textContent).not.toContain("Предыдущие версии");
  return { document, notes, items };
}

it("shows releases since 0.21.1 and expands each screenshot in its own 0.23.0 entry", async () => {
  const { version } = JSON.parse(await readFile("package.json", "utf8"));
  const html = await readFile("landing/index.html", "utf8");
  const plugin = config.plugins.find(
    (item) => item.name === "miracle-release-notes",
  );
  const { document, notes, items } = await mount(
    await plugin.transformIndexHtml(html),
    version,
  );
  expect(items.slice(-3).map((item) => item.id)).toEqual([
    "changelog-0.23.0",
    "changelog-0.22.0",
    "changelog-0.21.1",
  ]);
  expect(
    items[0]!.querySelector(".changelog-link")?.getAttribute("href"),
  ).toMatch(/\/releases$/);
  expect(
    items.at(-1)?.querySelector(".changelog-link")?.getAttribute("href"),
  ).toMatch("/releases/tag/v0.21.1");
  const release = document.getElementById(
    "changelog-0.23.0",
  ) as HTMLDetailsElement;
  release.open = true;
  const buttons = [
    ...notes.querySelectorAll<HTMLButtonElement>(".release-screens button"),
  ];
  expect(buttons).toHaveLength(3);
  const images = ["jupyter.webp", "markdown.webp", "storage.webp"];
  const captions = [
    /SQL в Jupyter/,
    /графиков и таблиц в Markdown/,
    /снимков SQL/,
  ];
  for (const [index, button] of buttons.entries()) {
    expect(button.closest("details")).toBe(release);
    expect(button.textContent).toMatch(captions[index]);
    const src = button.querySelector("img")!.src;
    expect(src).toContain(images[index]);
    await act(async () => button.click());
    const viewer = document.querySelector("dialog[open]")!;
    expect(viewer.getAttribute("aria-label")).toBe(button.textContent?.trim());
    expect(viewer.querySelector("img")!.src).toBe(src);
    await act(async () =>
      viewer
        .querySelector<HTMLButtonElement>('[aria-label="Закрыть"]')!
        .click(),
    );
    expect(document.querySelector("dialog")).toBeNull();
    expect(release.open).toBe(true);
  }
  release.querySelector("summary")!.click();
  expect(release.open).toBe(false);
  expect(notes.querySelector("details[open] .release-screens")).toBeNull();
});

async function fixture(version: string) {
  const root = await mkdtemp(join(tmpdir(), "miracle-changelog-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const notes = join(root, ".github/release-notes");
  await mkdir(notes, { recursive: true });
  await writeFile(join(root, "package.json"), JSON.stringify({ version }));
  return {
    root,
    note: (name: string, text: string) =>
      writeFile(join(notes, name + ".md"), text),
  };
}

it("keeps the working chart examples in 0.24.0 when a new release is added", async () => {
  const { root, note } = await fixture("0.25.0");
  await note("0.21.0", "");
  await note("0.9.9", "Старая версия");
  await note("0.26.0", "Планы");
  const versions = ["0.25.0", "0.24.0", "0.23.0", "0.22.0", "0.21.1"];
  for (const name of versions) await note(name, "## Новое\n\nОписание");
  const html = await injectChangelog(
    await readFile("landing/index.html", "utf8"),
    root,
  );
  const { notes, items } = await mount(html, "0.25.0");
  expect(items.map((item) => item.id)).toEqual(
    versions.map((name) => "changelog-" + name),
  );
  expect(notes.querySelector(".release-screens")?.closest("details")).toBe(
    items[2],
  );
  expect(items[1].open).toBe(false);
  expect(items[0].querySelector("img")).toBeNull();
  const charts = notes.querySelector(".release-charts")!;
  expect(charts.closest("details")).toBe(items[1]);
  items[1].open = true;
  const click = async (label: string) => {
    const button = [...charts.querySelectorAll("button")].find(
      (item) => item.textContent === label,
    )!;
    await act(async () => button.click());
    return button;
  };
  expect(charts.textContent).toContain("Набережная");
  expect(charts.textContent).toContain("33,3%");
  expect(charts.textContent).toContain("−4,8% · −6");
  await click("К январю");
  expect(charts.textContent).toContain("+5,31% · +6");
  const rooms = await click("2 комнаты");
  expect(charts.textContent).toContain("55,5%");
  await click("Сделки");
  expect(rooms.getAttribute("aria-pressed")).toBe("false");
  expect(charts.textContent).toContain("252");
  expect(items[1].open).toBe(true);
});

it("requires a real matching release note and renders safe Markdown", async () => {
  const { root, note } = await fixture("0.24.0");
  const html = "<!-- miracle-release-notes -->";
  await note("0.23.0", "# Miracle 0.23.0 — История\n\nРанее");
  await expect(injectChangelog(html, root)).rejects.toThrow(
    "Missing release notes",
  );
  await note("0.24.0", "## Тема\n");
  await expect(injectChangelog(html, root)).rejects.toThrow(
    "Empty release notes",
  );
  await note(
    "0.24.0",
    [
      "## Тема",
      "**Текст** [Ссылка](../../README.md)",
      "",
      "<script>throw 1</script>",
      "",
      "[Ссылка](javascript:alert)",
      "![alt](https://example.com/image.png)",
      "",
      "| Имя | Значение |",
      "| --- | --- |",
      "| Доля | 42% |",
    ].join("\n"),
  );
  const { document } = new JSDOM(await injectChangelog(html, root)).window;
  expect(document.querySelector("script,img,[href^='javascript:']")).toBeNull();
  expect(document.querySelector("strong")?.textContent).toBe("Текст");
  expect(document.querySelector("a")!.href).toBe(
    "https://github.com/Manannikov-Nikita/miracle/blob/v0.24.0/README.md",
  );
  expect(
    document.querySelector(".changelog-body table")?.textContent,
  ).toContain("42%");
  expect(
    document.querySelector("details:not([open]) .changelog-topic")?.textContent,
  ).toBe("История");
});
