import { useEffect, useRef, useState, useLayoutEffect } from "react";
import { ArrowUpRight, Pause, Play } from "@phosphor-icons/react";
import { BoardClip } from "./board-clips";
import { WorkspaceClip } from "./workspace-clips";
import { Viewer, useInView, useReducedMotion } from "./Showcase";

const details = [
  [
    "search",
    "Универсальный поиск",
    "Найдите запрос по фрагменту кода и перейдите к нужной строке.",
    0.43,
  ],
  [
    "windows",
    "Два окна рядом",
    "Перетащите вкладку к краю, чтобы сверить SQL с графиком.",
    0.88,
  ],
  [
    "new-tab",
    "Плюс на вкладке",
    "Создайте запрос рядом с открытой доской и пересчитайте сделки.",
    0.26,
  ],
  [
    "mention",
    "Файлы через @",
    "Упомяните CSV в чате, чтобы агент посчитал двушки.",
    0.31,
  ],
  [
    "palette",
    "Кастомные палитры",
    "Сохраните корпоративные цвета по HEX-кодам и применяйте их к графикам.",
    0.84,
  ],
  [
    "table",
    "SQL внутри таблиц",
    "Добавьте формулу DuckDB и рассчитайте цену метра для каждой сделки.",
    0.49,
  ],
  [
    "chart",
    "Свои графики",
    "Попросите агента показать долю двухкомнатных квартир на кольцевой диаграмме.",
    0.92,
  ],
  [
    "widget",
    "Виджеты на доске",
    "Агент собирает калькулятор на доске и сравнивает стоимость квартир площадью 40 и 65 м².",
    0.84,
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
      {name === "palette" ||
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
    if (["tour", "agents", "features", "changelog", "install"].includes(id)) {
      document.getElementById(id)?.scrollIntoView({ block: "start" });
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
