import { type ReactNode } from "react";
import { useLayoutEffect, useRef } from "react";

import {
  ArrowElbowDownLeft,
  ArrowUp,
  CaretDown,
  Code,
  DotsThree,
  FileArrowDown,
  FileText,
  FloppyDisk,
  MagnifyingGlass,
  Notebook,
  Play,
  Plus,
  ShieldCheck,
  X,
} from "@phosphor-icons/react";
import { AgentContextChips } from "../src/client/agents/AgentFileMentions";
import ChartThumbnail from "../src/client/board/chart-kit/ChartThumbnail";
import { ConnectionIcon } from "../src/client/components/ConnectionIcon";
import SearchHighlight from "../src/client/components/SearchHighlight";
import { IconButton } from "../src/client/components/UI";
import WorkspaceColumn, {
  documentChoices,
} from "../src/client/components/WorkspaceColumn";
import { WorkspaceFileTab } from "../src/client/components/WorkspaceFileTab";
import { SqlCode } from "./SqlCode";
import "../src/client/components/workspace-search.css";
import "./workspace-clips.css";

// The clips use inert Miracle controls, with local examples in place of server
// requests and portals. Playback is owned by the gallery, including when enlarged.
const noop = () => {};
const roomQuery =
  "SELECT rooms,\n  count(*) AS deals\nFROM apartments\nGROUP BY rooms\nORDER BY rooms;";

function BoardTab({ active = false }) {
  return (
    <WorkspaceFileTab
      canvasKind="board"
      name="Сделки"
      path="boards/Сделки.board.json"
      active={active}
      busy={false}
      dirty={false}
      onClose={noop}
      onSelect={noop}
      onDragStart={noop}
    />
  );
}

function SqlTab({ name }: { name: string }) {
  return (
    <div className="query-tab active">
      <button role="tab" aria-selected="true">
        <Code />
        <span>{name}</span>
      </button>
      <IconButton label={`Закрыть вкладку ${name}`}>
        <X />
      </IconButton>
    </div>
  );
}

function Column({
  tabs,
  children,
  board = false,
  paired = false,
}: {
  tabs: ReactNode;
  children: ReactNode;
  board?: boolean;
  paired?: boolean;
}) {
  return (
    <WorkspaceColumn
      pane={board ? "board" : "sql"}
      tabs={tabs}
      visible
      activeColumn={false}
      paired={paired}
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

function SqlEditor({ code }: { code: string }) {
  return (
    <>
      <div className="wc-toolbar">
        <ConnectionIcon engine="duckdb" /> DuckDB <CaretDown />
        <div className="wc-spacer" />
        <FloppyDisk />
        <FileArrowDown />
        <DotsThree />
        <span className="wc-run">
          <Play weight="fill" /> Выполнить
        </span>
      </div>
      <div className="wc-code">
        {code.split("\n").map((line, i) => (
          <div key={i}>
            <span className="wc-number">{i + 1}</span>
            <span className="wc-line">
              <SqlCode code={line} />
            </span>
          </div>
        ))}
      </div>
    </>
  );
}

function RoomsBoard() {
  return (
    <div className="wc-canvas">
      <div className="wc-chart">
        <span>Сделки по числу комнат</span>
        <ChartThumbnail
          label="Сделки по числу комнат"
          colors={["#82aaff"]}
          columns={[]}
          spec={{ kind: "bar", x: "rooms", y: ["deals"], legend: false }}
          series={[
            {
              name: "deals",
              data: [
                ["1", 1448],
                ["2", 2053],
                ["3", 1075],
                ["4", 224],
              ],
            },
          ]}
        />
        <div className="wc-axis">
          {[1, 2, 3, 4].map((n) => (
            <span key={n}>{n}</span>
          ))}
        </div>
      </div>
    </div>
  );
}

function Search() {
  return (
    <>
      <Column tabs={<SqlTab name="02-districts.sql" />}>
        <SqlEditor
          code={
            "SELECT district, count(*) AS deals,\n  round(median(sale_rub / area_m2))\n    AS rub_per_m2\nFROM apartments\nGROUP BY district\nORDER BY rub_per_m2 DESC;"
          }
        />
      </Column>
      <div className="wc-overlay">
        <div className="workspace-search-dialog">
          <div className="workspace-search-input-row">
            <MagnifyingGlass />
            <span className="wc-typing">district</span>
            <div className="wc-spacer" />
            <X />
          </div>
          <div className="wc-search-empty">
            Найдите нужный документ
            <span>Введите название, путь или фрагмент текста.</span>
          </div>
          <div className="wc-results">
            <div className="workspace-search-tabs">
              {[
                ["Все", 5],
                ["SQL", 2],
                ["Ноутбуки", 3],
              ].map(([label, count], i) => (
                <span role="tab" aria-selected={!i} key={label}>
                  {label}
                  <span className="workspace-search-tab-count">{count}</span>
                </span>
              ))}
            </div>
            <div className="workspace-search-results">
              <div className="workspace-search-result is-active">
                <Code />
                <div className="workspace-search-result-copy">
                  <strong>02-districts.sql</strong>
                  <span className="workspace-search-result-path">
                    Сохранённый запрос
                  </span>
                  <p>
                    SELECT <SearchHighlight text="district" query="district" />,
                    count(*) AS deals, …
                  </p>
                </div>
                <ArrowElbowDownLeft className="workspace-search-enter" />
              </div>
              <div className="workspace-search-result">
                <Notebook />
                apartments.ipynb
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}

function Windows() {
  return (
    <>
      <div className="wc-left">
        <Column
          tabs={
            <>
              <SqlTab name="rooms.sql" />
              <BoardTab />
            </>
          }
        >
          <SqlEditor code={roomQuery} />
        </Column>
      </div>
      <div className="wc-drop" />
      <div className="wc-right">
        <Column tabs={<BoardTab active />} board paired>
          <RoomsBoard />
        </Column>
      </div>
      <div className="wc-ghost">
        <BoardTab />
      </div>
    </>
  );
}

function NewTab() {
  return (
    <>
      <Column tabs={<BoardTab active />} board>
        <RoomsBoard />
      </Column>
      <div className="wc-menu">
        {documentChoices.map(({ kind, Icon, label }) => (
          <div key={kind}>
            <Icon />
            {label}
          </div>
        ))}
      </div>
      <div className="wc-created">
        <Column
          tabs={
            <>
              <BoardTab />
              <SqlTab name="query_1.sql" />
            </>
          }
        >
          <SqlEditor code={"SELECT count(*) AS deals\nFROM apartments;"} />
          <div className="wc-table">
            <div>Результат</div>
            <span>#</span>
            <span>deals</span>
            <span>1</span>
            <span>4800</span>
          </div>
        </Column>
      </div>
    </>
  );
}

const question = "Сколько двухкомнатных квартир?";
const csv = "data/apartments.csv";
function Attachment({ removable = false }) {
  return (
    <AgentContextChips
      filePaths={[csv]}
      boardNodes={[]}
      onFilesChange={removable ? noop : undefined}
    />
  );
}

function Mention() {
  return (
    <>
      <div className="wc-composer">
        <div className="wc-picker">
          <div>
            Добавить в контекст <kbd>esc</kbd>
          </div>
          <div>Файлы проекта</div>
          <div>
            <FileText /> {csv}
          </div>
          <div>
            <FileText /> notebooks/apartments.ipynb
          </div>
        </div>
        <div className="wc-file">
          <Attachment removable />
        </div>
        <div className="wc-draft">
          {question} <span className="wc-typing">@apar</span>
        </div>
        <div className="wc-controls">
          <Plus />
          <DotsThree weight="bold" />
          <ShieldCheck />
          <div className="wc-spacer" />
          <div className="wc-selector">
            Модель <CaretDown />
          </div>
          <div className="wc-selector">
            Codex <CaretDown />
          </div>
          <span className="wc-send">
            <ArrowUp />
          </span>
        </div>
      </div>
      <div className="wc-sent">
        <div>
          <Attachment />
          {question}
        </div>
        <div className="wc-answer">
          Из 4 800 квартир <strong>2 053</strong> — двухкомнатные.
        </div>
      </div>
    </>
  );
}

// Offsets are measured in seconds. Use a single clock even for transient elements
// so that scrubbing backwards always reconstructs the same frame.
function animate(host: HTMLElement, name: string) {
  const duration = 5.6;
  function track(selector: string, frames: [number, Keyframe][]) {
    const element = host.querySelector(selector)!;
    const timeline = frames.map(([time, style]) => ({
      ...style,
      offset: time / duration,
    }));
    if (timeline[0].offset > 0) timeline.unshift({ ...timeline[0], offset: 0 });
    if (timeline[timeline.length - 1].offset < 1)
      timeline.push({ ...timeline[timeline.length - 1], offset: 1 });
    const animation = element.animate(timeline, {
      duration: duration * 1000,
      fill: "both",
    });
    animation.pause();
    animation.currentTime = 0;
  }
  function show(selector: string, start: number, end = duration) {
    const keys: [number, Keyframe][] = [];
    if (start > 0) keys.push([start - 0.12, { opacity: 0 }]);
    keys.push([start, { opacity: 1 }], [end, { opacity: 1 }]);
    if (end < duration) keys.push([end + 0.12, { opacity: 0 }]);
    track(selector, keys);
  }
  function type(selector: string, start: number, end: number) {
    const count = host.querySelector(selector)!.textContent!.length;
    track(selector, [
      [
        start,
        { clipPath: "inset(0 100% 0 0)", easing: `steps(${count}, end)` },
      ],
      [end, { clipPath: "inset(0 0% 0 0)" }],
    ]);
  }
  function pointer(points: [number, number, number, number?][]) {
    track(
      ".wc-cursor",
      points.map(([t, x, y, opacity = 1]) => [
        t,
        {
          left: x + "%",
          top: y + "%",
          opacity,
          easing: "ease-in-out",
        },
      ]),
    );
  }
  if (name === "search") {
    type(".wc-typing", 0.12, 0.95);
    show(".wc-search-empty", 0, 0.92);
    show(".wc-results", 1.15);
    show(".wc-overlay", 0, 3.14);
    pointer([
      [1.1, 76, 80, 0],
      [1.32, 73, 78],
      [2.35, 57, 55],
      [3.15, 57, 55],
      [3.41, 58, 60, 0],
    ]);
  } else if (name === "windows") {
    pointer([
      [0, 25, 55],
      [0.87, 43, 7],
      [1.21, 43, 7],
      [2.38, 84, 48],
      [2.81, 84, 48],
      [3.48, 77, 65, 0],
    ]);
    track(".wc-ghost", [
      [1.16, { transform: "translate(0,0)", opacity: 0 }],
      [
        1.21,
        { transform: "translate(0,0)", opacity: 0.8, easing: "ease-in-out" },
      ],
      [2.38, { transform: "translate(41cqw,23cqw)", opacity: 0.8 }],
      [2.76, { transform: "translate(41cqw,23cqw)", opacity: 0.8 }],
      [2.82, { transform: "translate(41cqw,23cqw)", opacity: 0 }],
    ]);
    show(".wc-drop", 2.08, 2.73);
    track(".wc-left .query-tab:not(.active)", [
      [2.67, { width: "26.3cqw", opacity: 1 }],
      [2.8, { width: "26.3cqw", opacity: 0 }],
      [3.11, { width: "0cqw", opacity: 0 }],
    ]);
    track(".wc-left", [
      [2.77, { width: "100%", easing: "ease-out" }],
      [3.11, { width: "51%" }],
    ]);
    track(".wc-right", [
      [2.77, { transform: "translateX(100%)", easing: "ease-out" }],
      [3.11, { transform: "none" }],
    ]);
  } else if (name === "new-tab") {
    pointer([
      [0, 58, 48],
      [0.63, 30, 7],
      [0.86, 30, 7],
      [1.43, 49, 25],
      [1.62, 49, 25],
      [1.88, 52, 33, 0],
      [3.06, 68, 51, 0],
      [3.23, 69, 49],
      [3.68, 86, 22],
      [3.92, 86, 22],
      [4.35, 77, 43, 0],
    ]);
    show(".wc-menu", 0.87, 1.57);
    track(".wc-menu > div", [
      [1.14, { backgroundColor: "transparent" }],
      [1.35, { backgroundColor: "#3b3e43" }],
    ]);
    show(".wc-created", 1.8);
    type(".wc-code > div:first-child .wc-line", 1.89, 2.59);
    type(".wc-code > div:last-child .wc-line", 2.59, 3.07);
    show(".wc-table", 4.06);
  } else {
    type(".wc-typing", 0.22, 0.89);
    show(".wc-typing", 0, 2.04);
    show(".wc-picker", 0.59, 2.04);
    track(".wc-composer", [
      [2.08, { paddingTop: "2.5cqw" }],
      [2.29, { paddingTop: "11.5cqw" }],
    ]);
    show(".wc-file", 2.32);
    show(".wc-composer", 0, 3.41);
    show(".wc-sent", 3.61);
    type(".wc-answer", 3.77, 4.55);
    pointer([
      [0.89, 83, 49, 0],
      [1.12, 81, 46],
      [1.88, 43, 29],
      [2.12, 43, 29],
      [3.18, 87, 82],
      [3.41, 87, 82],
      [3.63, 88, 84, 0],
    ]);
  }
}

const workspaceScenes = {
  search: Search,
  windows: Windows,
  "new-tab": NewTab,
  mention: Mention,
};

export function WorkspaceClip({
  name,
}: {
  name: keyof typeof workspaceScenes;
}) {
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = host.current!;
    animate(el, name);
    return () =>
      el.getAnimations({ subtree: true }).forEach((track) => track.cancel());
  }, [name]);
  const Scene = workspaceScenes[name];
  return (
    <div ref={host} className={"wc-ui wc-" + name} inert aria-hidden="true">
      <Scene />
      <svg className="wc-cursor" viewBox="0 0 18 24">
        <path d="M1 1L16 11.6l-7 1.1 4.2 7.7-3.4 1.8-4.1-7.9L1 19Z" />
      </svg>
    </div>
  );
}
