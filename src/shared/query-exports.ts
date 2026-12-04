export interface QueryExportSettings {
  maxRows: number;
  maxBytes: number;
}

export const DEFAULT_QUERY_EXPORT_SETTINGS: Readonly<QueryExportSettings> = {
  maxRows: 1_000_000,
  maxBytes: 512 * 1024 * 1024,
};
