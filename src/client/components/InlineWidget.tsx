import { useState } from "react";
import { Code } from "@phosphor-icons/react";
import type { InlineWidget } from "../../shared/inline-widget";
import { IconButton } from "./UI";
import "./inline-widget.css";

const format = new Intl.NumberFormat("ru-RU", { maximumSignificantDigits: 9 });

export default function InlineWidgetCard({
  block,
  onSource,
}: {
  block: InlineWidget;
  onSource?: () => void;
}) {
  const [index, select] = useState(0);
  const series = block.series[index] ?? block.series[0];
  const bars = block.view === "bars";
  const values = block.series.flatMap((s) => s.items.map((item) => item.value));
  // One scale across tabs. Negative values extend left of the shared zero.
  const min = Math.min(0, ...values),
    max = Math.max(0, ...values);
  const position = (v: number) => 100 * ((v - min) / (max - min || 1));
  return (
    <section
      className="inline-widget"
      aria-label={block.title}
      contentEditable={false}
    >
      <header>
        <strong>{block.title}</strong>
        {onSource && (
          <IconButton label="Редактировать Markdown блока" onClick={onSource}>
            <Code size={16} />
          </IconButton>
        )}
      </header>
      {block.series.length > 1 ? (
        <div className="inline-widget-tabs" role="group" aria-label="Сценарий">
          {block.series.map((s, i) => (
            <button
              type="button"
              key={i}
              aria-pressed={series === s}
              onClick={() => select(i)}
            >
              {s.label}
            </button>
          ))}
        </div>
      ) : (
        <small>{series.label}</small>
      )}
      <div className={bars ? "inline-widget-bars" : "inline-widget-metrics"}>
        {series.items.map(({ label, value, note }, i) => (
          <div key={i} className="inline-widget-item">
            <span>{label}</span>
            <strong>
              {format.format(value)}
              {block.unit && " " + block.unit}
            </strong>
            {bars && (
              <div className="inline-widget-track" aria-hidden="true">
                <div
                  style={{
                    left: position(Math.min(0, value)) + "%",
                    width: Math.abs(position(value) - position(0)) + "%",
                  }}
                />
              </div>
            )}
            {note && <small>{note}</small>}
          </div>
        ))}
      </div>
    </section>
  );
}
