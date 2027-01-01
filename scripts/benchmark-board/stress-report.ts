const labels = {
  pan: "Панорама", overview: "Обзор 15%", zoom: "Масштаб", stop: "Остановка", out: "Отдаление",
  burst: "Трекпад", rebound: "Разворот", press: "Первое нажатие", drag: "Перенос", all: "Все 1000",
  brush: "Кисть", eraser: "Ластик",
  detail: "Панорама 80%", scroll50: "50 строк", scroll100: "100 строк",
  scroll250: "250 строк", scroll500: "500 строк",
};
export type Mode = keyof typeof labels;
export type Run = {
  mode: Mode; total: number; p95: number; max: number; over16: number; over50: number;
  misses?: number; remaining?: number; moves?: number; steps?: number; restore?: number;
  click?: { hit: boolean; elapsed: number }; selected?: number; bad?: number; updates?: number;
  dispatch?: number; touched?: number; idle?: number; links?: number; end?: number[];
  marks?: { lines: number; areas: number; bars: number; spans: number };
  rows?: number; bottom?: number; top?: number; nativeRestore?: number; thumbnails?: number; prepare?: number;
};

export function summarize(runs: Run[]) {
  return Array.from(new Set(runs.map(r => r.mode)), mode => {
    const group = runs.filter(r => r.mode === mode);
    const median = (get: (run: Run) => number) => group.map(get).sort((a, b) => a - b)[Math.floor(group.length / 2)];
    const issues = new Set<string>();
    for (const r of group) {
      if (r.misses) issues.add("пропуск блока");
      if (r.moves !== undefined && r.moves !== r.steps) issues.add(r.rows ? "прокрутка" : "камера");
      if (mode === "detail" || mode.startsWith("scroll")) {
        if (!r.marks || r.marks.lines < 2 || r.marks.areas < 1 || r.marks.bars < 6 || r.marks.spans < 3)
          issues.add("данные");
        if (mode === "detail" ? r.nativeRestore == null :
          mode !== "scroll" + r.rows || r.bottom == null || r.top == null) issues.add("готовность");
      }
      if (r.remaining) issues.add("остались превью");
      if (r.click && !r.click.hit) issues.add("до блока не дошло нажатие");
      // Neighbor snapping can hold the box in place over consecutive
      // samples. Compare the number of moves across identical repetitions.
      if (r.selected !== undefined && (r.bad || !r.updates || (mode === "all" && r.updates !== 80) ||
          r.updates !== group[0].updates ||
          r.selected !== group[0].selected || r.links !== group[0].links || r.end?.some(d => Math.abs(d) > 0.5)))
        issues.add("перенос");
      if (r.touched !== group[0].touched) issues.add("штрихи");
    }
    return {
      mode, label: labels[mode], total: median(r => r.total), p95: median(r => r.p95),
      over50: median(r => r.over50), restore: group[0].restore === undefined ? null : median(r => r.restore!),
      click: group[0].click ? median(r => r.click!.elapsed) : null,
      dispatch: group[0].dispatch === undefined ? null : median(r => r.dispatch!),
      native: group[0].marks ? median(r => r.nativeRestore ?? Math.max(r.bottom!, r.top!)) : null,
      issues: [...issues],
    };
  });
}

export function reportTable(runs: Run[]) {
  const title = document.createElement("summary");
  title.textContent = "Медианы по прогонам, мс · всего замеров " + runs.length;
  title.style.cursor = "pointer";
  const table = document.createElement("table");
  table.style.cssText = "width:100%;font-variant-numeric:tabular-nums;line-height:1.65;margin-block:6px";
  const row = (cells: (number | string | null)[]) => {
    const tr = table.insertRow();
    if (!tr.rowIndex) tr.style.fontWeight = "600";
    cells.forEach((value, i) => {
      const cell = tr.insertCell();
      cell.style.paddingInline = "6px";
      cell.style.textAlign = !i || i === cells.length - 1 ? "left" : "right";
      cell.textContent = String(value ?? "—");
    });
  };
  const ink = runs.some(r => r.dispatch !== undefined);
  const data = runs.some(r => r.marks);
  row(["Сценарий", "Время", "p95", "Кадры > 50", "Готовность", "Нажатие", ...(ink ? ["Перо"] : []),
    ...(data ? ["Данные"] : []), "Контроль"]);
  for (const r of summarize(runs)) {
    row([r.label, r.total, r.p95, r.over50, r.restore, r.click, ...(ink ? [r.dispatch] : []),
      ...(data ? [r.native] : []), r.issues.join(", ") || "OK"]);
  }
  return [title, table];
}
