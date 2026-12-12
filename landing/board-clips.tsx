import type { CSSProperties } from "react";

import { Check, PencilSimple, Plus, Trash, X } from "@phosphor-icons/react";
import { AgentWorkIndicator } from "../src/client/agents/AgentWorkIndicator";
import { Select } from "../src/client/components/Select";
import { ColorFields, ColorSurface } from "../src/client/colors/ColorControls";
import { hexToRgb, rgbToHsv } from "../src/client/colors/color-values";
import "../src/client/colors/color-picker.css";
import CartesianPlot from "../src/client/board/chart-kit/CartesianPlot";
import { trendLine } from "../src/client/board/chart-kit/bklit/trend-line";
import TableView from "../src/client/board/TableView";
import { chartSeries } from "../src/client/board/model";
import { CHART_PALETTES } from "../src/shared/chart-appearance";
import { createTableSpec } from "../src/shared/tableModel";
import type { ChartSpec } from "../src/shared/types";
import { SqlCode } from "./SqlCode";
import { districts, format, series } from "./data";
import "../src/client/board/board.css";
import "../src/client/board/chart-kit/charts.css";
import "../src/client/board/sql-table-column-editor.css";
import "./board-clips.css";

// Fixed snapshots of the synthetic apartments project. The components never
// request data from the viewer's Miracle instance.
const markets = [
  { id: "district", name: "Район", type: "VARCHAR" },
  { id: "new", name: "Первичный", type: "INT" },
  { id: "resale", name: "Вторичный", type: "INT" },
];
const prices = [
  ["Центр", 341, 315],
  ["Запад", 256, 234],
  ["Юг", 217, 195],
];

const brand = {
  id: "brand",
  name: "Фирменная",
  colors: ["#FFB540", "#A87BFA"],
};
const palettes = [...CHART_PALETTES, brand];
const options = palettes.map(({ id, name }) => ({ value: id, label: name }));

function Palette({ palette }: { palette: (typeof palettes)[number] }) {
  const spec: ChartSpec = {
    kind: "bar",
    x: "district",
    y: ["new", "resale"],
    legend: true,
    showYAxis: false,
    showLabels: true,
  };
  const series = chartSeries(markets, prices, spec);
  const { id, colors } = palette;
  return (
    <div className={`bc-palette bc-${id}`}>
      <div className="board-artifact">
        <strong>Цена м², тыс. ₽</strong>
        <div className="bc-bars">
          <CartesianPlot
            columns={markets}
            spec={spec}
            series={series}
            colors={colors}
            label="Медианы по районам"
          />
        </div>
        <div className="bc-legend">
          {series.map((item, i) => (
            <span key={item.name}>
              <i style={{ background: colors[i] }} />
              {item.name}
            </span>
          ))}
        </div>
      </div>
      <div className="board-chart-colors">
        <label>
          Палитра
          <Select aria-label="Палитра" value={id} options={options} />
        </label>
        <div className="board-chart-palette-preview">
          {colors.map((color) => (
            <span key={color} style={{ background: color }} />
          ))}
        </div>
        {["Стили серий", "Условное оформление"].map((title) => (
          <details className="board-chart-series-colors" key={title}>
            <summary>{title}</summary>
          </details>
        ))}
      </div>
    </div>
  );
}

// Show the expanded custom color controls without
// reading or writing the visitor's saved colors.
function BrandEditor() {
  const [first, next] = brand.colors;
  const hsv = rgbToHsv(hexToRgb(next)!);
  return (
    <div className="bc-editor">
      <strong>Палитры графиков</strong>
      <div className="bc-name">
        <b>{brand.name}</b>
        <PencilSimple />
        <Trash />
      </div>
      <div className="bc-swatches">
        <i style={{ background: first }} />
        <i className="bc-added" style={{ background: next }} />
        <Plus />
      </div>
      <div className="bc-picker">
        <ColorSurface active value={hsv} onChange={() => {}} />
        <ColorFields active color={next} hue={hsv.h} onChange={() => false} />
        <div className="bc-confirm">
          <span>Отмена</span>
          <span>Добавить</span>
        </div>
      </div>
    </div>
  );
}

function PaletteClip() {
  return (
    <>
      <Palette palette={CHART_PALETTES.find((p) => p.id === "cool")!} />
      <Palette palette={brand} />
      <BrandEditor />
      <div className="bc-menu">
        {palettes.map(({ id, name }) => (
          <span key={id}>
            {id === "cool" && <Check weight="bold" />}
            {name}
          </span>
        ))}
      </div>
    </>
  );
}

const columns = [
  { id: "district", name: "Район", type: "VARCHAR" },
  { id: "sale", name: "Цена", type: "BIGINT" },
  { id: "area", name: "Площадь", type: "DOUBLE" },
  { id: "rate", name: "₽/м²", type: "BIGINT" },
];
const deals = [
  ["Центр", 10944000, 32.7],
  ["Запад", 10525000, 42.4],
  ["Север", 18409000, 83.8],
  ["Юг", 13828000, 82.5],
] as const;
const rows = deals.map(([district, price, area]) => [
  district,
  price,
  area,
  Math.round(price / area),
]);
const formula = "ROUND([Цена] / [Площадь])";
const table = createTableSpec(columns);
table.columns = {
  sale: { format: "number", decimals: 0 },
  rate: {
    format: "number",
    decimals: 0,
    display: "color-background",
    thresholds: [
      { value: "0", color: "green" },
      { value: "210000", color: "blue" },
      { value: "300000", color: "yellow" },
    ],
  },
};

function TableClip() {
  return (
    <>
      <div className="bc-table board-artifact" data-board-table-card="">
        <TableView
          result={{ id: "deals", columns, rowCount: rows.length }}
          initialRows={rows}
          spec={table}
        />
      </div>
      {/* A close crop of the expression and actions in SqlTableColumnEditor.
          Keep the editor text local so this clip does not load Monaco. */}
      <aside className="sql-column-editor">
        <div className="sql-column-heading">
          <div>
            <span>Столбец</span>
            <h2>Новый столбец</h2>
          </div>
          <X />
        </div>
        <div className="sql-column-expression-label">
          <span>SQL-выражение</span>
          <span>Для всех строк</span>
        </div>
        <div className="sql-column-expression">
          <span>1</span>
          <code>
            <SqlCode code={formula} />
          </code>
        </div>
        <div className="sql-column-actions">
          <button type="button">Отмена</button>
          <button type="button" className="primary">
            Добавить столбец
          </button>
        </div>
      </aside>
    </>
  );
}

const rooms = [1448, 2053, 1075, 224];
const roomColors = [1, 0, 2, 4].map((index) => districts[index][3]);
const total = rooms.reduce((sum, n) => sum + n, 0);
const percent = (ratio: number) =>
  (ratio * 100).toFixed(1).replace(".", ",") + "%";

// Custom chart bodies in Miracle are authored by the agent. Both examples
// use the same local-only SVG/HTML interactions as a custom board result.
function ChartClip() {
  return (
    <div className="board-artifact bc-chart">
      <strong>Сделки по числу комнат</strong>
      <AgentWorkIndicator
        work={{
          target: { kind: "board-node", boardId: "market", id: "rooms" },
          turnId: "show-share",
          chatId: "analysis",
          startedAt: "",
        }}
      />
      <div className="bc-chart-body">
        <div className="bc-donut">
          <svg viewBox="0 0 100 100" fill="none" strokeWidth="13">
            <circle
              className="bc-ticks"
              cx="50"
              cy="50"
              r="48.5"
              pathLength="100"
              stroke="#cdd4db77"
              strokeDasharray=".38 .62"
              strokeWidth="2"
            />
            {rooms.map((amount, index) => {
              const start = rooms
                .slice(0, index)
                .reduce((sum, n) => sum + n, 0);
              return (
                <circle
                  key={index}
                  className={index === 1 ? "bc-accent-arc" : "bc-arc"}
                  cx="50"
                  cy="50"
                  r="39"
                  pathLength="100"
                  stroke={roomColors[index]}
                  strokeDasharray={`${(100 * amount) / total - 0.9} 100`}
                  strokeDashoffset={(-100 * start) / total}
                />
              );
            })}
          </svg>
          <span>
            {format(total)}
            <small>сделок</small>
          </span>
          <span>
            {percent(rooms[1] / total)}
            <small>2 комнаты</small>
          </span>
        </div>
        <div className="bc-room-list">
          {rooms.map((amount, i) => (
            <div key={i}>
              <i style={{ background: roomColors[i] }} />
              {i + 1} {i ? "комнаты" : "комната"}
              <b>{format(amount)}</b>
              <span>{percent(amount / total)}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function WidgetClip() {
  const [district, , rate, color] = districts[0];
  const monthlyPrices = series[0];
  const { path, points } = trendLine(monthlyPrices, 132, 49);
  const last = points.at(-1)!;
  const growth = monthlyPrices.at(-1)! / monthlyPrices[0] - 1;
  const areas = Array.from({ length: 26 }, (_, index) => 40 + index);
  return (
    <div className="board-artifact bc-widget">
      <strong>Стоимость квартиры · {district}</strong>
      <div className="bc-trend">
        <span>
          <b>+{percent(growth)}</b> за год
        </span>
        <svg viewBox="0 0 132 49">
          <defs>
            <linearGradient id="bc-trend-fill" x1="0" x2="0" y1="0" y2="1">
              <stop stopColor={color} stopOpacity=".32" />
              <stop offset="1" stopColor={color} stopOpacity="0" />
            </linearGradient>
          </defs>
          <path d="M5 24H127" stroke="#ffffff30" strokeDasharray="3 3" />
          <path d={path + "L127 49H5Z"} fill="url(#bc-trend-fill)" />
          <path d={path} fill="none" stroke={color} strokeWidth="2" />
          <circle cx={last.x} cy={last.y} r="3.5" fill={color} />
        </svg>
      </div>
      <div className="bc-budget">
        <div>
          {areas.map((area) => (
            <span key={area}>{format(rate * area)} ₽</span>
          ))}
        </div>
      </div>
      <div className="bc-area">
        <span>Медиана {format(rate)} ₽/м²</span>
        <div>
          {areas.map((area) => (
            <span key={area}>{area} м²</span>
          ))}
        </div>
      </div>
      <div className="bc-slider">
        <i />
      </div>
      <div className="bc-range">
        <span>30 м²</span>
        <span>80 м²</span>
      </div>
    </div>
  );
}

const clips = {
  palette: { Scene: PaletteClip, duration: 6500 },
  table: { Scene: TableClip, duration: 5600 },
  chart: { Scene: ChartClip, duration: 5600 },
  widget: { Scene: WidgetClip, duration: 5200 },
};

export function BoardClip({ name }: { name: keyof typeof clips }) {
  const { Scene, duration } = clips[name];
  return (
    <div
      className={"bc-scene bc-scene-" + name + " board-workspace"}
      style={{ "--bc-duration": duration + "ms" } as CSSProperties}
      inert
      aria-hidden="true"
    >
      <Scene />
      <svg className="bc-cursor" viewBox="0 0 18 24">
        <path d="M1 1L16 11.6l-7 1.1 4.2 7.7-3.4 1.8-4.1-7.9L1 19Z" />
      </svg>
    </div>
  );
}
