import { memo, useId } from "react";
import {
  ArrowUpRight,
  ArrowsOutSimple,
  SlidersHorizontal,
  TextT,
  Shapes,
  Note,
  MarkdownLogo,
  Table,
  Plus,
  Minus,
  CornersOut,
} from "@phosphor-icons/react";
import { line, curveMonotoneX } from "d3-shape";
import StickyNoteEditor from "../src/client/board/StickyNoteEditor";
import { districts, months, series, ease, format } from "./data";
import "../src/client/board/board.css";
import "./market.css";

const baseline = 264;
const trendY = (value: number) => baseline - (value - 140) * 0.92;
const lines = series.map((values) =>
  line<number>()
    .x((_, i) => 36 + (455 * i) / 23)
    .y((v) => trendY(v))
    .curve(curveMonotoneX)(values)!,
);
const TrendLines = memo(function TrendLines() {
  const id = useId();
  return (
    <>
      <defs>
        <linearGradient id={id} x2="0" y2="1">
          <stop stopColor="#46d8ba" stopOpacity=".17" />
          <stop offset="1" stopColor="#46d8ba" stopOpacity="0" />
        </linearGradient>
      </defs>
      {[150, 200, 250, 300, 350].map((v) => (
        <g key={v} transform={"translate(0 " + trendY(v) + ")"}>
          <path d="M36 0H491" stroke="#484a51" strokeDasharray="3 3" />
          <text x="0" y="4">
            {v}
          </text>
        </g>
      ))}
      {months.map((label, i) => (
        <text key={label} x={36 + i * 39.56} y={baseline + 17}>
          {label}
        </text>
      ))}
      <path
        d={lines[0] + ` L491 ${baseline} L36 ${baseline}Z`}
        fill={"url(#" + id + ")"}
      />
      {lines.map((d, i) => {
        const color = districts[i][3];
        const y = trendY(series[i].at(-1)!);
        return (
          <g key={d}>
            <path
              d={d}
              stroke={color}
              fill="none"
              strokeWidth={i === 0 ? 2.8 : 2}
            />
            <circle cx="491" cy={y} r={3.5} fill={color} stroke="#202225" />
            <text
              x={501}
              y={y + 4 + [0, 0, -1, -5, 4, 4][i]}
              style={{ fill: color, fontWeight: 550 }}
            >
              {districts[i][0]}
            </text>
          </g>
        );
      })}
    </>
  );
});

// This custom SVG mirrors the kind of inline chart an agent places on a board.
export function Trends({ time = 1 }: { time?: number }) {
  const pos = ease(time, 0.05, 0.58) * 18;
  const peak = series[0][Math.round(pos)];
  const x = 36 + (455 * Math.round(pos)) / 23;
  const y = trendY(peak);
  return (
    <section className="market-chart trends">
      <strong>
        Динамика цен по районам <small>тыс. ₽/м²</small>
      </strong>
      <svg viewBox="0 0 584 290">
        <TrendLines />
        <path
          d={`M${x} 36V${baseline}`}
          stroke="#c1ccce"
          strokeOpacity=".6"
          strokeDasharray="3 4"
        />
        <circle cx={x} cy={y} r={10} fill="#41eac03b" />
        <circle
          cx={x}
          cy={y}
          r={4.5}
          stroke="#164e46"
          strokeWidth="2"
          fill="#61f7cc"
        />
        <g transform={"translate(" + x + " " + y + ")"}>
          <rect x={-25} y={-31} width={50} height={21} rx="5" fill="#8beacf" />
          <text
            textAnchor="middle"
            y={-16}
            style={{ fill: "#10382f", fontSize: 14, fontWeight: 650 }}
          >
            {peak}
          </text>
        </g>
      </svg>
    </section>
  );
}

const HeatMap = memo(function HeatMap() {
  const colors = [
    "#643f59",
    "#92566c",
    "#c76b7e",
    "#df8d89",
    "#494851",
    "#2e595a",
    "#30776c",
    "#37a28a",
    "#4cc7a6",
    "#99e5bb",
  ];
  return (
    <section className="market-chart heat">
      <strong>
        Изменение цены <small>% за месяц</small>
      </strong>
      <div>
        {districts.map(([name], i) => (
          <div key={name}>
            <span>{name}</span>
            {months.map((month, j) => {
              const row = series[i],
                end = row[j * 2 + 1],
                start = row[Math.max(0, j * 2 - 1)];
              const change = Math.round((end / start - 1) * 100);
              const color =
                colors[Math.max(0, Math.min(9, 4 + Math.round(change / 2)))];
              return (
                <i
                  key={month}
                  style={{
                    background: color,
                    color: change >= 7 || change <= -7 ? "#172528" : "#fffe",
                  }}
                >
                  {change > 0 ? "+" : ""}
                  {change}
                </i>
              );
            })}
          </div>
        ))}
        <div>
          <span />
          {months.map((m) => (
            <small key={m}>{m.slice(0, 1)}</small>
          ))}
        </div>
      </div>
    </section>
  );
});

export function Rank({ time = 1 }: { time?: number }) {
  return (
    <section className="market-chart rank">
      <strong>
        Медиана <small>₽/м²</small>
      </strong>
      <div>
        {districts.map(([name, , price, color], i) => (
          <div key={name}>
            <span>{name}</span>
            <div>
              <i
                style={{
                  transform:
                    "scaleX(" +
                    (price / 324186) *
                      ease(time, 0.39 + i * 0.035, 0.6 + i * 0.035) +
                    ")",
                  background: color,
                }}
              />
            </div>
            <b
              style={{
                opacity: ease(time, 0.45 + i * 0.035, 0.54 + i * 0.035),
              }}
            >
              {format(price)}
            </b>
          </div>
        ))}
      </div>
    </section>
  );
}

export function Tools() {
  return (
    <>
      <div className="board-tools-dock">
        <div className="board-tools">
          {[
            ArrowsOutSimple,
            Shapes,
            TextT,
            Note,
            MarkdownLogo,
            Table,
            SlidersHorizontal,
          ].map((Icon, i) => (
            <button key={i} className="board-tools-icon">
              <Icon size={18} />
            </button>
          ))}
        </div>
      </div>
      <div className="map-zoom">
        <Plus />
        <Minus />
        <CornersOut />
      </div>
    </>
  );
}

function Markup({ time }: { time: number }) {
  const marker = useId();
  const first = ease(time, 0.2, 0.39);
  const second = ease(time, 0.45, 0.67);
  return (
    <>
      <svg
        className="market-arrows"
        viewBox="0 0 840 668"
        fill="none"
        stroke="#f8d879"
        strokeWidth="2.4"
        strokeLinecap="round"
      >
        <defs>
          <marker
            id={marker}
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="m1 1 7 4-7 4" />
          </marker>
        </defs>
        {[
          "M571 68C515 3 388 9 343 104",
          "M659 420 Q781 383 732 326",
          "M499 529 Q366 600 386 466",
        ].map((d, i) => {
          const p = i === 0 ? first : i === 1 ? second : ease(time, 0.59, 0.78);
          return (
            <path
              key={d}
              d={d}
              pathLength={1}
              strokeDasharray="1"
              strokeDashoffset={1 - p}
              opacity={p}
              markerEnd={p > 0.98 ? "url(#" + marker + ")" : undefined}
            />
          );
        })}
      </svg>
      <div
        className="board-artifact-note sticky peak-note"
        style={{
          opacity: first,
          transform: "translateY(" + (1 - first) * -35 + "px) rotate(6deg)",
        }}
      >
        <StickyNoteEditor
          value="Что случилось в октябре?"
          readOnly
          onChange={() => {}}
        />
      </div>
      <div
        className="board-artifact-note sticky check-note"
        style={{
          opacity: second,
          transform: "translateX(" + (1 - second) * 45 + "px) rotate(-6deg)",
        }}
      >
        <StickyNoteEditor
          value="Проверить долю новостроек"
          readOnly
          onChange={() => {}}
        />
      </div>
    </>
  );
}

export function Market({
  time,
  compact = false,
}: {
  time: number;
  compact?: boolean;
}) {
  return (
    <div
      className={
        "board-workspace market " + (compact ? "market-small" : "market-full")
      }
    >
      <Trends time={compact ? time : 1} />
      <HeatMap />
      {compact ? (
        <Rank time={time} />
      ) : (
        <>
          <div
            className="compare-panel"
            style={{
              transform:
                "translate(" +
                -93 * (1 - ease(time, 0, 0.2)) +
                "px," +
                83 * (1 - ease(time, 0, 0.2)) +
                "px)",
            }}
          >
            <Rank />
          </div>
          <div className="market-text">
            <strong>Центр и Восток</strong>
            <div>
              <b>1,74×</b>
              <span>
                <ArrowUpRight />
                137 692 ₽/м²
              </span>
            </div>
            <p>Сравнение медиан · 4 800 сделок</p>
          </div>
          <Markup time={time} />
        </>
      )}
      <Tools />
    </div>
  );
}
