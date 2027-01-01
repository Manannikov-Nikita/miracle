import { isDeepStrictEqual as same } from "node:util";
import { getNodeVisualBounds } from "../../../src/shared/board-geometry.ts";
import { LOCAL_DUCKDB_ID } from "../../../src/shared/local-duckdb.ts";
import { formatSql } from "../../../src/shared/sql-format/index.ts";
import { canvas } from "./tasks.mjs";
import { reference } from "./reference.mjs";

const numeric = (value) =>
  Number.isFinite(value) || (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value)));
const checks = {
  E24_arms: {
    key: "arm",
    expected: reference().arms.map((a) => ({
      arm: a.arm,
      users: a.n,
      buyers: a.converted,
      raw_pct: 100 * a.crude,
      std_pct: 100 * a.rate,
    })),
  },
  E24_tests: {
    key: "contrast",
    expected: reference().results.map((c) => ({
      contrast: c.id,
      delta_pp: c.estimate,
      lo_pp: c.lo,
      hi_pp: c.hi,
      p_raw: c.p,
      p_holm: c.holm,
      reject: c.reject,
    })),
  },
};

export function checkRows(name, columns, rows) {
  const { key, expected } = checks[name];
  const fields = columns.map((c) => c.name.toLowerCase());
  const ids = rows.map((r) => String(r[fields.indexOf(key)]).toUpperCase());
  const issues = [];
  if (rows.length !== expected.length) issues.push("row count");
  for (const [index, field] of fields.entries()) {
    if (fields.indexOf(field) !== index) issues.push("duplicate field " + field);
  }
  for (const target of expected) {
    const row = rows[ids.indexOf(target[key])];
    if (!row) {
      issues.push("missing " + target[key]);
      continue;
    }
    for (const [field, value] of Object.entries(target)) {
      if (field === key) continue;
      const actual = row[fields.indexOf(field)];
      const tolerance = ["users", "buyers"].includes(field)
        ? 0
        : field.startsWith("p_")
          ? Math.min(1e-5, value * 0.02)
          : 0.0001;
      const pass =
        typeof value === "boolean" ? actual === value : numeric(actual) && Math.abs(+actual - value) <= tolerance;
      if (!pass) issues.push(target[key] + "." + field);
    }
  }
  return issues;
}

// Match only queries the agent actually persisted and executed. A plausible
// final message or an unrelated exploratory query cannot pass the test.
const clean = (sql) => sql.trim().replace(/;$/, "").trim();
function matches(executed, saved) {
  if (clean(executed) === clean(saved)) return true;
  // save_query applies the project formatter. Do not strip whitespace or
  // case inside string literals when comparing its output with run_query.
  try {
    return clean(formatSql(executed, "duckdb")) === clean(saved);
  } catch {
    return false;
  }
}
async function checkResult(api, name, resultSetId) {
  const { result, rows, total } = await api("result-sets/" + resultSetId + "/rows?offset=0&limit=5");
  const issues = checkRows(name, result.columns, rows);
  if (result.partial || total !== 4) issues.push("incomplete or excess rows");
  const fields = new Set(result.columns.map((c) => c.name.toLowerCase()));
  const canonical = Object.keys(checks[name].expected[0]).every((key) => fields.has(key));
  return { issues, canonical };
}

async function scores(api, saved, runs) {
  const out = {};
  for (const name of Object.keys(checks)) {
    const query = saved.find((q) => q.name === name && q.connectionId === LOCAL_DUCKDB_ID);
    const run =
      query &&
      runs.find(
        (r) =>
          r.status === "completed" &&
          r.source?.connectionId === query.connectionId &&
          r.source.sql &&
          matches(r.source.sql, query.sql),
      );
    if (!run?.resultSetId) {
      out[name] = [query ? "no matching successful run" : "missing query"];
      continue;
    }
    out[name] = (await checkResult(api, name, run.resultSetId)).issues;
  }
  return out;
}

export function inspectScene(before, after) {
  const ids = new Set(before.nodes.map((n) => n.id));
  const nodes = after.nodes.filter((n) => !ids.has(n.id));
  const kept = after.nodes.filter((n) => ids.has(n.id));
  const outside = [],
    overlaps = [];
  const cards = nodes.filter((n) => !n.data.sourceOnly);
  for (const [i, node] of cards.entries()) {
    const b = getNodeVisualBounds(node);
    if (b.x < 0 || b.y < 0 || b.right > canvas.width || b.bottom > canvas.height) outside.push(node.id);
    // Containment by frames is intentional. Other overlaps are candidates
    // for visual review, not an automatic verdict on design.
    if (node.data.kind === "frame") continue;
    for (const other of cards.slice(0, i)) {
      if (other.data.kind === "frame") continue;
      const a = getNodeVisualBounds(other);
      if (b.x < a.right && a.x < b.right && b.y < a.bottom && a.y < b.bottom) overlaps.push([other.id, node.id]);
    }
  }
  return {
    preserved:
      same(before.nodes, kept) &&
      same(
        before.edges,
        after.edges.filter((e) => before.edges.some((edge) => edge.id === e.id)),
      ),
    added: nodes.length,
    outside,
    overlaps,
    cards,
  };
}

export async function grade({ api, board, archive }, task) {
  const [current, historical, saved, runs] = await Promise.all([
    api("boards/" + board.id),
    api("boards/" + archive.id),
    api("queries"),
    api("query-runs?limit=500"),
  ]);
  const { cards, ...geometry } = inspectScene(board.document, current.document);
  const scene = [];
  const byId = new Map(current.document.nodes.map((node) => [node.id, node.data]));
  const tested = new Map();
  for (const { id, data, width, height } of cards) {
    const source = data.linkedTableId ? byId.get(data.linkedTableId) : data;
    const run = source?.resultSetId && runs.find((r) => r.resultSetId === source.resultSetId);
    const kind = data.view === "chart" ? data.chart?.kind : data.view === "custom" ? "custom" : data.kind;
    const item = { id, kind, width, height };
    if (data.kind === "result" || data.kind === "table") {
      item.role = data.view === "chart" || data.view === "custom" ? "chart" : "table";
      item.snapshot =
        !!run &&
        run.status === "completed" &&
        !!run.source?.sql &&
        !!source.source?.sql &&
        run.source.connectionId === source.source.connectionId &&
        matches(run.source.sql, source.source.sql);
      if (run) item.rows = run.rowCount;
      // Check the table actually placed on the board, independently of
      // the saved SQL. Allow a transposed or aggregated chart to differ.
      if (item.role === "table" && item.snapshot) {
        if (!tested.has(run.resultSetId))
          tested.set(run.resultSetId, await checkResult(api, "E24_tests", run.resultSetId));
        const { issues, canonical } = tested.get(run.resultSetId);
        item.testRows = issues;
        item.canonical = canonical;
      }
      if (kind === "custom") {
        const path = "boards/" + board.id + "/nodes/" + encodeURIComponent(id) + "/custom-chart-status";
        item.browser = (await api(path)).status;
      }
    } else if (["text", "markdown", "sticky"].includes(kind) && data.text?.trim()) item.role = "copy";
    scene.push(item);
  }
  return {
    saved: saved.map((q) => q.name),
    sql: { runs: runs.length, failed: runs.filter((r) => r.status !== "completed").length },
    ...(task !== "visual" && { mismatches: await scores(api, saved, runs) }),
    archivePreserved:
      same(archive.document, historical.document) &&
      archive.revision === historical.revision &&
      archive.name === historical.name,
    unchanged:
      same(board.document, current.document) &&
      current.revision === board.revision &&
      board.name === current.name,
    ...geometry,
    scene,
  };
}

// Hard checks only. A passing snapshot cannot certify colour contrast,
// statistical interpretation or even that an SVG drew the correct marks.
export function assess(turn, report, task) {
  const failures = [],
    review = [];
  if (turn.status !== "completed") failures.push("unfinished turn");
  if (turn.children || turn.threads > 1) failures.push("additional agents");
  if (!report.preserved || !report.archivePreserved) failures.push("source changed");
  if (task !== "visual") {
    for (const name of Object.keys(checks)) {
      if (report.mismatches?.[name]?.length !== 0) failures.push(name);
    }
  }
  if (task === "analysis") {
    if (!report.unchanged) failures.push("unexpected board edit");
  } else {
    const backed = report.scene.filter((item) => item.snapshot && item.rows > 0);
    if (backed.filter((item) => item.role === "chart").length < 3) failures.push("missing source-backed plots");
    const tables = backed.filter((item) => item.role === "table");
    if (!tables.length) failures.push("missing source-backed table");
    else if (!tables.some((item) => item.testRows?.length === 0)) {
      if (tables.some((item) => item.canonical)) failures.push("incorrect results table");
      else review.push("check transformed results table");
    }
    if (!report.scene.some((item) => item.role === "copy")) failures.push("missing explanation");
    if (report.outside.length) failures.push("outside target region");
    if (report.overlaps.length) review.push("possible layout collisions");
    if (report.scene.some((item) => item.browser === "error")) failures.push("custom chart error");
    review.push("check chart encodings, intervals, labels, clipping and both themes");
  }
  review.push("check analysis, decision and claims of visual verification");
  return { failures, review };
}
