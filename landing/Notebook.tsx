import { memo, type CSSProperties, type ReactNode } from "react";
import { DotsSixVertical, Play } from "@phosphor-icons/react";
import { AgentWorkIndicator } from "../src/client/agents/AgentWorkIndicator";
import { IconButton, Spinner } from "../src/client/components/UI";
import {
  NotebookKernelToolbar,
  NotebookSaveStatus,
} from "../src/client/jupyter/NotebookKernelToolbar";
import { NotebookTable } from "../src/client/jupyter/NotebookTable";
import { PythonCellEditor } from "../src/client/jupyter/PythonCellEditor";
import type { NotebookWorkspace } from "../src/client/jupyter/useJupyterNotebook";
import { districts as sales, ease, roomRows, unit } from "./data";
import "../src/client/jupyter/notebook.css";
import "../src/client/jupyter/outputs.css";
import "./notebook.css";

// Synthetic segment medians (resale and new builds) supplement the SQL result.
const markets = {
  Центр: [315000, 341000],
  Набережная: [275000, 310000],
  Запад: [234000, 256000],
  Север: [212000, 237000],
  Юг: [195000, 217000],
  Восток: [181000, 199000],
} as const;
const districts = sales.map(([name, count, median]) => ({
  name,
  count,
  median,
  resale: markets[name][0],
  primary: markets[name][1],
  premium: (markets[name][1] / markets[name][0] - 1) * 100,
}));
const maxPremium = Math.max(...districts.map(({ premium }) => premium));
const highest = districts[0];
const lowest = districts[districts.length - 1];
const previewCode = (pipeline: boolean) =>
  pipeline
    ? "df.head(3)"
    : `df = duckdb.sql("""SELECT * FROM df JOIN markets USING (Район)
                   ORDER BY "₽/м²" DESC""").df(); df.head(3)`;
const priceCode = `p = df[::-1].set_index("Район")[["Вторичка", "Новостройки", "₽/м²"]] / 1000
m, premium = p["₽/м²"], (p.Новостройки / p.Вторичка - 1) * 100
plt.hlines(p.index, p.Вторичка, p.Новостройки)
for col in p: plt.scatter(p[col], p.index, label=col)
plt.title(f"{m.idxmax()} / {m.idxmin()} · {m.max() / m.min():.2f}×");`;
const shareCode = `rank = duckdb.sql("""SELECT Район, 100.0 * Двушки / Сделок AS доля
                     FROM df ORDER BY доля""").df()
city = 100 * df.Двушки.sum() / df.Сделок.sum()
plt.axvline(city, ls="--"); plt.hlines(rank.Район, city, rank.доля)
plt.scatter(rank.доля, rank.Район, c=rank.доля - city, cmap="cool");`;

const noop = () => {};
const progress = (t: number, from: number, to: number) =>
  unit((t - from) / (to - from));

const Python = memo(function Python({ code }: { code: string }) {
  return (
    <PythonCellEditor
      value={code}
      label="Исходный текст ячейки"
      readOnly
      onChange={noop}
      onRun={noop}
      onComplete={async () => null}
    />
  );
});

function Output({ children }: { children: ReactNode }) {
  return (
    <section className="notebook-output-cell">
      <div className="notebook-output-grip">
        <DotsSixVertical size={17} /> Вывод
      </div>
      <div className="notebook-output-list">{children}</div>
    </section>
  );
}

const Preview = memo(function Preview({ pipeline }: { pipeline: boolean }) {
  const columns = pipeline
    ? ["Район", "Сделок", "Двушки"]
    : ["Район", "Сделок", "₽/м²", "Вторичка", "Новостройки"];
  const rows = pipeline
    ? roomRows.slice(0, 3).map((row) => row.slice(0, 3))
    : districts
        .slice(0, 3)
        .map(({ name, count, median, resale, primary }) => [
          name,
          count,
          median,
          resale,
          primary,
        ]);
  return (
    <article className="jupyter-cell">
      <div className="jupyter-cell-heading">
        Python <code>[1]</code>
        <IconButton label="Выполнить ячейку 1">
          <Play size={14} weight="fill" />
        </IconButton>
      </div>
      <Python code={previewCode(pipeline)} />
      <Output>
        <div className="notebook-output-table">
          <NotebookTable>
            <tbody>
              <tr>
                <th />
                {columns.map((column) => (
                  <th key={column}>{column}</th>
                ))}
              </tr>
              {rows.map((row, i) => (
                <tr key={row[0]}>
                  <th>{i}</th>
                  {row.map((value, j) => (
                    <td key={columns[j]}>{value}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </NotebookTable>
        </div>
      </Output>
    </article>
  );
});

const secondaryInk = "#5cdad2";
const primaryInk = "#baa0ff";
const priceX = (rubles: number) => 158 + (rubles - 180000) / 425;

function Prices({ time }: { time: number }) {
  const reveal = progress(time, 0.49, 0.58);
  return (
    <svg
      viewBox="0 0 760 222"
      role="img"
      aria-label="Цены в новостройках и на вторичном рынке. Медиана в Центре в 1,74 раза выше, чем на Востоке."
    >
      <g transform="translate(0 16)">
        <text x="4" fontSize="16" fontWeight="550">
          {highest.name} / {lowest.name} ·{" "}
          <tspan fill="#ffcd75" opacity={reveal}>
            {(highest.median / lowest.median).toFixed(2).replace(".", ",")}×
          </tspan>
        </text>
        <circle cx="221" cy="-5" r="5" fill={secondaryInk} />
        <text x="232">Вторичка</text>
        <circle cx="332" cy="-5" r="5" fill={primaryInk} />
        <text x="343">Новостройки</text>
        <path d="M473 -11l6 6-6 6-6-6Z" fill="#fff" />
        <text x="485">Медиана</text>
        <text x="754" textAnchor="end" fill="#b5bfca">
          тыс. ₽/м²
        </text>
      </g>
      <g fill="#aeb6c4" fontSize="13">
        <text x="4" y="43">
          Район
        </text>
        {[180, 220, 260, 300, 340].map((tick) => (
          <g key={tick} transform={`translate(${priceX(tick * 1000)} 43)`}>
            <text textAnchor="middle">{tick}</text>
            <path d="M0 7v168" stroke="#484e57" strokeDasharray="3 4" />
          </g>
        ))}
        <text x="650" y="43" textAnchor="end">
          Медиана
        </text>
        <text x="754" y="43" textAnchor="end">
          Δ цены
        </text>
      </g>
      {districts.map(({ name, median, resale, primary, premium }, i) => {
        const part = progress(time - i * 0.007, 0.41, 0.53);
        const mid = priceX(median);
        const x = (n: number) =>
          mid + (priceX(n) - mid) * (1 - (1 - part) ** 3);
        const from = x(resale);
        const to = x(primary);
        const winner = premium === maxPremium;
        const label =
          name === highest.name ? "макс." : name === lowest.name ? "мин." : "";
        return (
          <g key={name} transform={`translate(0 ${64 + i * 28})`}>
            {label && (
              <rect
                y="-13"
                width="760"
                height="26"
                fill="#ffcd75"
                opacity={reveal * 0.065}
              />
            )}
            <text x="4" y="5">
              {name}
            </text>
            <text x="70" y="5" fill="#ffcd75" fontSize="12" opacity={reveal}>
              {label}
            </text>
            <path d="M140 0h410" stroke="#9eabc0" opacity=".14" />
            <path d={`M${from} 0H${to}`} stroke="#9daede" strokeWidth="3" />
            <circle cx={from} r="5.5" fill={secondaryInk} />
            <circle cx={to} r="5.5" fill={primaryInk} />
            <path
              transform={`translate(${mid} 0)`}
              d="M0-7L7 0 0 7-7 0Z"
              fill="#fff"
              stroke="#202225"
              strokeWidth="1.5"
            />
            <g opacity={part}>
              <text x={from - 10} y="5" fill={secondaryInk} textAnchor="end">
                {resale / 1000}
              </text>
              <text x={to + 10} y="5" fill={primaryInk}>
                {primary / 1000}
              </text>
              <text x="650" y="5" textAnchor="end" fontWeight="600">
                {Math.round(median / 1000)}
              </text>
              <rect
                x="674"
                y="-10"
                width={premium * 6.6 * part}
                height="20"
                fill={winner ? "#ffcd75" : primaryInk}
                opacity=".18"
                rx="2"
              />
              <text
                x="754"
                y="5"
                fill={winner ? "#ffcd75" : "#dbcaff"}
                fontWeight={winner ? 700 : 400}
                textAnchor="end"
              >
                +{premium.toFixed(1).replace(".", ",")}%
              </text>
            </g>
          </g>
        );
      })}
    </svg>
  );
}

const ranking = roomRows
  .map(([name, count, two]) => ({
    name,
    count,
    two,
    share: (two * 100) / count,
  }))
  .sort((a, b) => b.share - a.share);
const city =
  (ranking.reduce((sum, r) => sum + r.two, 0) * 100) /
  ranking.reduce((sum, r) => sum + r.count, 0);
const shareX = (value: number) => 280 + (value - 40) * 60;
const decimal = (n: number) => n.toFixed(1).replace(".", ",");

function Shares({ time }: { time: number }) {
  const leader = ranking[0];
  const reveal = ease(time, 0.49, 0.58);
  const reference = shareX(city);
  return (
    <svg
      viewBox="0 0 760 222"
      role="img"
      aria-label={`Доля двушек выше всего в районе ${leader.name}, ${decimal(leader.share)}% при ${decimal(city)}% по городу`}
    >
      <g transform="translate(0 16)">
        <text x="4" fontSize="16" fontWeight="550">
          Доля двушек
        </text>
        <text x="136" fill="#ffcd75" opacity={reveal} fontWeight="600">
          {leader.name} · {decimal(leader.share)}%
        </text>
        <circle cx="340" cy="-5" r="5" fill={secondaryInk} />
        <text x="352">Ниже</text>
        <circle cx="432" cy="-5" r="5" fill={primaryInk} />
        <text x="444">Выше</text>
        <path d="M564 -5h28" stroke="white" strokeDasharray="4 3" />
        <text x="603">По городу · {decimal(city)}%</text>
      </g>
      <g fill="#aeb6c4" fontSize="13">
        <text x="4" y="43">
          Район
        </text>
        <text x="230" y="43" textAnchor="end">
          Двушки / сделки
        </text>
        {[40, 41, 42, 43, 44, 45].map((tick) => (
          <g key={tick} transform={`translate(${shareX(tick)} 43)`}>
            <text textAnchor="middle">{tick}%</text>
            <path d="M0 7v168" stroke="#484e57" />
          </g>
        ))}
        <text x="676" y="43" textAnchor="end">
          Доля
        </text>
        <text x="754" y="43" textAnchor="end">
          Δ, п. п.
        </text>
      </g>
      <path
        d={`M${reference} 50v168`}
        stroke="white"
        strokeDasharray="4 3"
        opacity=".8"
      />
      {ranking.map(({ name, count, two, share }, i) => {
        const part = ease(time - i * 0.007, 0.41, 0.53);
        const x = reference + (shareX(share) - reference) * part;
        const diff = share - city;
        const color =
          i === 0 ? "#ffcd75" : diff > 0 ? primaryInk : secondaryInk;
        return (
          <g key={name} transform={`translate(0 ${64 + i * 28})`}>
            {i === 0 && (
              <rect
                y="-13"
                width="760"
                height="26"
                fill={color}
                opacity={reveal * 0.09}
              />
            )}
            <text x="4" y="5" fill={i === 0 ? color : "currentColor"}>
              {name}
            </text>
            <text x="230" y="5" textAnchor="end" fill="#c1cbd6">
              {two} / {count}
            </text>
            <path d="M258 0h351" stroke="#9eabc0" opacity=".14" />
            <path d={`M${reference} 0H${x}`} stroke={color} strokeWidth="4" />
            {i === 0 && (
              <circle
                cx={x}
                r={11 * reveal}
                fill="none"
                stroke={color}
                opacity=".7"
              />
            )}
            <circle
              cx={x}
              r="6"
              fill={color}
              stroke="#202225"
              strokeWidth="1.5"
            />
            <g opacity={part}>
              <text
                x="676"
                y="5"
                textAnchor="end"
                fill={color}
                fontWeight="600"
              >
                {decimal(share)}%
              </text>
              <text x="754" y="5" textAnchor="end" fill={color}>
                {diff > 0 ? "+" : "−"}
                {decimal(Math.abs(diff))}
              </text>
            </g>
          </g>
        );
      })}
    </svg>
  );
}

export function Notebook({
  time,
  pipeline = false,
  filename = pipeline ? "Двушки.ipynb" : "Цены.ipynb",
}: {
  time: number;
  pipeline?: boolean;
  filename?: string;
}) {
  const source = pipeline ? shareCode : priceCode;
  const typed = progress(time, 0, 0.3);
  const code = source.slice(0, 36 + Math.floor((source.length - 36) * typed));
  const running = time >= 0.32 && time < 0.41;
  const executed = time >= 0.41;
  const scroll = ease(time, 0.32, 0.42);
  // Only render state is needed. The inert scene cannot call workspace actions.
  const workspace = {
    connection: {
      kernels: [{ name: "python3", displayName: "Python 3 (ipykernel)" }],
      host: "localhost",
    },
    document: {
      path: filename,
      content: {
        cells: [
          { cell_type: "code", source: previewCode(pipeline) },
          { cell_type: "code", source: code },
        ],
      },
    },
    kernelName: "python3",
    hasKernel: true,
    hasCellWork: !executed,
    busy: running ? "execute" : undefined,
    runningCell: running ? 1 : null,
    canSave: true,
    dirty: time < 0.56,
    saveStatus: time < 0.41 ? "pending" : time < 0.56 ? "saving" : "saved",
  } as NotebookWorkspace;
  return (
    <section
      className="demo-notebook jupyter-notebook"
      style={{ "--spin-angle": `${time * 9}turn` } as CSSProperties}
      inert
    >
      <NotebookKernelToolbar
        workspace={workspace}
        onHelp={noop}
        onRename={noop}
      />
      <div className="jupyter-cells">
        <div
          className="demo-notebook-preview"
          style={{ height: 275 - 128 * scroll }}
        >
          <Preview pipeline={pipeline} />
        </div>
        <article
          className={"jupyter-cell" + (executed ? "" : " agent-work-active")}
          data-selected="true"
          data-mode={executed ? "command" : "edit"}
        >
          <div className="jupyter-cell-heading">
            Python
            {!executed && !running && (
              <AgentWorkIndicator
                work={{
                  target: {
                    kind: "notebook-cell",
                    connectionId: "demo",
                    path: filename,
                    id: "2",
                  },
                  turnId: "demo",
                  chatId: "demo",
                  startedAt: "",
                }}
              />
            )}
            <code>[{running ? "*" : executed ? "2" : " "}]</code>
            {running && <span>Выполняет агент</span>}
            <IconButton label="Выполнить ячейку 2">
              {running ? <Spinner /> : <Play size={14} weight="fill" />}
            </IconButton>
          </div>
          <Python code={code} />
          {executed && (
            <Output>
              {pipeline ? <Shares time={time} /> : <Prices time={time} />}
            </Output>
          )}
        </article>
      </div>
      <NotebookSaveStatus workspace={workspace} />
    </section>
  );
}
