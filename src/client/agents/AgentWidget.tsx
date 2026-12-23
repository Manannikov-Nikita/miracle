import { lazy, Suspense, useState, useRef, useEffect } from "react";
import { Copy, Check } from "@phosphor-icons/react";
import { formatInlineWidget } from "../../shared/inline-widget";
import { formatMarkdownResult } from "../../shared/markdown-result";
import type { AgentWidget as Widget } from "../../shared/agents";
import InlineWidgetCard from "../components/InlineWidget";

const Result = lazy(() => import("../board/MarkdownResultBlock"));

export default function AgentWidget({ widget }: { widget: Widget }) {
  const [block, setBlock] = useState(widget);
  const [copied, status] = useState<"idle" | "copied" | "failed">("idle");
  const host = useRef<HTMLDivElement>(null);
  const [visible, show] = useState(typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (
      !host.current ||
      "series" in widget ||
      typeof IntersectionObserver === "undefined"
    )
      return;
    const observer = new IntersectionObserver(
      ([entry]) => show(entry.isIntersecting),
      { root: host.current.closest(".agent-log"), rootMargin: "500px 0px" },
    );
    observer.observe(host.current);
    return () => observer.disconnect();
  }, [widget]);
  useEffect(() => {
    if (copied === "idle") return;
    const timer = setTimeout(() => status("idle"), 2400);
    return () => clearTimeout(timer);
  }, [copied]);
  const placeholder = (
    <div className="agent-widget-placeholder">Загрузка снимка…</div>
  );
  return (
    <div ref={host} className="agent-widget">
      {"series" in block ? (
        <InlineWidgetCard block={block} />
      ) : (
        <div className="agent-snapshot">
          {visible ? (
            <Suspense fallback={placeholder}>
              <Result
                block={block}
                readOnly
                preview
                onChange={setBlock}
                onSource={() => {}}
              />
            </Suspense>
          ) : placeholder}
        </div>
      )}
      <button
        className="agent-widget-copy"
        type="button"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(
              "series" in block
                ? formatInlineWidget(block)
                : formatMarkdownResult(block),
            );
            status("copied");
          } catch {
            status("failed");
          }
        }}
      >
        {copied === "copied" ? <Check size={14} /> : <Copy size={14} />}
        <span aria-live="polite">
          {copied === "copied"
            ? "Скопировано"
            : copied === "failed"
              ? "Не удалось скопировать"
              : "Копировать в Markdown"}
        </span>
      </button>
    </div>
  );
}
