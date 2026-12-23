import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import { expect, it, onTestFinished, vi } from "vitest";
import { injectChangelog } from "../scripts/landing-changelog.mjs";
import config from "../landing/vite.config";

// Exercise the real screenshot viewer without loading the interactive tour.
vi.mock("../landing/Workspace", () => ({
  Workspace: () => null,
  loadNotebook: vi.fn(),
}));

async function mount(html: string, version?: string) {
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
  expect(currentRelease).toMatch(/^v\d+\.\d+\.\d+$/);
  if (version) expect(currentRelease).toBe("v" + version);
  await act(async () => {
    root.render(createElement(Changelog));
    await import("../landing/ReleaseCharts");
  });
  const notes = document.getElementById("changelog")!;
  const items = [
    ...notes.querySelectorAll<HTMLDetailsElement>(".changelog-entry"),
  ];
  expect(items.filter((item) => item.open).map((item) => item.id)).toEqual([
    "changelog-" + currentRelease.slice(1),
  ]);
  expect(items[0].open).toBe(true);
  for (const item of items)
    expect(item.id).toMatch(/^changelog-\d+\.\d+\.\d+$/);
  expect(notes.querySelector(".changelog-archive")).toBeNull();
  expect(notes.textContent).not.toContain("Предыдущие версии");
  return { document, notes, items };
}

it("groups the published notes by product without losing paragraphs or list items", async () => {
  const { document } = new JSDOM(
    await injectChangelog("<!-- miracle-release-notes -->"),
  ).window;
  const sections = {
    "0.24.1": ["Доски", "Презентации", "Ноутбуки", "Агенты"],
    "0.24.0": ["Доски", "Презентации", "Агенты"],
    "0.23.0": [
      "Ноутбуки",
      "Markdown",
      "Хранилище",
      "Оформление",
      "Установка и обновление",
      "Доски",
      "Презентации",
      "Рабочая область",
      "Агенты",
    ],
    "0.22.0": [
      "Рабочая область",
      "Терминал",
      "Агенты",
      "Установка и обновление",
      "Оформление",
      "Доски",
      "Презентации",
      "SQL-редактор",
    ],
    "0.21.1": ["Подключения", "Зависимости и обновление"],
  };
  for (const [version, names] of Object.entries(sections)) {
    const item = document.getElementById("changelog-" + version)!;
    expect(item.querySelectorAll("summary")).toHaveLength(1);
    const headings = item.querySelectorAll(
      ".changelog-body > section.changelog-section > h3",
    );
    expect([...headings].map((node) => node.textContent)).toEqual(names);
    const children = await readFile(
      `.github/release-notes/${version}.md`,
      "utf8",
    );
    const original = document.createElement("div");
    original.innerHTML = renderToStaticMarkup(
      createElement(Markdown, { children }),
    );
    const text = (nodes: NodeListOf<Element>) =>
      [...nodes].map((node) => node.textContent).sort();
    expect(text(item.querySelectorAll(".changelog-copy :is(p, li)"))).toEqual(
      text(original.querySelectorAll("p, li")),
    );
  }
  const first = document.getElementById("changelog-0.21.1")!;
  expect(first.querySelector(".changelog-copy a")?.getAttribute("href")).toBe(
    "https://github.com/Manannikov-Nikita/miracle/blob/v0.21.1/docs/release-validation.md",
  );
});

it("shows releases since 0.21.1 and expands each screenshot in its own 0.23.0 entry", async () => {
  const { version } = JSON.parse(await readFile("package.json", "utf8"));
  const html = await readFile("landing/index.html", "utf8");
  const plugin = config.plugins.find(
    (item) => item.name === "miracle-release-notes",
  );
  const { document, notes, items } = await mount(
    await plugin.transformIndexHtml(html),
    version.includes("-beta.") ? undefined : version,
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
  const screenshot = 'button[aria-haspopup="dialog"]';
  const buttons = [...notes.querySelectorAll<HTMLButtonElement>(screenshot)];
  expect(buttons).toHaveLength(3);
  const images = ["jupyter.webp", "markdown.webp", "storage.webp"];
  const areas = ["Ноутбуки", "Markdown", "Хранилище"];
  const captions = [
    /SQL в Jupyter/,
    /графиков и таблиц в Markdown/,
    /снимков SQL/,
  ];
  for (const [index, button] of buttons.entries()) {
    expect(button.closest("details")).toBe(release);
    expect(
      button.closest(".changelog-section")?.querySelector("h3")?.textContent,
    ).toBe(areas[index]);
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
  expect(notes.querySelector(`details[open] ${screenshot}`)).toBeNull();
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

it.each(["0.26.0", "0.26.1-beta.1"])(
  "opens stable 0.26.0 without beta or future entries for %s",
  async (candidate) => {
    const { root, note } = await fixture(candidate);
    await note("0.25.3", "Предыдущий выпуск");
    await note("0.26.0-beta.1", "Пробная версия");
    await note("0.26.0", "# Miracle 0.26.0 — Доски и агенты\n\nНовый выпуск");
    await note("0.26.1-beta.1", "Следующая пробная версия");
    await note("0.26.1", "Черновик");
    const html = await injectChangelog(
      await readFile("landing/index.html", "utf8"),
      root,
    );
    const { items } = await mount(html, "0.26.0");
    expect(items.map((item) => item.id)).toEqual([
      "changelog-0.26.0",
      "changelog-0.25.3",
    ]);
    expect(items[0].querySelector(".changelog-topic")?.textContent).toBe(
      "Доски и агенты",
    );
  },
);

it("keeps the working chart examples in 0.24.0 when a new release is added", async () => {
  const { root, note } = await fixture("0.25.0");
  await note("0.21.0", "");
  await note("0.9.9", "Старая версия");
  await note("0.26.0", "Планы");
  const versions = ["0.25.0", "0.24.0", "0.23.0", "0.22.0", "0.21.1"];
  await note(versions[0], "## Новое\n\n## Доски\n\nОписание");
  for (const name of versions.slice(1)) {
    const text = await readFile(`.github/release-notes/${name}.md`, "utf8");
    await note(name, text);
  }
  const html = await injectChangelog(
    await readFile("landing/index.html", "utf8"),
    root,
  );
  const { notes, items } = await mount(html, "0.25.0");
  expect(items.map((item) => item.id)).toEqual(
    versions.map((name) => "changelog-" + name),
  );
  expect(
    notes.querySelector('button[aria-haspopup="dialog"]')?.closest("details"),
  ).toBe(items[2]);
  expect(items[1].open).toBe(false);
  expect(items[0].querySelector("img")).toBeNull();
  const charts = notes.querySelector(".release-charts")!;
  expect(charts.closest("details")).toBe(items[1]);
  expect(
    charts.closest(".changelog-section")?.querySelector("h3")?.textContent,
  ).toBe("Доски");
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

it("uses the headings of new releases and groups only areas with changes", async () => {
  const { root, note } = await fixture("1.0.0");
  await note(
    "1.0.0",
    [
      "# Miracle 1.0.0 — Тема",
      "Введение",
      "## Доски",
      "### Стрелки",
      "[Описание][docs]",
      "## Презентации",
      "## Ноутбуки",
      "```md",
      "## Код",
      "```",
      "## Доски",
      "- Таблицы",
      "",
      "[docs]: ../../README.md",
    ].join("\n"),
  );
  const { document } = new JSDOM(
    await injectChangelog("<!-- miracle-release-notes -->", root),
  ).window;
  expect(document.querySelector(".changelog-topic")?.textContent).toBe("Тема");
  const groups = [...document.querySelectorAll(".changelog-section")];
  expect(groups.map((group) => group.querySelector("h3")?.textContent)).toEqual(
    ["Общее", "Доски", "Ноутбуки"],
  );
  expect(groups[1].querySelector("h4")?.textContent).toBe("Стрелки");
  expect(groups[1].querySelector("li")?.textContent).toBe("Таблицы");
  expect(groups[1].querySelector("a")?.href).toContain(
    "/blob/v1.0.0/README.md",
  );
  expect(groups[2].querySelector("code")?.textContent).toContain("## Код");
  const links = [...document.querySelectorAll(".changelog-areas a")];
  expect(links.map((link) => link.textContent)).toEqual([
    "Общее",
    "Доски",
    "Ноутбуки",
  ]);
  for (const [index, link] of links.entries()) {
    expect(link.getAttribute("href")).toBe("#" + groups[index].id);
  }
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
