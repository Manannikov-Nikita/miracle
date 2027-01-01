// node --import tsx scripts/benchmark-board/compare.ts before.json after.json
import { readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { summarize, type Run } from "./stress-report";
import type { analyticsWorkload } from "./analytics-fixture";
import { ms } from "./timing";

type Report = {
  workload?: ReturnType<typeof analyticsWorkload>;
  kind: string; count: number; w: number; h: number; dpr: number; interrupted: boolean;
  results: (Run & { selection?: number; pickup?: number; up?: number })[];
};

async function read(path: string): Promise<Report> {
  const report: Report = JSON.parse(await readFile(path, "utf8"));
  if (report.interrupted || !report.results?.length || report.results.some(run =>
    !Number.isFinite(run.p95) || !(run.total > 0))) throw Error("Нет полной серии в " + path);
  return report;
}

function signature({ kind, count, w, h, dpr, results }: Report) {
  return [kind, count, w, h, dpr, results.map(r => [r.mode, r.steps, r.selected, r.touched,
    r.selected !== undefined ? r.updates : undefined, r.rows, r.marks, r.thumbnails])];
}

const paths = process.argv.slice(2);
if (paths.length !== 2) throw Error("Укажите два JSON-файла с результатами замеров");
const [before, after] = await Promise.all(paths.map(read));
if (before.kind === "analytics" && (!before.workload || !after.workload))
  throw Error("В отчёте нет состава доски «Аналитика»");
if (!isDeepStrictEqual(signature(before), signature(after)) || !isDeepStrictEqual(before.workload, after.workload))
  throw Error("Различаются состав доски, окно, плотность пикселей, сценарии, отрисованные данные или движения группы");
const baseline = summarize(before.results);
function refresh({ results }: Report) {
  const idle = results.flatMap(r => r.idle === undefined ? [] : [r.idle]).sort((a, b) => a - b);
  if (!idle.length) return;
  const median = idle[Math.floor(idle.length / 2)];
  if (idle.some(gap => gap > median * 1.5))
    console.warn("Нестабильная частота кадров в покое. Проверьте видимость окна и повторите серию.");
  return median;
}
const first = refresh(before), second = refresh(after);
if (first && second && Math.max(first, second) > Math.min(first, second) * 1.25)
  throw Error("Сильно различаются интервалы кадров в покое. Проверьте частоту экрана и видимость окна.");
const change = (a: number | null, b: number | null) => a == null || b == null ? "—" : a + " → " + b;
console.log(before.kind, before.count, before.w + " × " + before.h, "DPR", before.dpr);
if (before.workload) console.log("Нагрузка", before.workload);
console.table(summarize(after.results).map((b, i) => {
  const a = baseline[i];
  return {
    "Сценарий": b.label,
    "Время, мс": change(a.total, b.total),
    "Ускорение": (a.total / b.total).toFixed(2) + "×",
    "p95, мс": change(a.p95, b.p95),
    "Кадры > 50 мс": change(a.over50, b.over50),
    "Готовность, мс": change(a.restore, b.restore),
    ...(before.kind === "analytics" ? { "Данные, мс": change(a.native, b.native) } : {}),
    "Нажатие, мс": change(a.click, b.click),
    "Обработка пера, мс": change(a.dispatch, b.dispatch),
    "Контроль": (a.issues.join(", ") || "OK") + " → " + (b.issues.join(", ") || "OK"),
  };
}));

// Pair the movement and recovery from the same run before taking a median.
// The first pointerdown is already included in the recovery interval.
function zoomToReady({ results }: Report) {
  const times = results.filter(r => r.mode === "press");
  if (!times.length || times.some(r => !r.restore || r.remaining)) return null;
  const sums = times.map(r => r.total + r.restore!).sort((a, b) => a - b);
  return ms(sums[Math.floor(sums.length / 2)]);
}
if (before.results.some(r => r.mode === "press"))
  console.log("От начала отдаления до возврата видимых узлов, мс", change(zoomToReady(before), zoomToReady(after)));

// Keep the number of rendered links visible. Older versions clipped some
// offscreen arrows even though both endpoints were in the selection.
function drop(report: Report) {
  const rows = report.results.filter(r => r.mode === "all" || r.mode === "drag");
  if (!rows.length) return;
  const timing = (name: "selection" | "pickup" | "up") => {
    const values = rows.map(r => r[name]).filter((v): v is number => v !== undefined).sort((a, b) => a - b);
    return values[Math.floor(values.length / 2)] ?? null;
  };
  return { selected: rows[0].selected, links: rows[0].links, updates: rows[0].updates,
    selection: timing("selection"), pickup: timing("pickup"), up: timing("up") };
}
const oldDrag = drop(before), newDrag = drop(after);
if (oldDrag && newDrag) {
  console.log("Выбрано блоков", newDrag.selected, "· движений", newDrag.updates,
    "· смонтировано связей", change(oldDrag.links ?? null, newDrag.links ?? null));
  console.log("Подтверждение выделения, мс", change(oldDrag.selection, newDrag.selection),
    "· захват, мс", change(oldDrag.pickup, newDrag.pickup), "· после отпускания, мс", change(oldDrag.up, newDrag.up));
}
