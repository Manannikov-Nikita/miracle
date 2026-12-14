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
    area: "notebooks",
    title: "Подсветка и подсказки SQL в Jupyter",
    src: notebook,
    width: 1483,
    height: 955,
  },
  {
    area: "markdown",
    title: "Редактор графиков и таблиц в Markdown",
    src: markdown,
    width: 1200,
    height: 780,
  },
  {
    area: "storage",
    title: "Размер файлов проекта и снимков SQL",
    src: storage,
    width: 1080,
    height: 800,
  },
];

type Screen = (typeof screenshots)[number];

function Screenshot({ screen }: { screen: Screen }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <>
      <button
        className="release-screen"
        type="button"
        aria-haspopup="dialog"
        aria-label={"Увеличить · " + screen.title}
        onClick={() => setExpanded(true)}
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
      {expanded && (
        <Viewer title={screen.title} close={() => setExpanded(false)}>
          <img
            className="release-preview"
            src={screen.src}
            alt={screen.title}
          />
        </Viewer>
      )}
    </>
  );
}

export function Changelog() {
  const [gallery, setGallery] = useState<
    { screen: Screen; section: Element }[]
  >([]);
  const [charts, setCharts] = useState<HTMLDivElement>();
  const mountNotes = useCallback((host: HTMLDivElement | null) => {
    if (!host) return;
    const entries = notes.cloneNode(true) as DocumentFragment;
    // Keep each demo with its release without resetting open details on interaction.
    const board = entries
      .getElementById("changelog-0.24.0")
      ?.querySelector('[data-area="boards"] .changelog-copy');
    if (board) {
      const slot = document.createElement("div");
      board.insertBefore(slot, board.querySelector(":scope > h4"));
      setCharts(slot);
    }
    const release = entries.getElementById("changelog-0.23.0");
    setGallery(
      screenshots.flatMap((screen) => {
        const section = release?.querySelector(`[data-area="${screen.area}"]`);
        return section ? [{ screen, section }] : [];
      }),
    );
    host.replaceChildren(entries);
  }, []);
  return (
    <section
      className="changelog wrap"
      id="changelog"
      aria-labelledby="changelog-title"
    >
      <h2 id="changelog-title">Что нового</h2>
      <div className="changelog-list" ref={mountNotes} />
      {charts && createPortal(<ChartDemo />, charts)}
      {gallery.map(({ screen, section }) =>
        createPortal(<Screenshot screen={screen} />, section, screen.area),
      )}
    </section>
  );
}
