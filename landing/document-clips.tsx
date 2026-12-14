import {
  ChartBar,
  Code,
  DotsThree,
  FileMd,
  Notebook,
  Play,
  SlidersHorizontal,
  Table,
} from "@phosphor-icons/react";
import { ConnectionIcon } from "../src/client/components/ConnectionIcon";
import { SqlCode } from "./SqlCode";
import { months, twoRoomSales } from "./data";
import { clipTimeline } from "./clip-timeline";
import "./document-clips.css";

const districtQuery = `SELECT district,
       COUNT(*) AS deals
FROM apartments
GROUP BY district`;

function NotebookSql() {
  return (
    <>
      <div className="wc-toolbar dc-toolbar">
        <ConnectionIcon engine="jupyter" /> Анализ.ipynb
        <span className="wc-spacer" />
        <span className="dc-kernel" /> Python 3
      </div>
      <div className="dc-cell">
        <Play weight="fill" />
        <div className="wc-code">
          query = <span className="dc-quotes">"""</span>
          <div className="dc-raw">
            <SqlCode
              code={
                "select district,count(*) as deals\nfrom apartments group by district"
              }
            />
            <i className="dc-caret" />
            <div className="dc-quotes">"""</div>
          </div>
          <div className="dc-formatted">
            <SqlCode code={districtQuery} />
            <div className="dc-quotes">"""</div>
          </div>
        </div>
        <div className="dc-shortcut">
          <kbd>⌥</kbd>
          <kbd>⌘</kbd>
          <kbd>L</kbd>
        </div>
      </div>
    </>
  );
}

function WikiLinks() {
  return (
    <>
      <div className="wc-toolbar dc-toolbar">
        <FileMd /> Отчёт.md
        <span className="wc-spacer" />
        <DotsThree weight="bold" />
      </div>
      <div className="dc-note">
        <strong>Продажи по районам</strong>
        <div className="dc-reference">
          См. расчёт в&nbsp;
          <span className="dc-input">
            <span className="dc-typed">[[сдел</span>
            <span className="dc-path">[[queries/Сделки.sql]]</span>
          </span>
          <span className="dc-link">Сделки.sql</span>
        </div>
        <div className="dc-suggestions">
          <div>
            <Code />
            Сделки.sql<small>queries · Проект</small>
          </div>
          <div>
            <Notebook />
            Сделки.ipynb<small>notebooks · Jupyter</small>
          </div>
          <div>
            <FileMd />
            Сделки.md<small>reports · Проект</small>
          </div>
        </div>
        <div className="dc-description">
          Больше всего квартир продали на востоке города — 849.
        </div>
      </div>
      <div className="dc-opened">
        <div className="wc-toolbar dc-toolbar">
          <FileMd /> Отчёт.md
          <span>
            <Code /> Сделки.sql
          </span>
        </div>
        <div className="wc-code">
          {districtQuery.split("\n").map((line, i) => (
            <div key={line}>
              <span className="wc-number">{i + 1}</span>
              <SqlCode code={line} />
            </div>
          ))}
        </div>
      </div>
    </>
  );
}

function MarkdownResults() {
  return (
    <>
      <div className="wc-toolbar dc-toolbar">
        <FileMd /> Итоги.md
        <span className="wc-spacer" />
        <DotsThree weight="bold" />
      </div>
      <div className="dc-note">
        <strong>Продажи двухкомнатных квартир</strong>
        <div className="dc-block">
          <div className="dc-tools">
            Результат SQL <small>6 × 2</small>
            <span className="wc-spacer" />
            <span className="dc-toggle" />
            <Table />
            <ChartBar />
            <SlidersHorizontal />
            <Code />
          </div>
          <div className="dc-data">
            <table>
              <thead>
                <tr>
                  <th>Месяц</th>
                  <th>Сделок</th>
                </tr>
              </thead>
              <tbody>
                {twoRoomSales.map((sales, i) => (
                  <tr key={months[i]}>
                    <td>{months[i]} 2025</td>
                    <td>{sales}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="dc-plot">
              {twoRoomSales.map((sales, i) => (
                <div key={months[i]}>
                  {sales}
                  <span style={{ height: sales / 7 + "cqw" }} />
                  <small>{months[i]}</small>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}

export const documentScenes = {
  "notebook-sql": NotebookSql,
  wiki: WikiLinks,
  "md-results": MarkdownResults,
};

export function animateDocument(
  host: HTMLElement,
  name: keyof typeof documentScenes,
) {
  const { track, show, type, pointer } = clipTimeline(host, 6.8);
  if (name === "notebook-sql") {
    track(".dc-raw", [
      [2.45, { opacity: 1 }],
      [2.57, { opacity: 0 }],
      [6.64, { opacity: 0 }],
      [6.76, { opacity: 1 }],
    ]);
    show(".dc-formatted", 2.57, 6.64);
    track(".dc-shortcut", [
      [1.84, { opacity: 0, transform: "translateY(1cqw)" }],
      [2.05, { opacity: 1, transform: "none" }],
      [2.35, { transform: "scale(0.92)" }],
      [2.53, { transform: "none" }],
      [4.6, { opacity: 1 }],
      [4.84, { opacity: 0 }],
    ]);
  } else if (name === "wiki") {
    type(".dc-typed", 0.24, 1.48);
    show(".dc-typed", 0, 3.27);
    show(".dc-suggestions", 0.77, 3.24);
    show(".dc-path", 3.41, 4.12);
    show(".dc-link", 4.28);
    show(".dc-opened", 5.2, 6.63);
    pointer([
      [1.6, 70, 90, 0],
      [2.1, 62, 74],
      [2.9, 48, 54],
      [3.26, 48, 54],
      [3.7, 45, 70, 0],
      [4.12, 48, 65, 0],
      [4.82, 38, 40],
      [5.06, 38, 40],
      [5.3, 41, 46, 0],
    ]);
  } else {
    track(".dc-toggle", [
      [2.42, { transform: "none" }],
      [2.6, { transform: "translateX(7cqw)" }],
      [5.83, { transform: "translateX(7cqw)" }],
      [6.01, { transform: "none" }],
    ]);
    track("table", [
      [2.42, { opacity: 1 }],
      [2.56, { opacity: 0 }],
      [5.91, { opacity: 0 }],
      [6.07, { opacity: 1 }],
    ]);
    show(".dc-plot", 2.68, 5.83);
    track(".dc-plot", [
      [2.55, { transform: "translateY(2cqw)", easing: "ease-out" }],
      [2.94, { transform: "none" }],
    ]);
    pointer([
      [1.12, 59, 86, 0],
      [1.45, 65, 72],
      [2.16, 78, 42],
      [2.42, 78, 42],
      [2.95, 85, 52, 0],
      [4.87, 67, 60, 0],
      [5.53, 71, 42],
      [5.83, 71, 42],
      [6.28, 64, 59, 0],
    ]);
  }
}
