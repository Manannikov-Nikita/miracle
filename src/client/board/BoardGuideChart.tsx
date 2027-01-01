import { useState } from "react";
import { chartAggregate } from "../../shared/tableModel";
import type { ChartAggregate } from "../../shared/types";
import { Select } from "../components/Select";
import { Spark } from "./BoardGuideLessons";
import { chartAggregateOptions } from "./chart-metrics";
import "./board-guide-chart.css";

type Props = { active: boolean; onComplete: () => void };

// Two regions per month, as in the sample query. Keep the scale fixed when
// switching from sums to averages so the change is visible in the bars too.
const sales = [
  { month: "Янв", rows: [[45], [35]] },
  { month: "Фев", rows: [[70], [50]] },
  { month: "Мар", rows: [[120], [60]] },
];

export default function BoardGuideChart({ active, onComplete }: Props) {
  const [method, setMethod] = useState<ChartAggregate>("sum");
  const done = method === "avg";
  const bars = sales.map(({ month, rows }) => ({ month, value: Number(chartAggregate(rows, 0, method)) }));
  const instruction = done ? "Верно! Теперь видна средняя выручка двух регионов за каждый месяц."
    : method === "median" ? "Здесь медиана совпала со средним. Выберите «Среднее»."
    : method === "sum" ? "Нажмите «Сумма» рядом с выручкой и выберите «Среднее»."
    : "Чтобы сравнить среднюю выручку по месяцам, выберите «Среднее».";

  return (
    <>
      <p className="board-practice-instruction" role="status">{instruction}</p>
      <div className="board-practice-scene guide-chart">
        <div className="guide-chart-metric">
          <b>Выручка</b>
          <Select
            key={active ? "active" : "inactive"}
            aria-label="Агрегация · Выручка"
            options={chartAggregateOptions}
            value={method}
            disabled={!active || done}
            onValueChange={value => {
              if (!active || done) return;
              setMethod(value as ChartAggregate);
              if (value === "avg") onComplete();
            }}
          />
          <svg className="guide-chart-hint" viewBox="0 0 62 36" aria-hidden="true">
            {done ? <path className="board-guide-data" strokeWidth="3" d="M7 18Q12 22 15 28Q25 12 38 5" />
              : <path className="board-guide-gold" d="M57 30C58 12 41 8 39 18S57 23 43 12Q30 2 5 15M12 5L4 15 16 19" />}
          </svg>
        </div>
        <svg className="guide-chart-plot" viewBox="0 0 360 184" role="img"
          aria-label={bars.map(({ month, value }) => `${month} ${value}`).join(", ")}>
          {bars.map(({ month, value }, i) => {
            const height = Math.max(3, value * 116 / 180);
            return (
              <g key={month} transform={`translate(${72 + 108 * i} 150)`} textAnchor="middle">
                <path className={done ? "board-guide-data" : "board-guide-chart"}
                  fill="currentColor" fillOpacity=".22"
                  d={`M-31 0L-30 ${-height} Q-4 ${-height + (i === 1 ? 2 : -2)} 31 ${-height}L30 0`} />
                <text style={{ transform: `translateY(${-height - 10}px)` }}>{value}</text>
                <text y="25">{month}</text>
              </g>
            );
          })}
          <path d="M12 150Q135 148 348 150" />
          {done && (
            <g className="guide-chart-answer">
              <g className="board-guide-data" transform="translate(53 39) rotate(-4)">
                <text>(45 + 35) / 2</text>
                <path d="M34 10Q12 20 17 45M9 36L17 46 24 35" />
              </g>
              <g transform="translate(314 39)"><Spark /></g>
              <g transform="translate(335 55) scale(.6)"><Spark /></g>
            </g>
          )}
        </svg>
      </div>
    </>
  );
}
