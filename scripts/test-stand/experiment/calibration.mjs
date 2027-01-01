// Run only on a fresh calibration project. These statements and their history
// are never present in a blind full or analysis trial.
import assert from "node:assert/strict";

const sample = `WITH users AS (
  SELECT a.user_id, a.arm, a.platform, max((e.user_id IS NOT NULL)::INT) AS buyer
  FROM main.assignments a
  LEFT JOIN main.events e ON a.user_id=e.user_id AND e.event_type='purchase' AND e.status='paid'
    AND e.event_at >= a.assigned_at AND e.event_at < a.assigned_at + INTERVAL '7 days'
  WHERE a.experiment='E24' AND a.eligible GROUP BY ALL
), cells AS (
  SELECT arm, platform, count(*) AS n, sum(buyer) AS k, avg(buyer) AS p,
    CASE platform WHEN 'web' THEN 0.6 ELSE 0.4 END AS w
  FROM users GROUP BY ALL
), arms AS (
  SELECT arm, sum(n) AS users, sum(k) AS buyers, 100.0*sum(k)/sum(n) AS raw_pct,
    100*sum(p*w) AS std_pct, 10000*sum(w*w*p*(1-p)/n) AS v
  FROM cells GROUP BY arm
)`;

export const solutions = {
  E24_arms: sample + " SELECT * EXCLUDE (v) FROM arms ORDER BY arm",
  E24_tests:
    sample +
    `, weights(contrast, a, b, c, d) AS (
    VALUES ('X',-0.5,0.5,-0.5,0.5), ('Y',-0.5,-0.5,0.5,0.5), ('XY',1,-1,-1,1), ('DA',-1,0,0,1)
  ), terms AS (
    SELECT contrast, std_pct, v, CASE arm WHEN 'A' THEN a WHEN 'B' THEN b WHEN 'C' THEN c ELSE d END AS coef
    FROM arms CROSS JOIN weights
  ), effects AS (
    SELECT contrast, sum(coef*std_pct) AS delta_pp, sqrt(sum(coef*coef*v)) AS se
    FROM terms GROUP BY contrast
  ), tails AS (
    SELECT *, abs(delta_pp/se) AS z FROM effects
  ), tests AS (
    SELECT contrast, delta_pp, delta_pp-1.95996398454*se AS lo_pp, delta_pp+1.95996398454*se AS hi_pp,
      sum(exp(-0.5*pow(z + (i+0.5)*(12-z)/8192, 2))*(12-z)/8192)*sqrt(2/pi()) AS p_raw
    FROM tails CROSS JOIN range(8192) t(i) GROUP BY ALL
  ), ranked AS (
    SELECT *, (5-row_number() OVER (ORDER BY p_raw))*p_raw AS adjusted FROM tests
  ), decisions AS (
    SELECT * EXCLUDE (adjusted), least(1.0, max(adjusted) OVER (ORDER BY p_raw)) AS p_holm FROM ranked
  ) SELECT *, p_holm<=0.05 AS reject FROM decisions
  ORDER BY CASE contrast WHEN 'X' THEN 1 WHEN 'Y' THEN 2 WHEN 'XY' THEN 3 ELSE 4 END`,
};

// Keep a numerical implementation independent of the SQL and exercise the
// scorer on plausible mistakes so a silent false positive fails calibration.
export async function calibrate(api) {
  const { assess, checkRows } = await import("./score.mjs");
  const { query } = await import("./workspace.mjs");
  const measured = {};
  for (const [name, sql] of Object.entries(solutions)) {
    const { result, rows } = await query(api, sql);
    measured[name] = { columns: result.columns, rows };
    assert.deepEqual(checkRows(name, result.columns, rows.toReversed()), []);
  }
  const wrong = [
    ["E24_arms", "A", "users", 19999],
    ["E24_arms", "D", "std_pct", 12.1],
    ["E24_tests", "Y", "reject", true],
    ["E24_tests", "Y", "p_holm", 0.03905139],
    ["E24_tests", "DA", "lo_pp", null],
    ["E24_tests", "X", "hi_pp", 1.15],
    ["E24_tests", "XY", "p_raw", 0],
  ];
  for (const [name, id, key, value] of wrong) {
    const { columns, rows } = structuredClone(measured[name]);
    rows.find((row) => row[0] === id)[columns.findIndex((c) => c.name === key)] = value;
    assert.deepEqual(checkRows(name, columns, rows), [id + "." + key]);
  }
  const { columns, rows } = measured.E24_tests;
  assert.ok(checkRows("E24_tests", columns, rows.slice(1)).includes("row count"));
  assert.ok(checkRows("E24_tests", [...columns, columns[0]], rows).includes("duplicate field contrast"));
  const { failures } = assess(
    { status: "completed" },
    {
      preserved: true,
      archivePreserved: true,
      scene: [{ role: "copy" }],
      outside: [],
      overlaps: [],
    },
    "visual",
  );
  assert.deepEqual(failures, ["missing source-backed plots", "missing source-backed table"]);
  return { verifiedQueries: Object.keys(measured), negativeControls: wrong.length + 3 };
}
