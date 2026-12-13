import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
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
export const releaseTopic =
  notes.querySelector(".changelog-topic")!.textContent;

const ReleaseCharts = lazy(() => import("./ReleaseCharts"));

// Load the chart renderer as the release approaches the viewport. Keep it
// mounted afterwards so scrolling away doesn't reset the legend or comparison.
function ChartDemo() {
  const host = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(
    typeof IntersectionObserver === "undefined",
  );
  useEffect(() => {
    if (ready) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setReady(true);
      },
      { rootMargin: "480px 0px" },
    );
    observer.observe(host.current!);
    return () => observer.disconnect();
  }, [ready]);
  return (
    <div className="release-chart-demo" ref={host}>
      {ready && (
        <Suspense fallback={null}>
          <ReleaseCharts />
        </Suspense>
      )}
    </div>
  );
}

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
  const [charts, setCharts] = useState<HTMLDivElement>();
  const mountNotes = useCallback((host: HTMLDivElement | null) => {
    if (!host) return;
    const entries = notes.cloneNode(true) as DocumentFragment;
    // Keep each demo with its release without resetting open details on interaction.
    function demoSlot(version: string) {
      const body = entries
        .getElementById("changelog-" + version)
        ?.querySelector(".changelog-body");
      if (!body) return;
      const slot = document.createElement("div");
      body.prepend(slot);
      return slot;
    }
    setCharts(demoSlot("0.24.0"));
    setGallery(demoSlot("0.23.0"));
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
      {charts && createPortal(<ChartDemo />, charts)}
      {gallery && createPortal(<Screenshots />, gallery)}
    </section>
  );
}
