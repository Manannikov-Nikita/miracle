import { createElement, memo, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CaretDown, CaretRight, DotsSixVertical } from "@phosphor-icons/react";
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
}: {
  items: readonly DisplayOutput[];
  title: string;
  location?: NotebookMarkdownLocation;
  onSave?: () => void;
}) {
  return (
    <div className="notebook-output-list">
      {items.map((item, index) => {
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
}: {
  outputs: readonly unknown[];
  title: string;
  location?: NotebookMarkdownLocation;
  onSave?: () => void;
}) {
  const items = useMemo(() => normalizeOutputs(outputs), [outputs]);
  const contentId = useId();
  const contentRef = useRef<HTMLDivElement>(null);
  const [isLong, setIsLong] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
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
        {isLong && (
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
        <OutputList title={title} items={items} location={location} onSave={onSave} />
      </div>
    </section>
  );
});
