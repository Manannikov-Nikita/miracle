// The grader knows stratum counts, never the agent. It does not parse the
// agent's SQL or run it to compute the target values.
export const strata = [
  ["A", "web", 6000, 480],
  ["A", "app", 14000, 3360],
  ["B", "web", 10000, 1180],
  ["B", "app", 10000, 2480],
  ["C", "web", 12000, 948],
  ["C", "app", 8000, 2112],
  ["D", "web", 16000, 1472],
  ["D", "app", 4000, 948],
];

const contrasts = {
  X: [-0.5, 0.5, -0.5, 0.5],
  Y: [-0.5, -0.5, 0.5, 0.5],
  XY: [1, -1, -1, 1],
  DA: [-1, 0, 0, 1],
};

// Integrate both tails directly. No dependence on a DuckDB extension,
// and no cancellation for small p. This is only used for four z-tests.
function pValue(z) {
  const x = Math.abs(z);
  if (x >= 12) return 0;
  const h = (12 - x) / 4096;
  let s = 0;
  for (let i = 0; i <= 4096; i++) {
    const weight = i === 0 || i === 4096 ? 1 : i % 2 ? 4 : 2;
    s += weight * Math.exp(-0.5 * (x + i * h) ** 2);
  }
  return Math.min(1, (2 * h * s) / (3 * Math.sqrt(2 * Math.PI)));
}

export function reference(counts = strata) {
  const arms = ["A", "B", "C", "D"].map((arm) => {
    let n = 0,
      converted = 0,
      rate = 0,
      variance = 0;
    for (const [a, platform, users, payers] of counts) {
      if (a !== arm) continue;
      const weight = platform === "web" ? 0.6 : 0.4;
      const p = payers / users;
      n += users;
      converted += payers;
      rate += weight * p;
      variance += (weight ** 2 * p * (1 - p)) / users;
    }
    return { arm, n, converted, crude: converted / n, rate, variance };
  });
  const results = Object.entries(contrasts).map(([id, weights]) => {
    const estimate = 100 * arms.reduce((s, arm, i) => s + arm.rate * weights[i], 0);
    const se = 100 * Math.sqrt(arms.reduce((s, arm, i) => s + arm.variance * weights[i] ** 2, 0));
    const margin = 1.959963984540054 * se;
    return { id, estimate, lo: estimate - margin, hi: estimate + margin, se, p: pValue(estimate / se) };
  });
  let max = 0;
  for (const [i, row] of [...results].sort((a, b) => a.p - b.p).entries()) {
    max = Math.min(1, Math.max(max, (results.length - i) * row.p));
    row.holm = max;
    row.reject = max <= 0.05;
  }
  return {
    arms,
    results,
    total: arms.reduce((n, a) => n + a.n, 0),
    converted: arms.reduce((n, a) => n + a.converted, 0),
  };
}
