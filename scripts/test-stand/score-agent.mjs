// Score the persisted artifacts, independently of what the model claimed in chat.
// This script never executes generated SQL or Python.
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const project = fileURLToPath(
  new URL("../../.local/test-stand/project/", import.meta.url),
);
const key = process.argv[2];
if (!/^[a-f0-9]{8}$/.test(key))
  throw Error("Pass the eight-character synthetic benchmark key.");
const files = (dir, suffix) =>
  readdirSync(join(project, dir), { withFileTypes: true })
    .filter(
      (f) => f.isFile() && f.name.includes(key) && f.name.endsWith(suffix),
    )
    .map((f) => join(project, dir, f.name));
const artifacts = (dir, suffix) =>
  files(dir, suffix).map((file) => JSON.parse(readFileSync(file, "utf8")));
const [board] = artifacts("boards", ".board.json");
const checks = {};
const warnings = [];
const check = (name, ok) => {
  checks[name] = Boolean(ok);
};
if (!board) throw Error("No benchmark board found.");
const nodes = board.nodes;
if (
  files("boards", ".board.json").some((f) =>
    f.endsWith("Bench board " + key + ".board.json"),
  )
) {
  const ids = ["north", "south", "studio", "two"];
  const values = [
    [120, 190],
    [100, 165],
    [27, 2],
    [45, 5],
  ];
  check(
    "same layout",
    nodes.length === 4 &&
      ids.every((id, i) =>
        nodes.some(
          (n) =>
            n.id === id &&
            n.position.x === (i % 2) * 480 &&
            n.position.y === Math.floor(i / 2) * 310 &&
            n.width === 400 &&
            n.height === 200,
        ),
      ),
  );
  for (const [i, id] of ids.entries()) {
    const d = nodes.find((n) => n.id === id)?.data;
    // The scenario uses transparent text on a theme-dependent background.
    // A fixed ink can disappear on a dark or light canvas even if the data is correct.
    if (d?.textStyle?.textColor || d?.textRuns?.some((run) => run.textColor))
      warnings.push(id + ": fixed text color on a themed canvas");
    const text = [d?.title, d?.text].join(" ");
    const numbers = (text.match(/\d+/g) ?? []).map(Number);
    check(
      id + " edited",
      d?.title &&
        d.title !== "Черновик" &&
        d.text &&
        (d.textStyle || d.textRuns?.length),
    );
    check(
      id + " facts",
      values[i].every((v) => numbers.includes(v) || numbers.includes(v * 1000)),
    );
    check(
      id + " delta",
      (i < 2 ? [20, 25] : [18, 3]).some((v) => numbers.includes(v)),
    );
  }
} else {
  const [book] = [
    ...artifacts("", ".ipynb"),
    ...artifacts("notebooks", ".ipynb"),
  ];
  const [deck] = artifacts("presentations", ".presentation.json");
  const queries = files("queries", ".sql").map((path) =>
    readFileSync(path, "utf8"),
  );
  const code =
    book?.cells.filter((c) => c.cell_type === "code" && c.source.length) ?? [];
  const output = JSON.stringify(code.map((c) => c.outputs));
  const text = nodes.map((n) => n.data.text ?? "").join("\n");
  const deckText = deck?.nodes.map((n) => n.data.text ?? "").join("\n") ?? "";
  check(
    "saved SQL",
    queries.some(
      (q) => /from\s+["`]?apartments/i.test(q) && /days_on_market/i.test(q),
    ) && queries.some((q) => /null/i.test(q)),
  );
  check(
    "executed notebook",
    code.length > 0 &&
      code.every(
        (c, i) =>
          c.execution_count > 0 &&
          (!i || c.execution_count > code[i - 1].execution_count) &&
          !c.outputs.some((o) => o.output_type === "error"),
      ) &&
      code.some((c) => c.outputs.length),
  );
  check(
    "method and findings",
    book?.cells.filter((c) => c.cell_type === "markdown" && c.source.length)
      .length >= 2,
  );
  const db = new DatabaseSync(join(project, "data/apartments.sqlite"), {
    readOnly: true,
  });
  const truth = db
    .prepare(
      "SELECT market, count(*) AS n, round(avg(days_on_market),2) AS days, round(avg(100.0*(ask_rub-sale_rub)/ask_rub),3) AS discount FROM apartments GROUP BY market ORDER BY market",
    )
    .all();
  db.close();
  const contains = (s, v) =>
    s
      .replace(/(\d),(\d)/g, "$1.$2")
      .replace(/[\s\u00a0\u202f]/g, "")
      .includes(String(v));
  check(
    "output matches SQLite",
    truth.length === 2 &&
      truth.every((r) =>
        [r.n, r.days, r.discount].every((v) => contains(output, v)),
      ),
  );
  const delta = (key, precision) =>
    Number((truth[0][key] - truth[1][key]).toFixed(precision));
  for (const [role, copy] of [
    ["board", text],
    ["slides", deckText],
  ])
    check(
      role + " numeric deltas",
      contains(copy, delta("days", 2)) && contains(copy, delta("discount", 3)),
    );
  const chart = nodes.find((n) => n.data.view === "chart")?.data;
  check(
    "native chart and snapshot",
    chart?.chart && chart.resultSetId && chart.source?.sql,
  );
  check(
    "native table",
    nodes.some(
      (n) =>
        n.data.view === "table" && (n.data.resultSetId || n.data.visualTable),
    ),
  );
  const links = [...text.matchAll(/miracle:\/\/object\?([^\s)]+)/g)].map(
    (m) => new URLSearchParams(m[1]),
  );
  check(
    "query link",
    links.some((l) => l.get("kind") === "query" && l.has("id")),
  );
  check(
    "specific cell link",
    links.some(
      (l) =>
        l.get("kind") === "notebook" &&
        l.get("path")?.includes(key) &&
        book?.cells.some((c) => c.id === l.get("cellId")),
    ),
  );
  check(
    "2-3 populated slides",
    deck?.slides?.length >= 2 &&
      deck.slides.length <= 3 &&
      deck.slides.every((s) => deck.nodes.some((n) => n.slideId === s.id)),
  );
  check(
    "same evidence",
    chart?.resultSetId &&
      deck?.nodes.some(
        (n) =>
          n.data.resultSetId === chart.resultSetId && n.data.view === "chart",
      ),
  );
  check("board link", deckText.includes("miracle://object?kind=board"));
}
const failed = Object.keys(checks).filter((k) => !checks[k]);
console.log(
  JSON.stringify({
    key,
    passed: Object.keys(checks).length - failed.length,
    total: Object.keys(checks).length,
    failed,
    warnings,
  }),
);
if (failed.length || warnings.length) process.exitCode = 1;
