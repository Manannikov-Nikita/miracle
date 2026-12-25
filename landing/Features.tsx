import { useEffect, useRef, useState, useLayoutEffect } from "react";
import { ArrowUpRight, Pause, Play } from "@phosphor-icons/react";
import { BoardClip } from "./board-clips";
import DateRunClip from "./DateRunClip";
import { WorkspaceClip } from "./workspace-clips";
import { Viewer, useInView, useReducedMotion } from "./Showcase";

const details = [
  [
    "search",
    "Универсальный поиск",
    "Найдите запрос по фрагменту SQL и сразу перейдите к нужной строке.",
    0.43,
  ],
  [
    "windows",
    "До четырёх окон",
    "Перетащите вкладку к краю окна, чтобы видеть запрос и график рядом. Разделите колонку по высоте, чтобы добавить ещё одно окно.",
    0.88,
  ],
  [
    "new-tab",
    "Новая вкладка",
    "Нажмите плюс рядом с вкладкой доски и создайте SQL-запрос.",
    0.26,
  ],
  [
    "dates",
    "Запуск по датам",
    "Добавьте {{date}} в SQL и выберите шаг. Miracle соберёт результаты в одну таблицу.",
    0.85,
  ],
  [
    "table",
    "SQL внутри таблиц",
    "Выберите «Формула» и рассчитайте цену за м² в новом столбце.",
    0.62,
  ],
  [
    "palette",
    "Свои палитры",
    "Сохраните фирменные цвета по HEX-кодам и выберите палитру в настройках графика.",
    0.69,
  ],
  [
    "notebook-sql",
    "SQL в Jupyter",
    "Подсветка и форматирование SQL работают прямо в строках Python с тройными кавычками.",
    0.62,
  ],
  [
    "wiki",
    "Wiki-ссылки",
    "Наберите [[ в Markdown-файле или ячейке ноутбука и выберите файл из подсказок.",
    0.43,
  ],
  [
    "md-results",
    "Графики и таблицы в .md",
    "Вставьте результат SQL в Markdown и переключайтесь между таблицей и графиком.",
    0.71,
  ],
  [
    "mention",
    "Файлы и объекты через @",
    "Введите @ в чате, чтобы дать агенту ссылку на файл, открытый запрос или ноутбук.",
    0.48,
  ],
  [
    "chart",
    "Графики по описанию",
    "Нужного графика нет в меню? Агент построит его на доске по вашему описанию.",
    0.92,
  ],
  [
    "widget",
    "Свои виджеты на доске",
    "Опишите, как должен работать виджет. Агент создаст его и разместит на доске.",
    0.92,
  ],
] as const;
type Feature = (typeof details)[number];

function Clip({
  feature,
  paused,
  expanded = false,
}: {
  feature: Feature;
  paused: boolean;
  expanded?: boolean;
}) {
  const [name, , , poster] = feature;
  const host = useRef<HTMLDivElement>(null);
  const initiallyPaused = useRef(paused);
  const visible = useInView(host);
  const reduce = useReducedMotion();
  // The dialog opens in its parent's layout effect. Its CSS animations
  // only exist once it is displayed.
  useEffect(() => {
    const tracks = host.current!.getAnimations({ subtree: true });
    for (const animation of tracks) {
      const effect = animation.effect!;
      const duration = Number(effect.getTiming().duration);
      effect.updateTiming({ iterations: Infinity });
      animation.currentTime =
        (reduce || initiallyPaused.current ? poster : 0) * duration;
    }
  }, [reduce, poster]);
  useEffect(() => {
    for (const track of host.current!.getAnimations({ subtree: true })) {
      if (visible && !paused) track.play();
      else track.pause();
    }
  }, [visible, paused, reduce]);
  return (
    <div
      ref={host}
      className={"feature-film" + (expanded ? " full" : "")}
      data-clip={name}
    >
      {name === "dates" ? (
        <DateRunClip />
      ) : name === "palette" ||
        name === "widget" ||
        name === "table" ||
        name === "chart" ? (
        <BoardClip name={name} />
      ) : (
        <WorkspaceClip name={name} />
      )}
    </div>
  );
}

export default function Features() {
  const reduce = useReducedMotion();
  const [paused, setPaused] = useState(reduce);
  const [expanded, setExpanded] = useState<Feature>();
  // The fragment can be resolved before this lazy section has any height.
  // Once its cards are laid out, keep the requested section below the header.
  useLayoutEffect(() => {
    const id = location.hash.slice(1);
    const target = document.getElementById(id);
    if (target?.classList.contains("changelog-section")) {
      const release = target.closest("details");
      if (release) release.open = true;
      target.scrollIntoView({ block: "start" });
      return;
    }
    if (["tour", "agents", "examples", "features", "changelog", "install"].includes(id)) {
      target?.scrollIntoView({ block: "start" });
    }
  }, []);
  useLayoutEffect(() => setPaused(reduce), [reduce]);
  const toggle = (
    <button
      className="control"
      aria-label={paused ? "Воспроизвести анимации" : "Приостановить анимации"}
      onClick={() => setPaused(!paused)}
    >
      {paused ? <Play weight="fill" /> : <Pause weight="fill" />}
    </button>
  );
  return (
    <section className="features wrap" id="features">
      <div className="features-heading">
        <h2>Всё под рукой</h2>
        {toggle}
      </div>
      <div className="features-grid">
        {details.map((feature) => (
          <article key={feature[0]} className="feature">
            <Clip feature={feature} paused={paused || !!expanded} />
            <h3>
              {feature[1]} <ArrowUpRight />
            </h3>
            <p>{feature[2]}</p>
            <button
              aria-label={"Развернуть · " + feature[1]}
              aria-haspopup="dialog"
              onClick={() => setExpanded(feature)}
            />
          </article>
        ))}
      </div>
      {expanded && (
        <Viewer title={expanded[1]} close={() => setExpanded(undefined)}>
          <Clip feature={expanded} expanded paused={paused} />
          <div className="demo-controls">{toggle}</div>
        </Viewer>
      )}
    </section>
  );
}
