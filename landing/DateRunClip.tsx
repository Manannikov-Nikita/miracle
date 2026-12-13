import { CalendarBlank, CaretDown, X } from "@phosphor-icons/react";
import { ConnectionIcon } from "../src/client/components/ConnectionIcon";
import { SqlCode } from "./SqlCode";
import { twoRoomSales } from "./data";
import "./workspace-clips.css";
import "./date-run-clip.css";

// The fixture stores months as YYYY-MM. Each monthly run substitutes its
// first day as a quoted ISO string, so compare only its first seven characters.
const query = `SELECT month AS "Месяц",
       count(*) AS "Двушки"
FROM apartments WHERE rooms = 2
  AND month = left({{date}}, 7)
GROUP BY month;`;

export default function DateRunClip() {
  return (
    <div className="wc-ui wc-dates" inert aria-hidden="true">
      <div className="wc-toolbar">
        <ConnectionIcon engine="duckdb" /> DuckDB <CaretDown />
        <div className="wc-spacer" />
        <span className="wc-run">
          <CalendarBlank /> По датам
        </span>
      </div>
      <div className="wc-code">
        {query.split("\n").map((line, i) => {
          const [before, after] = line.split("{{date}}");
          return (
            <div key={line}>
              <span className="wc-number">{i + 1}</span>
              <SqlCode code={before} />
              {after && (
                <>
                  <mark>{"{{date}}"}</mark>
                  <SqlCode code={after} />
                </>
              )}
            </div>
          );
        })}
      </div>
      <div className="dr-results">
        <div className="dr-status">
          <span>Запуск по датам</span>
          <span>Серия завершена</span>
          <div className="dr-count">
            <div>
              0<br />1<br />2<br />3
            </div>{" "}
            / 3
          </div>
        </div>
        <div className="dr-track">
          <div />
        </div>
        <table>
          <thead>
            <tr>
              <th>Месяц</th>
              <th>Двушки</th>
            </tr>
          </thead>
          <tbody>
            {twoRoomSales.slice(0, 3).map((count, i) => (
              <tr key={i}>
                <td>2025-0{i + 1}</td>
                <td>{count}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="dr-overlay">
        <div className="dr-form">
          <strong>
            Запуск по датам <X />
          </strong>
          <div className="dr-step">
            Шаг <span>Дни</span>
            <span>Недели</span>
            <span>Месяцы</span>
          </div>
          <div className="dr-fields">
            <div>
              Первый месяц<span>2025-01-01</span>
            </div>
            <div>
              Последний месяц<span>2025-03-01</span>
            </div>
          </div>
          <div className="dr-preview">
            <span>3 запроса</span>
            <span className="wc-run">Запустить</span>
          </div>
        </div>
      </div>
      <svg className="wc-cursor" viewBox="0 0 18 24">
        <path d="M1 1L16 11.6l-7 1.1 4.2 7.7-3.4 1.8-4.1-7.9L1 19Z" />
      </svg>
    </div>
  );
}
