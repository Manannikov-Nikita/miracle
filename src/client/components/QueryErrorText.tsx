import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CaretDown, CaretUp } from "@phosphor-icons/react";
import { clickhouseExceptionRow } from "../../shared/clickhouse-diagnostics";

// Older runs store the API summary and the redacted engine response together.
// Only unwrap known envelopes at the start, never matches inside SQL excerpts.
export function queryErrorMessage(error: string) {
  const text = error.replace(/\r\n?/g, "\n").trimEnd();
  const http = /^(?:[^\n]+\n\n)?(ClickHouse|Trino) HTTP \d{3}: /.exec(text);
  if (http) {
    const body = text.slice(http[0].length);
    if (http[1] === "ClickHouse") return clickhouseExceptionRow(body)?.trimEnd() || body || text;
    return body || text;
  }
  const trino = /^(?:[^\n]+\n\n)?Trino\n(?:[A-Z][A-Z0-9_]{0,79}\n)?(?:Code: -?\d+\n)?/.exec(text);
  if (trino) return text.slice(trino[0].length) || text;
  // The JDBC bridge only sends safe diagnostic codes, not driver messages.
  const jdbc = /^Ошибка [^\n]+ \((SQLState [A-Z0-9]{5})\), код (-?\d+)\.$/.exec(text);
  if (jdbc) return `${jdbc[1]}, код ${jdbc[2]}`;
  return text;
}

export function QueryErrorText({
  error,
  onExpand,
}: {
  error: string;
  onExpand?: (message: string) => void;
}) {
  const message = useMemo(() => queryErrorMessage(error), [error]);
  const preview = message.split("\n", 3).join("\n");
  const [expanded, setExpanded] = useState(false);
  const [wrapped, setWrapped] = useState(false);
  const ref = useRef<HTMLPreElement>(null);
  const id = useId();
  const multiline = preview.length < message.length;
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || expanded || multiline) return;
    // A single line from the server may wrap across several rows in a toast.
    const measure = () => setWrapped(element.scrollHeight > element.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [expanded, multiline, message]);

  return (
    <div className="sql-error-text">
      <pre ref={ref} id={id} className={expanded ? "expanded" : "preview"}>
        {expanded ? message : preview}
      </pre>
      {(multiline || wrapped || expanded) && (
        <button
          type="button"
          className="sql-error-toggle"
          aria-expanded={onExpand ? undefined : expanded}
          aria-haspopup={onExpand ? "dialog" : undefined}
          aria-controls={onExpand ? undefined : id}
          onClick={() => onExpand ? onExpand(message) : setExpanded(!expanded)}
        >
          {expanded ? <CaretUp size={12} /> : <CaretDown size={12} />}
          {expanded ? "Свернуть" : "Показать полностью"}
        </button>
      )}
    </div>
  );
}
