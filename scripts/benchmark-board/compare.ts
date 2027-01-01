// node --import tsx scripts/benchmark-board/compare.ts before.json after.json
import { readFile } from "node:fs/promises";
import { summarize, type Run } from "./stress-report";

type Report = {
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
  return JSON.stringify([kind, count, w, h, dpr, results.map(r => [r.mode, r.steps, r.selected, r.touched,
    r.selected !== undefined ? r.updates : undefined])]);
}

const paths = process.argv.slice(2);
if (paths.length !== 2) throw Error("Укажите два JSON-файла с результатами замеров");
const [before, after] = await Promise.all(paths.map(read));
if (signature(before) !== signature(after))
  throw Error("Различаются доски, окно, плотность пикселей, сценарии, число объектов или движений группы");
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
console.table(summarize(after.results).map((b, i) => {
  const a = baseline[i];
  return {
    "Сценарий": b.label,
    "Время, мс": change(a.total, b.total),
    "Ускорение": (a.total / b.total).toFixed(2) + "×",
    "p95, мс": change(a.p95, b.p95),
    "Кадры > 50 мс": change(a.over50, b.over50),
    "Готовность, мс": change(a.restore, b.restore),
    "Нажатие, мс": change(a.click, b.click),
    "Обработка пера, мс": change(a.dispatch, b.dispatch),
    "Контроль": (a.issues.join(", ") || "OK") + " → " + (b.issues.join(", ") || "OK"),
  };
}));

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
