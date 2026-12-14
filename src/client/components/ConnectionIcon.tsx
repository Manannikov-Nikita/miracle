import type { Engine } from "../../shared/types";

type ConnectionType = Engine | "jupyter";

export const connectionTypeNames: Record<ConnectionType, string> = {
  clickhouse: "ClickHouse",
  trino: "Trino",
  jdbc: "JDBC",
  duckdb: "DuckDB",
  jupyter: "Jupyter",
};

export function ConnectionIcon({
  engine, size = 16, badge = false,
}: {
  engine: ConnectionType;
  size?: number;
  badge?: boolean;
}) {
  return (
    <svg
      className={badge ? "connection-icon engine-logo" : "connection-icon"}
      viewBox="0 0 24 24"
      width={size}
      height={size}
      aria-hidden="true"
      focusable="false"
    >
      <use href={`${import.meta.env?.BASE_URL ?? "/"}connection-engines.svg#${engine}`} />
    </svg>
  );
}
