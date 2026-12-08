import type { Database } from "./db.js";

export const metadataCacheSchema = `
  CREATE TABLE IF NOT EXISTS connection_metadata_pages (
    connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
    page_key TEXT NOT NULL,
    saved_at INTEGER NOT NULL,
    payload TEXT NOT NULL,
    PRIMARY KEY(connection_id, page_key)
  ) WITHOUT ROWID;
`;

const lifetime = 7 * 24 * 60 * 60 * 1000;

// Include keys in the budget so empty and exact-name pages also have a cost.
const defaultBudget = 128 * 1024 * 1024;
const pageBytes =
  "octet_length(connection_id) + octet_length(page_key) + octet_length(payload) + 32";

export function createMetadataCache(db: Database, budget = defaultBudget) {
  const versions = new Map<string, symbol>();
  const lookup = db.sqlite.prepare(
    "SELECT payload FROM connection_metadata_pages WHERE connection_id=? AND page_key=? AND saved_at>=?",
  );
  const save = db.sqlite.prepare(
    "INSERT OR REPLACE INTO connection_metadata_pages(connection_id,page_key,saved_at,payload) VALUES(?,?,?,?)",
  );
  const clear = db.sqlite.prepare(
    "DELETE FROM connection_metadata_pages WHERE connection_id=?",
  );
  // These additions also work with existing cache tables. SQLite can obtain
  // octet_length from stored lengths without loading the complete JSON pages.
  db.sqlite.exec(`
    CREATE INDEX IF NOT EXISTS metadata_page_age ON connection_metadata_pages(saved_at);
    CREATE TRIGGER IF NOT EXISTS clear_connection_metadata AFTER UPDATE ON connections
    BEGIN
      DELETE FROM connection_metadata_pages WHERE connection_id=NEW.id;
    END;
  `);
  const expire = db.sqlite.prepare(
    "DELETE FROM connection_metadata_pages WHERE saved_at<?",
  );
  const total = db.sqlite.prepare(
    `SELECT SUM(${pageBytes}) AS bytes FROM connection_metadata_pages`,
  );
  const trim = db.sqlite.prepare(`
    DELETE FROM connection_metadata_pages WHERE (connection_id, page_key) IN (
      SELECT connection_id, page_key FROM (
        SELECT connection_id, page_key, SUM(${pageBytes}) OVER (
          ORDER BY saved_at DESC, connection_id, page_key ROWS UNBOUNDED PRECEDING
        ) AS used FROM connection_metadata_pages
      ) WHERE used > ?
    )
  `);
  let estimatedBytes = 0;
  function prune() {
    expire.run(Date.now() - lifetime);
    estimatedBytes = Number(total.get()?.bytes);
    if (estimatedBytes > budget) {
      // Make room for a batch to avoid sorting the cache on each new page.
      trim.run(Math.floor(budget * 0.875));
      estimatedBytes = Number(total.get()?.bytes);
    }
  }
  prune();
  return {
    prune,
    connectionChanged(id: string) {
      // The update trigger and the delete cascade clear persisted pages in the
      // same transaction as the credentials. Retire concurrent readers too.
      versions.set(id, Symbol());
    },
    reader(id: string) {
      // An in-flight query from before a connection edit or refresh must never
      // repopulate invalidated pages. Pending readers keep their own generation.
      const version = versions.get(id);
      return {
        async read<T>(key: string, fetch: () => Promise<T>): Promise<T> {
          const ensureCurrent = () => {
            if (versions.get(id) !== version)
              throw Object.assign(
                new Error("Источник обновился. Повторите загрузку."),
                { statusCode: 409 },
              );
          };
          ensureCurrent();
          const row = lookup.get(id, key, Date.now() - lifetime);
          if (row) return JSON.parse(row.payload as string) as T;
          const page = await fetch();
          ensureCurrent();
          const payload = JSON.stringify(page);
          const bytes =
            Buffer.byteLength(payload) +
            Buffer.byteLength(key) +
            Buffer.byteLength(id) +
            32;
          if (bytes <= 4 * 1024 * 1024) {
            save.run(id, key, Date.now(), payload);
            estimatedBytes += bytes;
            if (estimatedBytes > budget) prune();
          }
          return page;
        },
      };
    },
    invalidate(id: string) {
      versions.set(id, Symbol());
      clear.run(id);
    },
  };
}

export type MetadataCache = ReturnType<typeof createMetadataCache>;
