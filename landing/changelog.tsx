import { useCallback, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowsOut } from "@phosphor-icons/react";
import { Viewer } from "./Showcase";
import notebook from "../docs/assets/screenshots/jupyter.webp";
import markdown from "../docs/assets/screenshots/markdown.webp";
import storage from "../docs/assets/screenshots/storage.webp";
import "./changelog.css";

// The template is rendered at build time from the release notes.
const notes =
  document.querySelector<HTMLTemplateElement>("#changelog-notes")!.content;
export const currentRelease =
  notes.querySelector(".changelog-version")!.textContent;

const screenshots = [
  {
    title: "Подсветка и подсказки SQL в Jupyter",
    src: notebook,
    width: 1483,
    height: 955,
  },
  {
    title: "Редактор графиков и таблиц в Markdown",
    src: markdown,
    width: 1200,
    height: 780,
  },
  {
    title: "Размер файлов проекта и снимков SQL",
    src: storage,
    width: 1080,
    height: 800,
  },
];

function Screenshots() {
  const [selected, select] = useState<(typeof screenshots)[number]>();
  return (
    <div className="release-screens">
      {screenshots.map((screen) => (
        <button
          key={screen.src}
          type="button"
          aria-haspopup="dialog"
          aria-label={"Увеличить · " + screen.title}
          onClick={() => select(screen)}
        >
          <img
            width={screen.width}
            height={screen.height}
            src={screen.src}
            alt=""
            loading="lazy"
          />
          <span>
            {screen.title} <ArrowsOut aria-hidden="true" />
          </span>
        </button>
      ))}
      {selected && (
        <Viewer title={selected.title} close={() => select(undefined)}>
          <img
            className="release-preview"
            src={selected.src}
            alt={selected.title}
          />
        </Viewer>
      )}
    </div>
  );
}

export function Changelog() {
  const [gallery, setGallery] = useState<HTMLDivElement>();
  const mountNotes = useCallback((host: HTMLDivElement | null) => {
    if (!host) return;
    const entries = notes.cloneNode(true) as DocumentFragment;
    // Keep these images with the changes they illustrate as newer versions
    // are added. Opening a preview must not reset the native details elements.
    const body = entries
      .getElementById("changelog-0.23.0")
      ?.querySelector(".changelog-body");
    if (body) {
      const slot = document.createElement("div");
      body.prepend(slot);
      setGallery(slot);
    }
    host.replaceChildren(entries);
  }, []);
  return (
    <section
      className="changelog-section wrap"
      id="changelog"
      aria-labelledby="changelog-title"
    >
      <h2 id="changelog-title">Что нового</h2>
      <div className="changelog-list" ref={mountNotes} />
      {gallery && createPortal(<Screenshots />, gallery)}
    </section>
  );
}
