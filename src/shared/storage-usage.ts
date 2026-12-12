export interface StorageGroup {
  bytes: number;
  count: number;
}

export const storageActions = [
  "temporary",
  "duckdb",
  "metadata",
  "compact",
] as const;
export type StorageAction = (typeof storageActions)[number];

export interface StorageUsage {
  /** Opaque per-action revisions. The server rechecks the affected set on confirmation. */
  cleanup: Record<StorageAction, string>;
  compact: { walBytes: number; scratchBytes: number; estimatedSavings: number };
  /** File lengths. Only these groups contribute to the total. */
  disk: {
    project: StorageGroup;
    database: number;
    auxiliary: number;
    cache: number;
  };
  partial: boolean;
  /** Logical SQL result sizes, counted against RESULT_QUOTA_BYTES. */
  snapshots: {
    quotaBytes: number;
    pinned: StorageGroup;
    active: StorageGroup;
    temporary: StorageGroup;
  };
  /** Selected payloads and reusable pages within SQLite. */
  database: {
    images: number;
    messages: number;
    documents: number;
    history: number;
    metadata: number;
    reusable: number;
  };
}
