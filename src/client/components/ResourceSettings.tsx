import { useEffect, useRef, useState } from "react";
import type { ResourceUsage } from "../../shared/resource-usage";
import { api } from "../api";
import { loadedMonaco } from "./DeferredEditor";
import { resourceLabels as labels } from "./system-settings-search";
import { Spinner } from "./UI";
import "./storage-settings.css";

const format = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 });
const bytes = (n: number) => format.format(n / (1024 * 1024)) + " МиБ";
const percent = (n?: number) =>
  n === undefined ? "—" : format.format(n) + "%";

function summarize(current: ResourceUsage, last?: ResourceUsage) {
  const ms = last ? current.uptimeMs - last.uptimeMs : 0;
  return {
    ...current,
    cpu:
      last && ms > 0
        ? (current.cpuMicros - last.cpuMicros) / (ms * 10)
        : undefined,
    loop:
      last && ms > 0
        ? Math.min(100, (100 * (current.busyMs - last.busyMs)) / ms)
        : undefined,
    editors: loadedMonaco()?.editor.getModels().length ?? 0,
    grids: document.querySelectorAll(".board-sql-table").length,
    cells: document.querySelectorAll(".cm-editor").length,
    hidden: document.querySelectorAll(".workspace-document-body[hidden]")
      .length,
  };
}

function Group({
  title,
  items,
}: {
  title: string;
  items: [string, string | number][];
}) {
  return (
    <section className="storage-group">
      <h4>{title}</h4>
      <div className="storage-breakdown">
        <dl>
          {items.map(([name, value]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}

export default function ResourceSettings({
  matches,
}: {
  matches?: (key: string) => boolean;
}) {
  const show = (key: keyof typeof labels) =>
    !matches || matches("monitor") || matches(key);
  const [sample, setSample] = useState<ReturnType<typeof summarize>>();
  const [error, setError] = useState("");
  const [paused, setPaused] = useState(false);
  const peak = useRef(0);
  useEffect(() => {
    if (paused) return;
    let timer: ReturnType<typeof setTimeout>;
    let controller: AbortController | undefined;
    let last: ResourceUsage | undefined;
    const stop = () => {
      clearTimeout(timer);
      controller?.abort();
      last = undefined;
    };
    const load = async () => {
      const { signal } = (controller = new AbortController());
      try {
        const current = await api<ResourceUsage>("/api/settings/resources", {
          signal,
        });
        if (signal.aborted) return;
        peak.current = Math.max(peak.current, current.rss);
        setSample(summarize(current, last));
        last = current;
        setError("");
      } catch {
        if (!signal.aborted) {
          setError("Не удалось обновить показатели. Повторяем подключение…");
          last = undefined;
        }
      } finally {
        if (!signal.aborted) timer = setTimeout(load, 2000);
      }
    };
    const resume = () => {
      stop();
      if (!document.hidden) void load();
    };
    resume();
    document.addEventListener("visibilitychange", resume);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", resume);
    };
  }, [paused]);

  return (
    <>
      <div className="color-settings-heading">
        <p>
          {paused
            ? "Обновление приостановлено."
            : "Обновление каждые 2 секунды, пока раздел открыт."}
        </p>
        <button
          className="button"
          type="button"
          disabled={!sample}
          onClick={() => setPaused(!paused)}
        >
          {paused ? labels.monitor.resume : labels.monitor.pause}
        </button>
      </div>
      {error && (
        <p className="storage-warning" role="status">
          {error}
        </p>
      )}
      {!sample && !error && <Spinner />}
      {sample && (
        <>
          {show("process") && (
            <>
              <Group
                title={labels.process.title}
                items={[
                  [labels.process.rss, bytes(sample.rss)],
                  [labels.process.peak, bytes(peak.current)],
                  [labels.process.heap, bytes(sample.heapUsed)],
                  [labels.process.external, bytes(sample.external)],
                  [labels.process.cpu, percent(sample.cpu)],
                  [labels.process.loop, percent(sample.loop)],
                ]}
              />
              <p className="color-settings-note">
                Память браузера, ядер Python и отдельных процессов сюда не
                входит. Категории памяти пересекаются. 100% CPU соответствует
                одному ядру.
              </p>
            </>
          )}
          {sample.memory && show("memory") && (
            <Group
              title={labels.memory.title}
              items={[
                [
                  labels.memory.mode,
                  sample.memory.pressure
                    ? labels.memory.pressure
                    : labels.memory.normal,
                ],
                [
                  labels.memory.limits,
                  `${sample.memory.reserved / 1e6} / ${sample.memory.budget / 1e6} МБ`,
                ],
                [labels.memory.queued, sample.memory.queued],
              ]}
            />
          )}
          {show("tasks") && (
            <Group
              title={labels.tasks.title}
              items={[
                [labels.tasks.runs, sample.activeRuns],
                [
                  labels.tasks.tables,
                  sample.tables.active + " / " + sample.tables.queued,
                ],
                [labels.tasks.turns, sample.activeTurns],
                [
                  labels.tasks.results + " · " + sample.results.count,
                  bytes(sample.results.bytes),
                ],
              ]}
            />
          )}
          {show("window") && (
            <Group
              title={labels.window.title}
              items={[
                [labels.window.hidden, sample.hidden],
                [labels.window.editors, sample.editors],
                [labels.window.cells, sample.cells],
                [labels.window.grids, sample.grids],
              ]}
            />
          )}
        </>
      )}
    </>
  );
}
