import {
  useState,
  useRef,
  useEffect,
  useLayoutEffect,
  type ReactNode,
  type RefObject,
} from "react";
import {
  ArrowClockwise,
  ArrowsOut,
  Code,
  Pause,
  Play,
  Presentation,
  SquaresFour,
  X,
} from "@phosphor-icons/react";
import { ConnectionIcon } from "../src/client/components/ConnectionIcon";
import { Workspace, loadNotebook } from "./Workspace";

const tools = [
  {
    icon: <Code />,
    label: "SQL",
    caption:
      "Агент считает медианную цену за м² по шести районам и добавляет результат на доску.",
  },
  {
    icon: <ConnectionIcon engine="jupyter" size={19} />,
    label: "Jupyter",
    caption:
      "В Python агент находит район с самой большой разницей между ценами на новостройки и вторичку.",
  },
  {
    icon: <SquaresFour />,
    label: "Доски",
    caption:
      "Агент расставляет графики на холсте и отмечает пик цены в Центре.",
  },
  {
    icon: <Presentation />,
    label: "Презентации",
    caption:
      "Агент переносит сравнение на слайд, рассчитывает разницу для квартиры в 50 м² и запускает показ.",
  },
];

const milestones = [
  "Запрос SQL",
  "Сравнение в Python",
  "Доска по районам",
  "Слайд для встречи",
];
const stages = [
  "В DuckDB агент считает все сделки и продажи двухкомнатных квартир по районам.",
  "В Jupyter агент вычисляет доли и сравнивает каждый район с городом в целом.",
  "На доске агент выделяет лидера и показывает структуру сделок по районам.",
  "Агент переносит вывод на слайд. Каждая точка на нём — одна проданная квартира.",
];

export function useInView(ref: RefObject<HTMLElement | null>, threshold = 0) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    let inView = false;
    const update = () => setVisible(inView && !document.hidden);
    const observer = new IntersectionObserver(
      ([entry]) => {
        inView = entry.isIntersecting && entry.intersectionRatio >= threshold;
        update();
      },
      { threshold },
    );
    observer.observe(ref.current!);
    document.addEventListener("visibilitychange", update);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", update);
    };
  }, [ref, threshold]);
  return visible;
}

export function useReducedMotion() {
  const [reduce, set] = useState(
    () => matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  useEffect(() => {
    const m = matchMedia("(prefers-reduced-motion: reduce)");
    const change = () => set(m.matches);
    m.addEventListener("change", change);
    return () => m.removeEventListener("change", change);
  }, []);
  return reduce;
}

export function Viewer({
  title,
  children,
  close,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      className="viewer"
      ref={dialog}
      aria-label={title}
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div>
        <div className="viewer-top">
          <strong>{title}</strong>
          <button className="control" aria-label="Закрыть" onClick={close}>
            <X />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

export function DemoScreen({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  const screen = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = screen.current!;
    const scale = () =>
      el.style.setProperty("--zoom", String(el.clientWidth / 1280));
    const observer = new ResizeObserver(scale);
    observer.observe(el);
    scale();
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={screen} className="demo-screen" role="img" aria-label={label}>
      {children}
    </div>
  );
}

export function useDemoPlayback(
  visible: boolean,
  duration: number,
  count = 1,
  manual = false,
) {
  const reduce = useReducedMotion();
  const [paused, pause] = useState(reduce);
  const [position, setPosition] = useState(reduce ? 0.94 : 0);
  useEffect(() => {
    if (reduce) {
      pause(true);
      setPosition((p) => Math.floor(p) + 0.94);
    }
  }, [reduce]);
  useEffect(() => {
    if (paused || !visible) return;
    let last = 0;
    let frame = 0;
    function tick(now: number) {
      if (!last) last = now;
      const dt = now - last;
      if (dt >= 1000 / 30) {
        last = now;
        setPosition((p) => {
          const next = p + Math.min(dt, 100) / (duration * 1000);
          return manual ? Math.floor(p) + (next % 1) : next % count;
        });
      }
      frame = requestAnimationFrame(tick);
    }
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [duration, manual, paused, visible, count]);

  return { paused, pause, position, setPosition };
}

export function DemoControls({
  paused,
  toggle,
  replay,
  expand,
}: {
  paused: boolean;
  toggle: () => void;
  replay: () => void;
  expand?: () => void;
}) {
  return (
    <div className="demo-controls">
      <button
        className="control"
        aria-label={paused ? "Воспроизвести" : "Пауза"}
        onClick={toggle}
      >
        {paused ? <Play weight="fill" /> : <Pause weight="fill" />}
      </button>
      <button className="control" aria-label="Повторить" onClick={replay}>
        <ArrowClockwise />
      </button>
      {expand && (
        <button
          className="control"
          aria-label="Увеличить демонстрацию"
          onClick={expand}
        >
          <ArrowsOut />
        </button>
      )}
    </div>
  );
}

export function Showcase({ pipeline = false }: { pipeline?: boolean }) {
  const id = pipeline ? "pipeline" : "tour";
  const duration = pipeline ? 4.7 : 8;
  const ref = useRef<HTMLDivElement>(null);
  const visible = useInView(ref);
  const [focus, setFocus] = useState(false);
  const [manual, setManual] = useState(false);
  const { paused, pause, position, setPosition } = useDemoPlayback(
    visible,
    duration,
    tools.length,
    manual,
  );
  const step = Math.floor(position);
  const time = position - step;
  useEffect(() => {
    if (visible) void loadNotebook();
  }, [visible]);

  function select(index: number) {
    const bounds = ref.current?.getBoundingClientRect();
    if (bounds && (bounds.top < 62 || bounds.bottom > window.innerHeight + 8)) {
      ref.current?.scrollIntoView({ block: "start" });
    }
    setManual(!pipeline);
    setPosition(index + (paused ? 0.94 : 0));
  }
  const screen = (
    <DemoScreen label={pipeline ? stages[step] : tools[step].caption}>
      <Workspace step={step} time={time} pipeline={pipeline} />
    </DemoScreen>
  );
  const controls = (
    <DemoControls
      paused={paused}
      toggle={() => pause(!paused)}
      replay={() => {
        setPosition(pipeline ? 0 : step);
        pause(false);
      }}
      expand={focus ? undefined : () => setFocus(true)}
    />
  );
  const tabs = (
    <div
      className="demo-tabs"
      role="tablist"
      aria-label={pipeline ? "Этапы работы агента" : "Инструменты Miracle"}
    >
      {tools.map(({ label, icon }, i) => (
        <button
          key={label}
          id={id + "-tab-" + i}
          type="button"
          role="tab"
          tabIndex={step === i ? 0 : -1}
          aria-selected={step === i}
          aria-controls={id + "-panel"}
          onClick={() => select(i)}
          onKeyDown={(e) => {
            const next = (
              {
                ArrowLeft: (i + 3) % 4,
                ArrowRight: (i + 1) % 4,
                Home: 0,
                End: 3,
              } as Record<string, number>
            )[e.key];
            if (next === undefined) return;
            e.preventDefault();
            select(next);
            document.getElementById(id + "-tab-" + next)?.focus();
          }}
        >
          {pipeline ? <span className="step-number">0{i + 1}</span> : icon}
          {pipeline ? milestones[i] : label}
          {step === i && <i style={{ transform: "scaleX(" + time + ")" }} />}
        </button>
      ))}
    </div>
  );
  return (
    <div
      ref={ref}
      id={id}
      className={"demonstration" + (pipeline ? " agent-demo" : "")}
    >
      {tabs}
      <div
        className="demo-panel"
        id={id + "-panel"}
        role="tabpanel"
        aria-labelledby={id + "-tab-" + step}
      >
        <div className="demo-window">
          {focus ? <div className="demo-screen" /> : screen}
          <button
            className="demo-inspect"
            aria-label={"Посмотреть крупнее · " + tools[step].label}
            onClick={() => setFocus(true)}
          />
        </div>
        {controls}
      </div>
      {focus && (
        <Viewer
          title={pipeline ? "Задача агента" : tools[step].label}
          close={() => setFocus(false)}
        >
          {screen}
          {controls}
        </Viewer>
      )}
    </div>
  );
}
