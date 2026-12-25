import { lazy, memo, Suspense, type ReactNode } from "react";
import {
  ArrowUp,
  ArrowsOutSimple,
  ArrowSquareOut,
  CaretDown,
  CheckCircle,
  Code,
  Copy,
  Cursor,
  DotsThree,
  FileArrowDown,
  FloppyDisk,
  GitBranch,
  MarkdownLogo,
  Play,
  Plus,
  ShieldCheck,
  Sparkle,
  SpinnerGap,
  Square,
  Stop,
  Table,
  X,
} from "@phosphor-icons/react";
import WorkspaceRail from "../src/client/components/WorkspaceRail";
import WorkspaceColumn from "../src/client/components/WorkspaceColumn";
import { WorkspaceFileTab } from "../src/client/components/WorkspaceFileTab";
import { ConnectionIcon } from "../src/client/components/ConnectionIcon";
import { IconButton } from "../src/client/components/UI";
import AgentContextUsage from "../src/client/agents/AgentContextUsage";
import { AgentWorkIndicator } from "../src/client/agents/AgentWorkIndicator";
import "../src/client/agents/agent-interactions.css";
import { Market } from "./Market";
import { Deck } from "./Deck";
import { SqlCode } from "./SqlCode";
import { RoomsBoard } from "./RoomsBoard";
import { districts, query, roomRows, roomQuery, unit, ease } from "./data";
import "./workspace.css";

export const loadNotebook = () => import("./Notebook");
const Notebook = lazy(() =>
  loadNotebook().then(({ Notebook }) => ({ default: Notebook })),
);
const noop = () => {};
const work = {
  target: { kind: "query" as const, id: "districts" },
  turnId: "prices",
  chatId: "analysis",
  startedAt: "",
  worker: { id: "codex", name: "Codex", color: 7 },
};

const Toolbar = memo(function Toolbar() {
  return (
    <WorkspaceRail
      mode="split"
      explorer={null}
      connectionCount={3}
      gitControl={
        <IconButton label="Git проекта">
          <GitBranch size={21} />
        </IconButton>
      }
      onSelectMode={noop}
      onToggleExplorer={noop}
      onResetLayout={noop}
      onConnections={noop}
      onSettings={noop}
      onHelp={noop}
      onSearch={noop}
    />
  );
});

function Column({
  kind,
  name,
  working,
  children,
  pipeline,
}: {
  pipeline?: boolean;
  kind: number;
  name?: string;
  working?: boolean;
  children: ReactNode;
}) {
  const files = pipeline
    ? [
        "rooms.sql",
        "Двушки.ipynb",
        "Структура продаж",
        "Рынок квартир",
        "Доля двушек",
      ]
    : [
        "02-districts.sql",
        "Цены.ipynb",
        "Цены и география",
        "Рынок квартир",
        "Анализ цен",
      ];
  const file = name ?? files[kind];
  const canvasKind =
    kind === 2 ? "board" : kind === 3 ? "presentation" : undefined;
  const tabs =
    kind === 0 ? (
      <div
        className={"query-tab active" + (working ? " agent-work-active" : "")}
      >
        <button role="tab" aria-selected="true">
          <Code size={13} />
          <span>{file}</span>
          {working && <AgentWorkIndicator work={work} compact />}
        </button>
        <IconButton label="Закрыть">
          <X size={12} />
        </IconButton>
      </div>
    ) : (
      <WorkspaceFileTab
        path={file}
        name={file}
        active
        dirty={false}
        canvasKind={canvasKind}
        notebook={kind === 1}
        chat={kind === 4}
        chatStatus={
          kind === 4 && working
            ? { state: "running", label: "Работает" }
            : undefined
        }
        onSelect={noop}
        onClose={noop}
        onDragStart={noop}
        work={working && kind !== 4 ? work : undefined}
      />
    );
  return (
    <WorkspaceColumn
      pane={canvasKind ?? (kind === 4 ? "chat" : "sql")}
      tabs={tabs}
      visible
      activeColumn={false}
      paired
      onSwap={noop}
      onClose={noop}
      onLauncher={noop}
      onFocus={noop}
      onDrop={noop}
    >
      {children}
    </WorkspaceColumn>
  );
}

function Sql({
  time,
  pipeline,
  working,
}: {
  time: number;
  pipeline: boolean;
  working: boolean;
}) {
  const example = pipeline ? roomQuery : query;
  const text = example.slice(
    0,
    51 + Math.round((example.length - 51) * unit(time / 0.29)),
  );
  const rows = pipeline ? roomRows : districts;
  const running = time > 0.38 && time < 0.46,
    complete = time >= 0.46;
  const progress = ease(time, 0.28, 0.37),
    toBoard = ease(time, 0.52, 0.71);
  return (
    <div className="sql-workspace">
      <div className="sql-toolbar">
        <div className="sql-toolbar-context">
          <div className="sql-connection">
            <button className="select-trigger">
              <ConnectionIcon engine="duckdb" />
              DuckDB
              <CaretDown size={12} />
            </button>
          </div>
        </div>
        <div className="sql-toolbar-actions">
          {working && <AgentWorkIndicator work={work} />}
          <IconButton label="Сохранить">
            <FloppyDisk size={17} />
          </IconButton>
          <IconButton label="Сохранить в Parquet">
            <FileArrowDown size={17} />
          </IconButton>
          <IconButton label="Действия SQL">
            <DotsThree size={18} />
          </IconButton>
          <button
            className={"button run-button" + (running ? " stopping" : "")}
          >
            {running ? (
              <>
                <Square size={11} weight="fill" />
                Остановить
              </>
            ) : (
              <>
                <Play size={12} weight="fill" />
                Выполнить
                <span className="shortcut">⌘ ↵</span>
              </>
            )}
          </button>
        </div>
      </div>
      <div className="demo-code">
        {text.split("\n").map((line, i) => (
          <div key={i}>
            <span>{i + 1}</span>
            <code>
              <SqlCode code={line} />
            </code>
          </div>
        ))}
      </div>
      <div className="editor-status">
        <span>DuckDB SQL</span>
        <span>
          Стр {text.split("\n").length}, стлб{" "}
          {text.split("\n").at(-1)!.length + 1}　 UTF-8
        </span>
      </div>
      <section className="query-results">
        <div className="results-heading">
          <span>
            <Table size={16} />
            Результат{" "}
            {complete && <small className="result-dimensions">6 × 3</small>}
          </span>
          {complete && (
            <span className="demo-results">
              <CheckCircle size={14} />
              Выполнен 0,1 с <Copy />
              <MarkdownLogo />
              <FileArrowDown />
              <ArrowSquareOut />
              <ArrowsOutSimple />
            </span>
          )}
        </div>
        {complete ? (
          <table className="result-table">
            <thead>
              <tr>
                <th className="row-number">#</th>
                {[
                  ["Район", "VARCHAR"],
                  ["Сделок", "BIGINT"],
                  pipeline ? ["Двушки", "BIGINT"] : ["₽/м²", "DOUBLE"],
                ].map(([name, type]) => (
                  <th key={name}>
                    <span>{name}</span>
                    <small>{type}</small>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(([district, count, value], i) => (
                <tr
                  key={district}
                  className={
                    "result-data-row " + (i % 2 === 0 ? "is-striped" : "")
                  }
                  style={{
                    opacity: ease(time, 0.46 + 0.014 * i, 0.51 + 0.014 * i),
                  }}
                >
                  <td className="row-number">{i + 1}</td>
                  <td>{district}</td>
                  <td>{count}</td>
                  <td>{value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className="demo-empty">
            {running ? <SpinnerGap size={23} /> : <Table size={23} />}
            <strong>
              {running ? "Запрос выполняется" : "Здесь появятся ваши данные"}
            </strong>
            {running
              ? "Результат сохранится после завершения"
              : "Выберите источник, напишите SQL и нажмите «Выполнить»."}
          </div>
        )}
      </section>
      <div
        className="agent-hand"
        style={{
          left: 32 + (pipeline ? 58 : 54) * progress + 8 * toBoard + "%",
          top: 214 - 190 * progress + 356 * toBoard,
          opacity: ease(time, 0.05, 0.1) - ease(time, 0.75, 0.81),
        }}
      >
        <Cursor weight="fill" size={23} />
        <b>Codex</b>
      </div>
    </div>
  );
}

const tasks = [
  [
    "Посчитай медианную цену метра по районам.",
    "Группирую сделки в DuckDB",
    "4 800 сделок · 6 районов",
    "Самый дорогой метр в Центре — 324 186 ₽. На Востоке он стоит 186 494 ₽.",
  ],
  [
    "Сравни цены на вторичку и новостройки. Где разница больше всего?",
    "Сравниваю сегменты в Python",
    "Выполнены 2 ячейки",
    "На Набережной новостройки дороже вторички на 12,7%. Это самая большая надбавка среди шести районов.",
  ],
  [
    "Собери сравнение районов на доске. Отметь пик и разрыв цен.",
    "Расставляю графики и акценты",
    "На доске 3 графика и 2 заметки",
    "Пик в Центре пришёлся на октябрь. Отметил его стрелкой. Ниже — разница между Центром и Востоком.",
  ],
  [
    "Перенеси сравнение на слайд и покажи результат.",
    "Собираю слайд с выводом",
    "Слайд готов к показу",
    "Вынес на слайд главное. В Центре квадратный метр в 1,74 раза дороже, чем на Востоке.",
  ],
];
const steps = [
  ["Считаю сделки в DuckDB", "4 800 сделок · 2 053 двушки"],
  ["Сравниваю доли по районам", "Лидер — Север · 45,2%"],
  ["Строю график на доске", "На доске все шесть районов"],
  ["Оформляю вывод на слайде", "Презентация готова"],
];
const replyStart = 0.62;
const replyEnd = 0.86;
export interface BoardScene {
  name: string;
  chat: string;
  prompt: string;
  actions: { start: number; action: string; result: string }[];
  reply: string;
  content: ReactNode;
}
const meta = {
  provider: "codex" as const,
  usedTokens: 28310,
  contextWindow: 128000,
  measuredAt: "2026-03-15T12:53:00Z",
  estimates: {
    conversation: 9800,
    project: 5130,
    tools: 4670,
    instructions: 6280,
  },
};
function Agent({
  step,
  time,
  pipeline,
  running,
  scene,
}: {
  step: number;
  time: number;
  pipeline: boolean;
  running: boolean;
  scene?: BoardScene;
}) {
  const done = time >= replyStart;
  const reply =
    scene?.reply ??
    (pipeline
      ? "На Севере доля двушек на 2,4 п. п. выше, чем по городу."
      : tasks[step][3]);
  const answer = reply.slice(
    0,
    Math.floor(
      unit((time - replyStart) / (replyEnd - replyStart)) * reply.length,
    ),
  );
  const prompt =
    scene?.prompt ??
    (pipeline
      ? "Где самая высокая доля двушек? Сравни районы на доске и подготовь слайд для встречи."
      : tasks[step][0]);
  const actions = scene
    ? scene.actions
        .filter(({ start }) => time >= start)
        .map(({ action, result }) => [action, result])
    : pipeline
      ? steps.slice(0, step + 1)
      : [tasks[step].slice(1, 3)];
  return (
    <div className="agent-panel-mount">
      <aside className="agent-panel agent-panel-docked">
        <div className="agent-main-pane">
          <div className="agent-log">
            <div className="agent-message user">
              <div className="agent-markdown">{prompt}</div>
            </div>
            {actions.map(([action, result], i) => {
              const complete = i < actions.length - 1 || done;
              return (
                <div key={action} className="demo-activity">
                  {complete ? (
                    <CheckCircle size={16} color="#7dddc5" />
                  ) : (
                    <SpinnerGap
                      size={16}
                      style={{ transform: "rotate(" + time * 1480 + "deg)" }}
                    />
                  )}
                  {complete ? result : action}
                </div>
              );
            })}
            {(!pipeline || step === 3) && answer && (
              <div className="agent-message assistant">
                <div className="agent-markdown">{answer}</div>
              </div>
            )}
          </div>
          <div className="agent-composer-zone">
            <AgentContextUsage
              chatKey="prices"
              usage={meta}
              updating={running}
            />
            <div className="agent-composer">
              <textarea
                readOnly
                placeholder="Что нужно сделать? Введите / для команд"
              />
              <div className="agent-composer-toolbar">
                <div className="agent-composer-tools">
                  <button className="agent-composer-control">
                    <Plus size={18} />
                  </button>
                  <button className="agent-composer-control">
                    <DotsThree size={18} />
                  </button>
                  <button className="agent-composer-control">
                    <ShieldCheck size={18} />
                  </button>
                </div>
                <div className="agent-composer-model">
                  <button
                    className="agent-profile-button agent-composer-control agent-model-button"
                    disabled={running}
                  >
                    <span>Модель</span>
                    <CaretDown size={12} />
                  </button>
                  <button className="agent-profile-button agent-composer-control">
                    <span>Codex</span>
                    <CaretDown size={12} />
                  </button>
                  <div className="agent-composer-submit">
                    {running && (
                      <button className="agent-stop agent-composer-control">
                        <Stop size={16} weight="fill" />
                      </button>
                    )}
                    <button
                      className="agent-send agent-composer-control"
                      disabled
                    >
                      <ArrowUp size={18} />
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </aside>
    </div>
  );
}

export function Workspace({
  step,
  time,
  pipeline = false,
  scene,
}: {
  step: number;
  time: number;
  pipeline?: boolean;
  scene?: BoardScene;
}) {
  const split = step === 0 && !pipeline;
  const working = time < replyStart;
  const chatRunning = (pipeline && step < 3) || time < replyEnd;
  return (
    <div
      className={"demo-app" + (split ? " demo-split" : "")}
      inert
      aria-hidden="true"
    >
      <Toolbar />
      <Column
        kind={step}
        name={scene?.name}
        pipeline={pipeline}
        working={working}
      >
        {step === 0 ? (
          <Sql time={time} pipeline={pipeline} working={working} />
        ) : step === 1 ? (
          <Suspense
            fallback={
              <div className="demo-empty">
                <Sparkle />
                Открываю ноутбук…
              </div>
            }
          >
            <Notebook
              time={time}
              filename={pipeline ? "Двушки.ipynb" : undefined}
              pipeline={pipeline}
            />
          </Suspense>
        ) : step === 2 ? (
          pipeline ? (
            <RoomsBoard time={time} />
          ) : (
            (scene?.content ?? <Market time={time} />)
          )
        ) : (
          <Deck
            time={time}
            pipeline={pipeline}
            work={working ? work : undefined}
          />
        )}
      </Column>
      <div className="demo-divider" />
      {split ? (
        <Column kind={2} working={time > 0.46 && time < 0.75}>
          <Market time={time} compact />
        </Column>
      ) : (
        <Column
          kind={4}
          name={scene?.chat}
          pipeline={pipeline}
          working={chatRunning}
        >
          <Agent
            step={step}
            time={time}
            pipeline={pipeline}
            running={chatRunning}
            scene={scene}
          />
        </Column>
      )}
    </div>
  );
}
