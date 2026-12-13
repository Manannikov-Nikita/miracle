import { useId, type CSSProperties } from "react";
import {
  DownloadSimple,
  PresentationChart,
  ProjectorScreen,
  Plus,
  GridFour,
  Cursor,
  X,
} from "@phosphor-icons/react";
import { AgentWorkIndicator } from "../src/client/agents/AgentWorkIndicator";
import type { AgentEntityWork } from "../src/shared/agent-work";
import TextBlockContent from "../src/client/board/TextBlockContent";
import "../src/client/board/presentation-slides.css";
import { Trends, Rank, Tools } from "./Market";
import { ease } from "./data";
import "./deck.css";

function Slide({ time }: { time: number }) {
  const title = "В Центре метр в 1,74 раза дороже";
  return (
    <div className="demo-slide">
      <div className="slide-overline">
        Рынок квартир　/　Цены по районам <span>02</span>
      </div>
      <div className="slide-title">
        <TextBlockContent
          text={title.slice(
            0,
            Math.ceil(title.length * ease(time, 0.03, 0.29)),
          )}
          editable={false}
          onChange={() => {}}
          textStyle={{ fontSize: 29, bold: true, textColor: "#121b2b" }}
        />
      </div>
      <div className="slide-content">
        <div style={{ opacity: ease(time, 0.23, 0.41) }}>
          <b>137 692 ₽</b>
          <p>
            Разница в цене одного квадратного метра между Центром и Востоком.
          </p>
          <hr />
          <strong>6,88 млн ₽</strong>
          <p>Разница для квартиры площадью 50 м²</p>
        </div>
        <Rank time={time + 0.155} />
      </div>
      <div className="slide-source">Медианы по районам · 4 800 сделок</div>
    </div>
  );
}

// One dot per transaction. Nine rows of 36 and 34 more make 358.
function RoomsSlide({ time }: { time: number }) {
  const pattern = useId();
  const mask = useId();
  const sales = Math.round(358 * ease(time, 0.12, 0.55));
  const filledHeight = 10 * Math.floor(sales / 36);
  const title = "Доля двушек выше всего на Севере";
  return (
    <div className="demo-slide room-slide">
      <div className="slide-overline">
        Рынок квартир　/　Структура продаж<span>02</span>
      </div>
      <div className="slide-title">
        <TextBlockContent
          text={title.slice(
            0,
            Math.ceil(title.length * ease(time, 0.02, 0.29)),
          )}
          editable={false}
          onChange={() => {}}
          textStyle={{ fontSize: 29, bold: true, textColor: "#f8fafc" }}
        />
      </div>
      <div className="room-key">
        <b>{((sales / 792) * 100).toFixed(1).replace(".", ",")}%</b>
        <p>
          {sales} из 792 квартир
          <br />с двумя комнатами
        </p>
        <span style={{ opacity: ease(time, 0.45, 0.6) }}>
          +2,4 п. п. к доле по городу
        </span>
      </div>
      <svg viewBox="0 0 360 220" width={336}>
        <defs>
          <pattern
            id={pattern}
            width="10"
            height="10"
            patternUnits="userSpaceOnUse"
          >
            <circle cx="5" cy="5" r="3.5" fill="#fff" />
          </pattern>
          <mask id={mask}>
            <rect width="360" height="220" fill={"url(#" + pattern + ")"} />
          </mask>
        </defs>
        <g mask={"url(#" + mask + ")"}>
          <rect width="360" height="220" fill="#445470" />
          <rect width="360" height={filledHeight} fill="#68e5c4" />
          <rect
            y={filledHeight}
            width={10 * (sales % 36)}
            height="10"
            fill="#68e5c4"
          />
        </g>
      </svg>
      <div className="slide-source">
        По городу — 42,8% · 2 053 из 4 800 квартир
        <span>1 точка — 1 сделка</span>
      </div>
    </div>
  );
}

export function Deck({
  time,
  pipeline,
  work,
}: {
  time: number;
  pipeline: boolean;
  work?: AgentEntityWork;
}) {
  const Report = pipeline ? RoomsSlide : Slide;
  const notes = pipeline
    ? "На Севере продали 358 двушек из 792 квартир. Доля двухкомнатных квартир выше средней по городу на 2,4 п. п."
    : "В Центре медианная цена метра — 324 186 ₽, на Востоке — 186 494 ₽. Для квартиры площадью 50 м² разница составит 6,88 млн ₽.";
  const move = ease(time, 0.43, 0.6);
  const show = ease(time, 0.64, 0.78);
  return (
    <div
      className={`board-workspace presentation-workspace deck${pipeline ? " room-deck" : ""}`}
    >
      <div className="presentation-slides">
        <div className="presentation-slide-tools">
          <button
            className="board-header-icon presentation-show-button"
            style={{
              background: move === 1 ? "var(--board-hover)" : undefined,
            }}
          >
            <ProjectorScreen size={18} />
          </button>
          <button className="board-header-icon">
            <PresentationChart size={18} />
          </button>
          <button className="board-header-icon">
            <DownloadSimple size={18} />
          </button>
          <AgentWorkIndicator work={work} compact />
          <button className="board-header-icon">
            <GridFour size={17} />
          </button>
          <button className="board-header-icon">
            <Plus size={16} />
          </button>
        </div>
        <div className="presentation-slide-list">
          {[
            "Рынок квартир",
            pipeline ? "Доля двушек" : "Цены по районам",
            "Динамика цен",
          ].map((title, i) => (
            <button
              key={title}
              className={
                "presentation-slide-thumbnail" +
                (i === 1 && work ? " agent-work-active" : "")
              }
              aria-current={i === 1}
            >
              <div className="slide-miniature">
                {i === 0 ? (
                  <div className="slide-cover">
                    Рынок
                    <br />
                    квартир
                  </div>
                ) : i === 1 ? (
                  <Report time={time} />
                ) : (
                  <Trends />
                )}
              </div>
              <span>
                <small>{i + 1}　</small>
                {title}
              </span>
            </button>
          ))}
        </div>
      </div>
      <div className="demo-deck market">
        <Tools />
        <div
          className="slide-frame"
          style={{ "--show": show } as CSSProperties}
        >
          <Report time={time} />
        </div>
      </div>
      <div
        className="agent-hand"
        style={{
          left: 594 - 580 * move,
          top: 311 - 297 * move,
          opacity: ease(time, 0.12, 0.2) - ease(time, 0.62, 0.66),
        }}
      >
        <Cursor size={23} weight="fill" />
        <b>Codex</b>
      </div>
      <section className="presentation-notes-dock">
        <label>
          Заметки докладчика
          <textarea
            readOnly
            rows={3}
            value={notes.slice(
              0,
              Math.ceil(notes.length * ease(time, 0.25, 0.56)),
            )}
          />
        </label>
        <X size={16} />
      </section>
    </div>
  );
}
