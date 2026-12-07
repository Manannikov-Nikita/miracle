import type { Connection } from "./types.js";

export const DEFAULT_EXPORT_FOLDER = "exports";

export function duckDBExportFolder(connections: readonly Connection[]) {
  return (
    connections.find((connection) => connection.engine === "duckdb")
      ?.exportFolder ?? DEFAULT_EXPORT_FOLDER
  );
}

export interface QueryExportSettings {
  exportFolder: string;
  maxRows: number;
  maxBytes: number;
}

export const DEFAULT_QUERY_EXPORT_SETTINGS: Readonly<QueryExportSettings> = {
  exportFolder: DEFAULT_EXPORT_FOLDER,
  maxRows: 1_000_000,
  maxBytes: 512 * 1024 * 1024,
};
