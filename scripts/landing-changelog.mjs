import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { outlineRelease } from "./landing-release-sections.mjs";

const repository = "https://github.com/Manannikov-Nikita/miracle";
const marker = "<!-- miracle-release-notes -->";
const versions = new Intl.Collator("en", { numeric: true });
const firstRelease = "0.21.1";

// Stable targets for the interactive demos in landing/changelog.tsx.
const demoAreas = new Map([
  ["Доски", "boards"],
  ["Ноутбуки", "notebooks"],
  ["Markdown", "markdown"],
  ["Хранилище", "storage"],
]);

function textContent(node) {
  return node.value ?? node.children.map(textContent).join("");
}

function element(tagName, properties, children) {
  return { type: "element", tagName, properties, children };
}

// Group only top-level headings after Markdown parsing, so code samples,
// nested headings, GFM tables and references across sections stay intact.
function releaseSections({ version }) {
  return (tree) => {
    const groups = new Map();
    let heading = element("h2", {}, [{ type: "text", value: "Общее" }]);
    let name = textContent(heading);
    for (const block of tree.children) {
      if (block.type !== "element") continue;
      if (block.tagName === "h1" || block.tagName === "h2") {
        heading = block;
        name = textContent(block).trim();
        continue;
      }
      if (!groups.has(name)) groups.set(name, { heading, content: [] });
      groups.get(name).content.push(block);
    }
    const areaId = (index) => `changelog-${version}-${index + 1}`;
    tree.children = Array.from(groups, ([name, { heading, content }], index) =>
      element(
        "section",
        {
          id: areaId(index),
          className: "changelog-section",
          "data-area": demoAreas.get(name),
        },
        [heading, element("div", { className: "changelog-copy" }, content)],
      ),
    );
    if (groups.size >= 3) {
      tree.children.unshift(
        element(
          "nav",
          {
            className: "changelog-areas",
            ariaLabel: `Разделы версии ${version}`,
          },
          Array.from(groups.keys(), (name, index) =>
            element("a", { href: "#" + areaId(index) }, [
              { type: "text", value: name },
            ]),
          ),
        ),
      );
    }
  };
}

function release(version, markdown, latest) {
  // Early notes start with "# Miracle x.y.z — …", newer notes with a topic.
  const heading = markdown.match(/^#{1,2}[ \t]+(.+)/);
  const title =
    heading?.[1].replace(/^Miracle \d+\.\d+\.\d+\s*[—–-]?\s*/i, "") ||
    "Обновление Miracle";
  const body = heading ? markdown.slice(heading[0].length).trim() : markdown;
  if (!body) throw new Error(`Empty release notes: ${version}.md`);
  const source = `${repository}/blob/v${version}/.github/release-notes/${version}.md`;

  return h(
    "details",
    { className: "changelog-entry", id: "changelog-" + version, open: latest },
    h(
      "summary",
      null,
      h("span", { className: "changelog-version" }, "v" + version),
      h("span", { className: "changelog-topic" }, title),
    ),
    h(
      "div",
      { className: "changelog-body" },
      h(
        Markdown,
        {
          skipHtml: true,
          remarkPlugins: [remarkGfm],
          rehypePlugins: [[releaseSections, { version }]],
          components: {
            h1: "h3",
            h2: "h3",
            h3: "h4",
            img: ({ alt }) => alt,
            a: ({ href, children }) => {
              if (href?.startsWith(`#changelog-${version}-`))
                return h("a", { href }, children);
              const url = href && URL.parse(href, source);
              return url?.protocol === "https:"
                ? h("a", { href: url.href }, children)
                : children;
            },
          },
        },
        outlineRelease(version, body),
      ),
      latest
        ? h(
            "a",
            { className: "changelog-link", href: repository + "/releases" },
            "Все опубликованные версии на GitHub ↗",
          )
        : h(
            "a",
            {
              className: "changelog-link",
              href: `${repository}/releases/tag/v${version}`,
            },
            `Miracle ${version} на GitHub ↗`,
          ),
    ),
  );
}

// Render Markdown at build time. The static Pages site needs neither a
// Markdown parser in the browser nor an API call to fetch the release list.
export async function injectChangelog(
  html,
  root = join(import.meta.dirname, ".."),
) {
  if (!html.includes(marker))
    throw new Error("Missing landing changelog placeholder");
  const { version: candidate } = JSON.parse(
    await readFile(join(root, "package.json"), "utf8"),
  );
  const directory = join(root, ".github/release-notes");
  // The public installer and changelog always refer to a stable version.
  const beta = /-beta\.[1-9]\d*$/.test(candidate);
  const ceiling = candidate.split("-")[0];
  const releases = (await readdir(directory, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && /^\d+\.\d+\.\d+\.md$/.test(entry.name))
    .map((entry) => entry.name.slice(0, -3))
    .filter(
      (name) =>
        versions.compare(name, firstRelease) >= 0 &&
        (beta ? versions.compare(name, ceiling) < 0 : versions.compare(name, ceiling) <= 0),
    )
    .sort((a, b) => versions.compare(b, a));
  const version = beta ? releases[0] : candidate;
  if (!version || releases[0] !== version)
    throw new Error(
      `Missing release notes: .github/release-notes/${version}.md`,
    );

  const items = await Promise.all(
    releases.map(async (name) => {
      const notes = await readFile(join(directory, name + ".md"), "utf8");
      return release(name, notes.trim(), name === version);
    }),
  );
  return html.replace(marker, () =>
    items.map((item) => renderToStaticMarkup(item)).join("\n"),
  );
}
