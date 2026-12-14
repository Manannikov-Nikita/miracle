import type { CSSProperties, ReactNode } from "react";

import {
  CaretDown,
  CaretLeft,
  CaretRight,
  ChatCircleText,
  Check,
  Function as FunctionIcon,
  PencilSimple,
  Plus,
  Trash,
  X,
} from "@phosphor-icons/react";
import { AgentWorkIndicator } from "../src/client/agents/AgentWorkIndicator";
import { ColorFields, ColorSurface } from "../src/client/colors/ColorControls";
import { hexToRgb, rgbToHsv } from "../src/client/colors/color-values";
import "../src/client/colors/color-picker.css";
import CartesianPlot from "../src/client/board/chart-kit/CartesianPlot";
import { columnTypes } from "../src/client/board/sql-column-types";
import { chartSeries } from "../src/client/board/model";
import { CHART_PALETTES } from "../src/shared/chart-appearance";
import { formatVisualFormulaColumnReference } from "../src/shared/visual-table-formula";
import { formatSqlTableCell } from "../src/shared/visual-table-cells";
import type { ChartSpec } from "../src/shared/types";
import { SqlCode } from "./SqlCode";
import { format } from "./data";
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

function Swatches({ colors }: { colors: string[] }) {
  return (
    <span className="board-chart-palette-preview">
      {colors.map((color) => (
        <span key={color} style={{ background: color }} />
      ))}
    </span>
  );
}

function Palette({ palette }: { palette: (typeof palettes)[number] }) {
  const spec: ChartSpec = {
    kind: "bar",
    x: "district",
    y: ["new", "resale"],
    legend: true,
    showYAxis: false,
    xLabelStep: 1,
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
        <div className="bc-palette-field">
          Палитра
          <div className="bc-palette-trigger">
            <Swatches colors={colors} />
            <CaretDown />
          </div>
        </div>
        {["Стили серий", "Условное оформление"].map((title) => (
          <div className="bc-palette-section" key={title}>
            <CaretRight />
            {title}
          </div>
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
        {palettes.map(({ id, name, colors }) => (
          <div key={id}>
            {id === "cool" && <Check weight="bold" />}
            <Swatches colors={colors} />
            <span className="board-chart-palette-name">{name}</span>
          </div>
        ))}
      </div>
    </>
  );
}

const columns = [
  { name: "Район", type: "text" },
  { name: "Цена", type: "number" },
  { name: "Площадь", type: "number" },
  { name: "₽/м²", type: "number" },
] as const;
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
const price = formatVisualFormulaColumnReference(columns[1].name);
const area = formatVisualFormulaColumnReference(columns[2].name);
const formula = `ROUND(${price} / ${area})`;

function ColumnType({ type }: { type: keyof typeof columnTypes }) {
  const { icon: Icon, label } = columnTypes[type];
  return (
    <span>
      <Icon />
      {label}
    </span>
  );
}

function TableClip() {
  return (
    <>
      <div className="bc-table board-artifact">
        <table>
          <thead>
            <tr>
              {columns.map(({ name }) => (
                <th key={name}>{name}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row[0]}>
                {columns.map(({ name, type }, index) => (
                  <td key={name}>{formatSqlTableCell(row[index], type)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="bc-add-column">
        <Plus />
      </div>
      <div className="bc-type-menu">
        <ColumnType type="text" />
        <ColumnType type="number" />
        <ColumnType type="boolean" />
        <span>
          <FunctionIcon />
          Формула
        </span>
      </div>
      {/* Match the anchored formula editor without loading Monaco or executing SQL. */}
      <aside className="sql-column-editor">
        <div className="sql-column-heading">
          <h2>Новый столбец с формулой</h2>
          <X />
        </div>
        <div className="bc-form-row">
          Название
          <span className="bc-column-name">{columns[3].name}</span>
        </div>
        <div className="bc-form-row">
          Тип результата
          <div className="bc-result-type">
            <ColumnType type="number" />
            <ColumnType type="text" />
            <ColumnType type="boolean" />
          </div>
        </div>
        <div className="bc-form-row">
          <div className="sql-column-expression">
            <FunctionIcon />
            <code style={{ "--chars": formula.length } as CSSProperties}>
              <SqlCode code={formula} />
            </code>
          </div>
          <span className="bc-insert">
            Столбцы <CaretDown />
          </span>
        </div>
        <div className="bc-form-footer">
          <div className="bc-preview">
            = {formatSqlTableCell(rows[0][3], "number")}
            <span>1 из {rows.length}</span>
            <CaretLeft />
            <CaretRight />
          </div>
          <div className="sql-column-actions">
            <button type="button">Отмена</button>
            <button type="button" className="primary">
              Добавить столбец
            </button>
          </div>
        </div>
      </aside>
    </>
  );
}

// Keep the request visible alongside the agent's result, even on a still frame.
function AgentExample({
  kind,
  request,
  children,
}: {
  kind: "chart" | "widget";
  request: string;
  children: ReactNode;
}) {
  return (
    <>
      <div className="bc-request">
        <ChatCircleText /> {request}
      </div>
      <div className={`board-artifact bc-agent-result bc-${kind}`}>
        <AgentWorkIndicator
          compact
          work={{
            target: { kind: "board-node", boardId: "orders", id: kind },
            turnId: "create-" + kind,
            chatId: "analysis",
            startedAt: "",
          }}
        />
        {children}
      </div>
    </>
  );
}

const channels = [
  { name: "Поиск", orders: 620, color: "#68aeff" },
  { name: "Реклама", orders: 840, color: "#44debe" },
  { name: "Соцсети", orders: 320, color: "#a08bff" },
  { name: "Рассылки", orders: 220, color: "#f4b868" },
];
const totalOrders = channels.reduce((sum, item) => sum + item.orders, 0);
const share = (orders: number) => (100 * orders) / totalOrders;

function ChartClip() {
  return (
    <AgentExample
      kind="chart"
      request="Покажи доли каналов на кольцевой диаграмме"
    >
      <strong>Заказы по каналам</strong>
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
            {channels.map(({ name, orders, color }, index) => {
              const start = channels
                .slice(0, index)
                .reduce((sum, item) => sum + item.orders, 0);
              return (
                <circle
                  key={name}
                  className={index === 1 ? "bc-accent-arc" : "bc-arc"}
                  cx="50"
                  cy="50"
                  r="39"
                  pathLength="100"
                  stroke={color}
                  strokeDasharray={`${share(orders) - 0.9} 100`}
                  strokeDashoffset={-share(start)}
                />
              );
            })}
          </svg>
          <span>
            {format(totalOrders)}
            <small>заказов</small>
          </span>
          <span>
            {share(channels[1].orders)}%<small>{channels[1].name}</small>
          </span>
        </div>
        <div className="bc-channels">
          {channels.map(({ name, orders, color }) => (
            <div key={name}>
              <i style={{ background: color }} />
              {name}
              <b>{format(orders)}</b>
              <span>{share(orders)}%</span>
            </div>
          ))}
        </div>
      </div>
    </AgentExample>
  );
}

const orderValue = 2500;
const discounts = Array.from({ length: 26 }, (_, index) => 10 + index);

function WidgetClip() {
  return (
    <AgentExample kind="widget" request="Добавь калькулятор выручки со скидкой">
      <strong>Выручка со скидкой</strong>
      <div className="bc-revenue">
        <div>
          {discounts.map((discount) => (
            <span key={discount}>
              {format((totalOrders * orderValue * (100 - discount)) / 100)} ₽
            </span>
          ))}
        </div>
      </div>
      <div className="bc-discount">
        <span>
          {format(totalOrders)} заказов по {format(orderValue)} ₽
        </span>
        <div>
          {discounts.map((discount) => (
            <span key={discount}>Скидка {discount}%</span>
          ))}
        </div>
      </div>
      <div className="bc-slider">
        <i />
      </div>
      <div className="bc-range">
        <span>0%</span>
        <span>50%</span>
      </div>
    </AgentExample>
  );
}

const clips = {
  palette: { Scene: PaletteClip, duration: 6500 },
  table: { Scene: TableClip, duration: 8200 },
  chart: { Scene: ChartClip, duration: 7400 },
  widget: { Scene: WidgetClip, duration: 8000 },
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
