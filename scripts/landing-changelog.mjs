import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

const repository = "https://github.com/Manannikov-Nikita/miracle";
const marker = "<!-- miracle-release-notes -->";
const versions = new Intl.Collator("en", { numeric: true });
const firstRelease = "0.21.1";

function release(version, markdown, latest) {
  // Early notes start with "# Miracle x.y.z — …", newer notes with a topic.
  const heading = markdown.match(/^#{1,2}\s+(.+)$/m);
  const title =
    heading?.[1].replace(/^Miracle \d+\.\d+\.\d+\s*[—–-]?\s*/i, "") ||
    "Обновление Miracle";
  const body =
    heading?.index === 0 ? markdown.slice(heading[0].length).trim() : markdown;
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
          components: {
            h1: "h3",
            h2: "h3",
            h3: "h4",
            img: ({ alt }) => alt,
            a: ({ href, children }) => {
              const url = href && URL.parse(href, source);
              return url?.protocol === "https:"
                ? h("a", { href: url.href }, children)
                : children;
            },
          },
        },
        body,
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
  const { version } = JSON.parse(
    await readFile(join(root, "package.json"), "utf8"),
  );
  const directory = join(root, ".github/release-notes");
  const releases = (await readdir(directory, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && /^\d+\.\d+\.\d+\.md$/.test(entry.name))
    .map((entry) => entry.name.slice(0, -3))
    .filter(
      (name) =>
        versions.compare(name, firstRelease) >= 0 &&
        versions.compare(name, version) <= 0,
    )
    .sort((a, b) => versions.compare(b, a));
  if (releases[0] !== version)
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
