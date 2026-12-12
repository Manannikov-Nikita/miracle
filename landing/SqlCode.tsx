import { memo } from "react";

// Only the short, predefined DuckDB examples are tokenized here. Loading
// Monaco and its workers just to play back a read-only query is unnecessary.
export const SqlCode = memo(function SqlCode({ code }: { code: string }) {
  const tokens = code.split(
    /(--.*|"[^"]*"?|'[^']*'?|\b(?:SELECT|FROM|FILTER|WHERE|BY|GROUP|AS|ORDER|DESC|ASC|LIMIT|AND|OVER|PARTITION|WITH|ON|JOIN|ROUND|MEDIAN|AVG|COUNT|SUM|MAX|MIN|apartments|\d+)\b)/gi,
  );
  return tokens.map((token, i) => {
    if (i % 2 === 0) return token;
    const color = /^--/.test(token)
      ? "#9198a3"
      : /^["']/.test(token)
        ? "#eec588"
        : /^\d/.test(token)
          ? "#ffaf8a"
          : /^apartments$/i.test(token)
            ? "#6cd9de"
            : /^(round|median|avg|count|sum|max|min)$/i.test(token)
              ? "#ce99fa"
              : "#86b6ff";
    return (
      <span key={i} style={{ color }}>
        {token}
      </span>
    );
  });
});
