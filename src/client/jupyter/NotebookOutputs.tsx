import { createElement, memo, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { CaretDown, CaretRight, DotsSixVertical } from "@phosphor-icons/react";
import { pinOutputs } from "./notebook-output-memory";
import { api } from "../api";
import { boardImageUrl } from "../../shared/board-images";
import type { NotebookHtmlNode } from "../../shared/notebook-snapshot";
import {
  endOutputDrag,
  normalizeOutputs,
  startOutputDrag,
  type DisplayOutput,
} from "./output";
import { NotebookOutputTable } from "./NotebookOutputTable";
import { PlotlyOutput } from "./PlotlyOutput";
import {
  NotebookMarkdown,
  type NotebookMarkdownLocation,
} from "./NotebookMarkdown";
import "./outputs.css";

type Preview = { output_type: "stream"; name: string; text: string };

// Read only the in-memory tail of the current run. Short cells complete before
// the first request. Failed previews never interrupt the real execution.
export function useStreamPreview(url?: string) {
  const [last, setLast] = useState<{ url: string; output?: Preview }>();
  useEffect(() => {
    if (!url) {
      setLast(undefined);
      return;
    }
    const currentUrl = url;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    let completed = false, pending = false;
    async function read() {
      if (pending || completed || document.hidden || signal.aborted) return;
      pending = true;
      try {
        const { preview, status } = await api<{ preview?: Preview; status: string }>(currentUrl, { signal });
        if (signal.aborted || (status !== "running" && status !== "queued")) {
          completed = true;
          return;
        }
        setLast((previous) =>
          previous?.url === currentUrl && previous.output?.text === preview?.text && previous.output?.name === preview?.name
            ? previous : { url: currentUrl, output: preview },
        );
      } catch {
        if (signal.aborted) return;
      } finally {
        pending = false;
      }
      if (!document.hidden && !signal.aborted) timer = setTimeout(read, 500);
    }
    function visibility() {
      clearTimeout(timer);
      if (!document.hidden && !completed && !pending) timer = setTimeout(read, 500);
    }
    document.addEventListener("visibilitychange", visibility);
    visibility();
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      clearTimeout(timer);
      controller.abort();
    };
  }, [url]);
  return last?.url === url ? last?.output : undefined;
}

export function isLongNotebookOutput(content: HTMLElement) {
  return content.offsetHeight > 240;
}

function renderHtmlNode(node: NotebookHtmlNode, key: number): ReactNode {
  if (typeof node === "string") return node;
  const { tag, children, max, value, open, href } = node;
  if (tag === "br" || tag === "hr") return createElement(tag, { key });
  if (tag === "a")
    return href ? (
      <a key={key} href={href} target="_blank" rel="noopener noreferrer">
        {children.map(renderHtmlNode)}
      </a>
    ) : children.map(renderHtmlNode);
  return createElement(tag, { key, max, value, open }, children.map(renderHtmlNode));
}

export function OutputList({
  items,
  title,
  location,
  onSave,
  collapsed = false,
}: {
  items: readonly DisplayOutput[];
  title: string;
  location?: NotebookMarkdownLocation;
  onSave?: () => void;
  collapsed?: boolean;
}) {
  return (
    <div className="notebook-output-list">
      {items.map((item, index) => {
        // Keep short text and links intact when toggling. Heavy output such as
        // Plotly frames, tables and images can be rebuilt from the saved model.
        if (collapsed && ((item.type !== "text" && item.type !== "markdown") ||
            item.text.length > 32 * 1024)) return null;
        switch (item.type) {
          case "html":
            return (
              <div key={index} className="notebook-output-html">
                {item.nodes.map(renderHtmlNode)}
              </div>
            );
          case "markdown":
            return (
              <NotebookMarkdown key={index} source={item.text} {...location} />
            );
          case "text":
            return (
              <pre key={index} data-error={item.error}>
                {item.text}
              </pre>
            );
          case "inline-image":
            return (
              <img
                key={index}
                src={item.dataUrl}
                alt={title}
                draggable={false}
              />
            );
          case "image":
            return (
              <img
                key={index}
                src={boardImageUrl(item.image.id)}
                alt={item.image.alt || title}
                draggable={false}
              />
            );
          case "plotly":
            return <PlotlyOutput key={index} figure={item.figure} onSave={onSave} />;
          case "table":
            return <NotebookOutputTable key={index} item={item} />;
        }
      })}
    </div>
  );
}

export const NotebookOutputs = memo(function NotebookOutputs({
  outputs,
  title,
  location,
  onSave,
  toggleRef,
}: {
  outputs: readonly unknown[];
  title: string;
  location?: NotebookMarkdownLocation;
  onSave?: () => void;
  toggleRef?: Ref<() => void>;
}) {
  useLayoutEffect(() => pinOutputs(outputs), [outputs]);
  const items = useMemo(() => normalizeOutputs(outputs), [outputs]);
  const contentId = useId();
  const contentRef = useRef<HTMLDivElement>(null);
  const [isLong, setIsLong] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  useImperativeHandle(toggleRef, () => () => setCollapsed(value => !value), []);
  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!content || collapsed) return;
    const measure = () => setIsLong(isLongNotebookOutput(content));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    return () => observer.disconnect();
  }, [items, collapsed]);
  if (items.length === 0) return null;
  return (
    <section className="notebook-output-cell" aria-label={`Вывод: ${title}`}>
      <div className="notebook-output-heading">
        <div
          draggable
          className="notebook-output-grip"
          title="Перетащите вывод ячейки на доску"
          onDragStart={(event) =>
            startOutputDrag(event.dataTransfer, { title, items })
          }
          onDragEnd={endOutputDrag}
        >
          <DotsSixVertical size={17} aria-hidden="true" /> Вывод
        </div>
        {(isLong || collapsed) && (
          <button
            type="button"
            className="notebook-output-toggle"
            aria-controls={contentId}
            aria-expanded={!collapsed}
            aria-label={collapsed ? "Развернуть вывод" : "Свернуть вывод"}
            onClick={() => setCollapsed((value) => !value)}
          >
            {collapsed
              ? <CaretRight size={12} aria-hidden="true" />
              : <CaretDown size={12} aria-hidden="true" />}
            {collapsed ? "Развернуть" : "Свернуть"}
          </button>
        )}
      </div>
      <div
        id={contentId}
        className="notebook-output-content"
        ref={contentRef}
        hidden={collapsed}
      >
        <OutputList title={title} items={items} location={location} onSave={onSave} collapsed={collapsed} />
      </div>
    </section>
  );
});
