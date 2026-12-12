import { memo } from "react";
import { Cursor } from "@phosphor-icons/react";
import TextBlockContent from "../src/client/board/TextBlockContent";
import { Tools } from "./Market";
import { ease, format, roomsByDistrict } from "./data";
import "./rooms-board.css";

const breakdown = roomsByDistrict
  .map(([name, count, two, one, three, four], index) => ({
    name,
    index,
    count,
    two,
    portions: [two, one, three, four].map((n) => n / count),
    share: two / count,
  }))
  .sort((a, b) => b.share - a.share);
const leader = breakdown[0];
const count = breakdown.reduce((n, district) => n + district.count, 0);
const two = breakdown.reduce((n, district) => n + district.two, 0);
const city = two / count;
const pct = (share: number) => (share * 100).toFixed(1).replace(".", ",");
const categories = [
  ["2 комнаты", "#47e5bf"],
  ["1 комната", "#699ff3"],
  ["3 комнаты", "#ae8bf5"],
  ["4 комнаты", "#ffba77"],
];

const Header = memo(function Header() {
  return (
    <div className="rb-heading">
      <TextBlockContent
        text="Продажи по числу комнат"
        textStyle={{ fontSize: 28, bold: true }}
        editable={false}
        onChange={() => {}}
      />
      <TextBlockContent
        text={`${format(count)} сделок  ·  ${breakdown.length} районов`}
        textStyle={{ fontSize: 15, textAlign: "right", textColor: "#bbc0ca" }}
        editable={false}
        onChange={() => {}}
      />
    </div>
  );
});

function Mix({ time, offset }: { time: number; offset: number }) {
  const sort = ease(time, 0.24, 0.4);
  const focus = ease(time, 0.4, 0.54);
  return (
    <section
      className="board-artifact rb-mix"
      style={{ transform: `translateX(${offset}px)` }}
    >
      <div className="rb-legend">
        {categories.map(([label, color]) => (
          <span key={label}>
            <i style={{ background: color }} />
            {label}
          </span>
        ))}
      </div>
      <svg viewBox="0 0 472 430">
        <text x="0" y="16">
          Район
        </text>
        <text x="471" y="16" textAnchor="end">
          Всего
        </text>
        {[0, 25, 50, 75, 100].map((tick) => (
          <g key={tick} transform={`translate(${96 + 3.28 * tick} 0)`}>
            <text y="16" textAnchor={tick === 100 ? "end" : "middle"}>
              {tick}%
            </text>
            <path d="M0 30V416" stroke="#484b52" strokeDasharray="3 4" />
          </g>
        ))}
        {breakdown.map(({ name, index, count, portions }, rank) => {
          const y = 63 + 64 * (index + sort * (rank - index));
          const grow = ease(time, index * 0.012, 0.17 + index * 0.012);
          return (
            <g
              key={name}
              transform={`translate(0 ${y})`}
              opacity={rank === 0 ? 1 : 1 - 3 * sort * (1 - sort)}
            >
              <text
                className={rank === 0 && focus > 0.4 ? "rb-first" : "rb-name"}
                y="5"
              >
                {name}
              </text>
              <text x="470" y="5" textAnchor="end" className="rb-name">
                {format(count)}
              </text>
              {portions.map((part, i) => {
                const x =
                  96 +
                  328 * portions.slice(0, i).reduce((a, b) => a + b, 0) * grow;
                const width = 328 * part * grow;
                return (
                  <g key={i}>
                    <rect
                      x={x}
                      y="-18"
                      width={Math.max(0, width - 1.5)}
                      height="36"
                      rx="4"
                      fill={categories[i][1]}
                      opacity={i === 0 ? 1 : 1 - 0.25 * focus}
                    />
                    {i < 3 && (
                      <text
                        x={x + width / 2}
                        y="5"
                        textAnchor="middle"
                        opacity={ease(grow, 0.75, 1)}
                        className={i === 0 ? "rb-main-pct" : "rb-pct"}
                      >
                        {pct(part)}%
                      </text>
                    )}
                  </g>
                );
              })}
              {rank === 0 && (
                <rect
                  x="92"
                  y="-22"
                  width={328 * portions[0] + 6}
                  height="44"
                  rx="7"
                  stroke="#76ffda"
                  strokeWidth="1.5"
                  fill="none"
                  pathLength={1}
                  strokeDasharray="1"
                  strokeDashoffset={1 - focus}
                />
              )}
            </g>
          );
        })}
      </svg>
    </section>
  );
}

function Comparison({ time }: { time: number }) {
  const p = ease(time, 0.31, 0.49);
  const callout = ease(time, 0.51, 0.62);
  return (
    <section
      className="rb-compare"
      style={{ opacity: p, transform: `translateY(${(1 - p) * 18}px)` }}
    >
      <strong>Доля двушек</strong>
      <b
        style={{
          opacity: callout,
          transform: `translateX(${(1 - callout) * 20}px)`,
        }}
      >
        +{pct(leader.share - city)} п. п.
      </b>
      <div>
        <div>
          <span>{leader.name}</span>
          <strong>{pct(leader.share)}%</strong>
          <span>
            {leader.two} из {leader.count}
          </span>
        </div>
        <div>
          <span>Весь город</span>
          <strong>{pct(city)}%</strong>
          <span>
            {format(two)} из {format(count)}
          </span>
        </div>
      </div>
    </section>
  );
}

// Offsets keep the two closest pairs readable in this fixed-size viewport.
const labelPositions = {
  Север: [11, -1],
  Запад: [-10, 9],
  Юг: [-10, -10],
  Набережная: [-10, -4],
  Восток: [-8, 20],
  Центр: [10, -8],
};
const x = (n: number) => 43 + (n - 750) * 1.88;
const y = (share: number) => 10 + (0.46 - share) * 3350;

function Scatter({ time }: { time: number }) {
  const enter = ease(time, 0.3, 0.46);
  return (
    <section
      className="board-artifact rb-scatter"
      style={{ opacity: enter, transform: `translateX(${(1 - enter) * 52}px)` }}
    >
      <strong>Доля двушек по районам</strong>
      <svg viewBox="0 0 250 260">
        {[750, 800, 850].map((tick) => (
          <g key={tick}>
            <path
              d={`M${x(tick)} 10V216`}
              stroke="#484b52"
              strokeDasharray="3 4"
            />
            <text x={x(tick)} y="234" textAnchor="middle">
              {tick}
            </text>
          </g>
        ))}
        <text x={x(800)} y="257" textAnchor="middle">
          Число сделок
        </text>
        {[0.46, city, 0.4].map((share) => (
          <g key={share} transform={`translate(0 ${y(share)})`}>
            <text y="4" fill={share === city ? "#ffcf87" : undefined}>
              {share === city ? pct(share) : share * 100}%
            </text>
            <path
              d="M43 0H241"
              stroke={share === city ? "#ffcf87" : "#484b52"}
              strokeDasharray="3 4"
            />
          </g>
        ))}
        {breakdown.map(({ name, share, count }, rank) => {
          const [dx, dy] = labelPositions[name];
          const p = ease(time, 0.38 + rank * 0.018, 0.53 + rank * 0.018);
          const color =
            rank === 0 ? "#47e5bf" : share > city ? "#86baff" : "#b59aff";
          return (
            <g
              key={name}
              transform={`translate(${x(count)} ${y(share)})`}
              opacity={p}
            >
              {rank === 0 && (
                <circle r={10 * p} fill={color} fillOpacity=".22" />
              )}
              <circle
                r={5 * p}
                stroke="#202225"
                strokeWidth="1.5"
                fill={color}
              />
              <text
                x={dx}
                y={dy}
                textAnchor={dx < 0 ? "end" : "start"}
                fill={color}
              >
                {name}
              </text>
            </g>
          );
        })}
      </svg>
    </section>
  );
}

export function RoomsBoard({ time }: { time: number }) {
  const offset = (1 - ease(time, 0.13, 0.32)) * 147;
  const select = ease(time, 0.25, 0.4);
  const compare = ease(time, 0.46, 0.57);
  return (
    <div className="board-workspace market rb-board">
      <Header />
      <Mix time={time} offset={offset} />
      <Comparison time={time} />
      <Scatter time={time} />
      <div
        className="agent-hand"
        style={{
          left: offset + 91 + 181 * select + 458 * compare,
          top: 109 + 106 * select - 121 * compare,
          opacity: ease(time, 0.04, 0.1) - ease(time, 0.57, 0.63),
        }}
      >
        <Cursor size={23} weight="fill" />
        <b>Codex</b>
      </div>
      <Tools />
    </div>
  );
}
