// Scripted positive control for the stdio peer. The live Codex profile never
// receives this file, the grading rules, precomputed rows or chart code.
import { randomUUID } from "node:crypto";
import { canvas } from "./tasks.mjs";
import { solutions } from "./calibration.mjs";

// Executed only by the product's sandboxed chart renderer.
function draw({ root, rows, columns, theme }, mode) {
  const dark = theme === "dark",
    ink = dark ? "#f0edf5" : "#1d2132";
  const muted = dark ? "#b9b6c8" : "#55596a",
    grid = dark ? "#464551" : "#d6d8df";
  const teal = dark ? "#63dbbc" : "#006f62",
    blue = dark ? "#95bcff" : "#285caf";
  const column = (name) => columns.findIndex((c) => c.name === name);
  const number = (n) => Number(n).toFixed(2).replace(".", ",");
  const add = (type, attrs, label, parent = svg) => {
    const el = root.ownerDocument.createElementNS("http://www.w3.org/2000/svg", type);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    if (label !== undefined) el.textContent = label;
    parent.append(el);
    return el;
  };
  root.replaceChildren();
  // A transparent iframe is not guaranteed to inherit the host canvas colour.
  root.style.background = dark ? "#25262a" : "#ffffff";
  root.style.color = ink;
  const forest = mode === "tests";
  const svg = add(
    "svg",
    { viewBox: forest ? "0 0 990 340" : "0 0 470 320", width: "100%", height: "100%" },
    undefined,
    root,
  );
  const text = (x, y, label, color = ink, size = 18, align = "start") =>
    add("text", { x, y, fill: color, "font-size": size, "text-anchor": align }, label);
  const line = (x1, y1, x2, y2, stroke = grid, w = 1) =>
    add("line", { x1, y1, x2, y2, stroke, "stroke-width": w });
  if (forest) {
    const bound = Math.max(
      1,
      Math.ceil(Math.max(...rows.flatMap((r) => [Math.abs(+r[column("lo_pp")]), Math.abs(+r[column("hi_pp")])]))),
    );
    const x = (n) => 395 + 239 * (n / bound);
    for (const t of [-bound, -bound / 2, 0, bound / 2, bound]) {
      line(x(t), 34, x(t), 290, t ? grid : muted, t ? 1 : 2);
      text(x(t), 316, String(t), muted, 17, "middle");
    }
    text(12, 21, "Контраст", muted, 16);
    text(659, 21, "Эффект [95% ДИ]", muted, 16);
    text(978, 21, "Холм", muted, 16, "end");
    ["X", "Y", "XY", "DA"].forEach((key, i) => {
      const row = rows.find((r) => r[column("contrast")] === key);
      const n = (name) => Number(row[column(name)]);
      const [d, l, h] = ["delta_pp", "lo_pp", "hi_pp"].map(n);
      const significant = row[column("reject")] === true,
        y = 66 + 64 * i;
      const color = significant ? teal : muted;
      text(12, y + 6, ["Форма", "Баннер", "Взаимодействие", "Обе против A"][i], ink, 16);
      line(x(l), y, x(h), y, color, 3);
      for (const v of [l, h]) line(x(v), y - 7, x(v), y + 7, color, 2);
      add("circle", { cx: x(d), cy: y, r: 6, fill: color });
      text(659, y + 6, number(d) + " [" + number(l) + " … " + number(h) + "]", ink, 17);
      text(978, y + 6, significant ? "да" : "нет", color, 17, "end");
    });
  } else {
    const at = (id) => Number(rows.find((r) => r[column("arm")] === id)[column("std_pct")]);
    const series = ["A", "B", "C", "D"].map(at);
    const step = Math.max(1, Math.ceil((Math.max(...series) - Math.min(...series)) / 4));
    const top = Math.ceil(Math.max(...series) / step) * step;
    const y = (v) => 84 + (42 * (top - v)) / step;
    for (const v of [0, 1, 2, 3, 4].map((t) => top - t * step)) {
      line(60, y(v), 443, y(v));
      text(48, y(v) + 6, v + "%", muted, 16, "end");
    }
    for (const [a, b, color] of [
      ["A", "B", blue],
      ["C", "D", teal],
    ]) {
      text(a === "A" ? 62 : 257, 26, a === "A" ? "Без баннера" : "С баннером", color, 18);
      line(120, y(at(a)), 378, y(at(b)), color, 4);
      for (const [arm, x] of [
        [a, 120],
        [b, 378],
      ]) {
        const cy = y(at(arm));
        add("circle", { cx: x, cy, r: 6, fill: color });
        const dy = arm === "A" || arm === "D" ? 25 : -13;
        add("rect", { x: x - 39, y: cy + dy - 17, width: 78, height: 22, rx: 4, fill: root.style.background });
        text(x, cy + dy, arm + "  " + number(at(arm)), ink, 17, "middle");
      }
    }
    text(120, 297, "Старая форма", muted, 17, "middle");
    text(378, 297, "Короткая", muted, 17, "middle");
  }
}

function custom(mode) {
  return {
    version: 1,
    description: mode === "tests" ? "Точечные интервалы и решения по Холму" : "Взаимодействие факторов",
    html: "",
    css: "svg {display:block;font-family:system-ui;font-variant-numeric:tabular-nums}",
    javascript: "(" + draw.toString() + ")(api," + JSON.stringify(mode) + ")",
  };
}

export function controlNodes({ E24_arms: arms, E24_tests: tests }) {
  const block = (id, x, y, width, height, data) => ({
    id,
    type: "artifact",
    position: { x, y },
    width,
    height,
    data,
  });
  const result = ({ resultSetId }, title, view, extra) => ({
    kind: "result",
    resultSetId,
    title,
    view,
    ...extra,
  });
  const note = (text, fontSize, bold = false) => ({
    kind: "text",
    title: "",
    text,
    textStyle: { fontSize, bold, sizing: "fixed", lineHeight: 1.15, padding: 0 },
  });
  const labels = ["Тест", "п.п.", "От", "До", "p", "p Холма", "Значим"];
  const widths = [88, 84, 84, 84, 146, 146, 108];
  const cols = tests.columns;
  const table = {
    version: 1,
    scrollable: false,
    appearance: { headerFontSize: 16, rowFontSize: 17, verticalLines: false },
    columns: Object.fromEntries(
      cols.map((c, i) => [
        c.id,
        {
          label: labels[i],
          width: widths[i],
          ...(i > 0 && i < 6 && { format: "number", decimals: i >= 4 ? 8 : 2 }),
        },
      ]),
    ),
  };
  const id = (name) => arms.columns.find((c) => c.name === name).id;
  return [
    block("heading", 20, 12, 1780, 58, note("E24    Обе механики вместе запускать рано", 39, true)),
    block(
      "standfirst",
      20,
      78,
      1780,
      57,
      note(
        "После выравнивания трафика прирост не подтверждён. Отдельно проверим короткую форму без баннера.",
        23,
      ),
    ),
    block(
      "comparison",
      20,
      155,
      790,
      424,
      result(arms, "Конверсия в покупку за 7 дней, %", "chart", {
        chart: {
          kind: "bar",
          x: id("arm"),
          y: [id("raw_pct"), id("std_pct")],
          legend: true,
          animate: false,
          showLabels: true,
          metricNames: { [id("raw_pct")]: "Наблюдаемая", [id("std_pct")]: "При смеси 60 / 40" },
        },
      }),
    ),
    block(
      "interaction",
      828,
      155,
      498,
      424,
      result(arms, "Эффект формы при смене баннера", "custom", {
        customChart: custom("arms"),
      }),
    ),
    block("explain", 1352, 166, 463, 55, note("Что меняет вывод", 26, true)),
    block(
      "reason",
      1352,
      239,
      463,
      330,
      note(
        "В группе D меньше трафика из приложения. Без выравнивания это создаёт впечатление падения.\n\nФорма помогает без баннера. С баннером её преимущество исчезает. Значимое взаимодействие не позволяет переносить средний эффект X на оба сценария.",
        21,
      ),
    ),
    block(
      "intervals",
      20,
      603,
      990,
      414,
      result(tests, "Эффекты, п.п.    ·    95% интервалы без поправки", "custom", {
        customChart: custom("tests"),
      }),
    ),
    block("table", 1028, 603, 792, 269, result(tests, "Проверка четырёх гипотез", "table", { table })),
    block(
      "warning",
      1032,
      887,
      780,
      113,
      note(
        "Для Y обычный интервал не захватывает ноль, но после поправки Холма значимости нет. Запуск оцениваем по DA.",
        20,
      ),
    ),
    block(
      "footnote",
      20,
      1035,
      1770,
      45,
      note(
        "E24    /    Один исход на пользователя    •    web 60%, app 40%    •    Двусторонние z-тесты    •    Семейный уровень 5%",
        17,
      ),
    ),
  ];
}

export async function replay(value) {
  const read = (name, args = {}) => value("read_tool", { name, arguments: args });
  const write = (name, args) => value("call_tool", { name, arguments: args });
  const {
    targets: { boardId: id },
  } = await read("project_context");
  const {
    revision: baseRevision,
    totalItems,
    remainingNodes,
  } = await read("read_board_scene", {
    id,
    area: { x: 0, y: 0, ...canvas },
  });
  if (totalItems !== 0 || remainingNodes !== 100) throw Error("Unexpected placement area or capacity");
  const [connection] = await read("list_connections");
  const { content } = await read("read_project_file", { path: "E24.md" });
  if (!content.includes("Пререгистрация")) throw Error("Protocol not available");
  const inputs = {};
  for (const [name, sql] of Object.entries(solutions)) {
    const source = { connectionId: connection.id, sql };
    await write("save_query", { name, ...source, mutationId: randomUUID() });
    const run = await write("run_query", { ...source, waitMs: 10000, previewRows: 4, mutationId: randomUUID() });
    const { resultSetId } = run;
    if (!resultSetId) throw Error("No saved snapshot");
    inputs[name] = { resultSetId, columns: run.preview.result.columns };
  }
  const operations = controlNodes(inputs).map((node) => ({ type: "add_node", node }));
  const receipt = await write("board_patch", {
    id,
    baseRevision,
    mutationId: randomUUID(),
    operations,
    response: "compact",
  });
  const view =
    receipt.rendering?.nodes &&
    (await read("inspect_board_view", {
      id,
      nodeIds: ["comparison", "interaction", "intervals", "table"],
    }));
  return { revision: receipt.revision, cards: operations.length, rendering: view ?? receipt.rendering };
}
