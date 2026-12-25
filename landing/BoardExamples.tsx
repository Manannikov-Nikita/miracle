import { useRef, useState } from "react";
import {
  Bicycle,
  CaretLeft,
  CaretRight,
  ChartLine,
  Coffee,
  DownloadSimple,
} from "@phosphor-icons/react";
import { BoardBuild, boardCue, ExamplePlot } from "./BoardBuild";
import { Workspace } from "./Workspace";
import type { BoardDocument } from "../src/shared/types";
import bikeBoard from "../examples/boards/Велопрокат.board.json";
import bikeFile from "../examples/boards/Велопрокат.board.json?url";
import cafeBoard from "../examples/boards/Кофейня.board.json";
import cafeFile from "../examples/boards/Кофейня.board.json?url";
import {
  DemoControls,
  DemoScreen,
  useDemoPlayback,
  useInView,
  Viewer,
} from "./Showcase";
import "./board-examples.css";

const examples = [
  {
    name: "Велопрокат",
    duration: 19,
    icon: Bicycle,
    chat: "Рост поездок",
    prompt:
      "За неделю поездок стало на 20% больше. Какие станции дали прирост? Покажи на календаре, когда был пик за год.",
    actions: [
      {
        start: 0,
        action: "Сравниваю 12 недель",
        result: "Из парка стартовали 880 раз вместо 530",
      },
      {
        start: boardCue.comparison,
        action: "Сверяю станции и тарифы",
        result: "За неделю добавилось 520 поездок",
      },
      {
        start: boardCue.takeaway,
        action: "Отмечаю вклад парка на доске",
        result: "Парк дал 67% прироста",
      },
      {
        start: boardCue.year,
        action: "Собираю тепловую карту за 2026 год",
        result: "Пик года — 749 поездок 22 августа",
      },
    ],
    reply:
      "Парк и Набережная дали 490 из 520 дополнительных поездок. На выходные 22–23 августа пришлось 45% всех поездок недели. Стоит сверить даты с афишей парка.",
    file: bikeFile,
    board: bikeBoard as BoardDocument,
    alt: "Велопрокат. Агент сравнивает станции, собирает календарь за 2026 год и отмечает пик 22 августа.",
  },
  {
    name: "Кофейня",
    duration: 13,
    icon: Coffee,
    chat: "Смены в кофейне",
    prompt:
      "Когда в выходные нужен второй бариста? Сравни с буднями и проверь оба дня по отдельности.",
    actions: [
      {
        start: 0,
        action: "Сравниваю нагрузку по часам",
        result: "В будни пик в 09:00, в выходные в 13:00",
      },
      {
        start: boardCue.comparison,
        action: "Проверяю субботу и воскресенье",
        result: "Суббота — 12:00, воскресенье — 13:00",
      },
      {
        start: boardCue.takeaway,
        action: "Отмечаю смену на доске",
        result: "Выделил часы с 12 до 14",
      },
    ],
    reply:
      "За эти два часа в субботу продали 68 напитков, в воскресенье — 64. Я бы поставил второго бариста на оба дня и замерил время в очереди.",
    file: cafeFile,
    board: cafeBoard as BoardDocument,
    alt: "Кофейня. На карте выделены часы пик в выходные, в чате обсуждают смену второго бариста",
  },
].map((example) => ({
  ...example,
  actions: example.actions.map((step) => ({
    ...step,
    start: step.start / example.duration,
  })),
}));

function Charts({ board }: { board: BoardDocument }) {
  const charts = board.nodes.filter((node) => node.data.view === "chart");
  const [index, setIndex] = useState(0);
  const { id, data } = charts[index];
  const move = (delta: number) =>
    setIndex((i) => (i + delta + charts.length) % charts.length);
  return (
    <section
      className="example-plot"
      data-year={data.chart?.heatmapLayout === "year" || undefined}
      aria-label="Интерактивные графики доски"
    >
      <header>
        <span>
          График {index + 1} из {charts.length}
        </span>
        <button
          type="button"
          className="control"
          aria-label="Предыдущий график"
          onClick={() => move(-1)}
        >
          <CaretLeft />
        </button>
        <button
          type="button"
          className="control"
          aria-label="Следующий график"
          onClick={() => move(1)}
        >
          <CaretRight />
        </button>
      </header>
      <h3 aria-live="polite">{data.title}</h3>
      {data.subtitle && <p>{data.subtitle}</p>}
      <ExamplePlot key={id} data={data} />
    </section>
  );
}

export default function BoardExamples() {
  const [selected, setSelected] = useState(examples[0]);
  const [viewer, setViewer] = useState<"board" | "charts" | null>(null);
  const stage = useRef<HTMLDivElement>(null);
  const visible = useInView(stage, 0.3);
  const duration = selected.duration + 3;
  const { position, setPosition, paused, pause } = useDemoPlayback(
    viewer === "board" || (viewer === null && visible),
    duration,
  );
  // Keep the finished board and reply on screen for a few seconds.
  const time = Math.min(selected.duration, position * duration);
  function showStage() {
    const el = stage.current;
    if (
      !viewer &&
      el &&
      el.getBoundingClientRect().bottom > window.innerHeight
    ) {
      el.scrollIntoView({ block: "start" });
    }
  }
  const screen = (
    <DemoScreen label={selected.alt}>
      <Workspace
        step={2}
        time={time / selected.duration}
        scene={{
          ...selected,
          content: (
            <BoardBuild
              key={selected.name}
              board={selected.board}
              time={time}
            />
          ),
        }}
      />
    </DemoScreen>
  );
  const controls = (
    <DemoControls
      paused={paused}
      toggle={() => pause(!paused)}
      replay={() => {
        showStage();
        setPosition(0);
        pause(false);
      }}
      expand={viewer === "board" ? undefined : () => setViewer("board")}
    />
  );
  return (
    <section
      className="wrap board-examples"
      id="examples"
      aria-labelledby="examples-title"
      data-paused={paused || undefined}
    >
      <div className="features-heading">
        <h2 id="examples-title">Примеры досок</h2>
      </div>
      <p>
        Посмотрите, как агент собирает доску. Чтобы продолжить разбор в Miracle,
        сохраните файл в папку <code>boards</code> проекта.
      </p>
      <div className="example-actions" role="group" aria-label="Выбор доски">
        {examples.map((example) => (
          <button
            key={example.name}
            type="button"
            aria-pressed={example === selected}
            onClick={() => {
              showStage();
              setSelected(example);
              setPosition(paused ? 0.94 : 0);
            }}
          >
            <example.icon size={19} /> {example.name}
            {selected === example && (
              <i style={{ transform: `scaleX(${position})` }} />
            )}
          </button>
        ))}
        {viewer !== "board" && controls}
        <button
          type="button"
          className="example-charts"
          aria-haspopup="dialog"
          onClick={() => setViewer("charts")}
        >
          <ChartLine size={19} /> Смотреть графики
        </button>
        <a href={selected.file} download={selected.name + ".board.json"}>
          <DownloadSimple size={19} /> Скачать доску
        </a>
      </div>
      <div className="demo-window" ref={stage}>
        {viewer === "board" ? <div className="demo-screen" /> : screen}
        <button
          type="button"
          className="demo-inspect"
          aria-haspopup="dialog"
          aria-label={`Увеличить доску «${selected.name}»`}
          onClick={() => setViewer("board")}
        />
      </div>
      {viewer && (
        <Viewer title={selected.name} close={() => setViewer(null)}>
          {viewer === "charts" ? (
            <Charts board={selected.board} />
          ) : (
            <>
              {screen}
              {controls}
            </>
          )}
        </Viewer>
      )}
    </section>
  );
}
