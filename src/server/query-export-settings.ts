import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  DEFAULT_QUERY_EXPORT_SETTINGS,
  type QueryExportSettings,
} from "../shared/query-exports.js";
import type { Database } from "./db.js";

const settingsSchema = z.strictObject({
  maxRows: z.number().int().positive(),
  maxBytes: z.number().int().positive(),
});

export function getQueryExportSettings(db: Database): QueryExportSettings {
  const record = db.query(
    "SELECT value FROM app_settings WHERE key='query_export_limits'",
  ).rows[0];
  return record
    ? settingsSchema.parse(JSON.parse(record.value))
    : { ...DEFAULT_QUERY_EXPORT_SETTINGS };
}

export function registerQueryExportSettings(
  app: FastifyInstance,
  db: Database,
) {
  app.get("/api/settings/query-exports", async () =>
    getQueryExportSettings(db),
  );
  app.put("/api/settings/query-exports", async (request) => {
    const settings = settingsSchema.parse(request.body);
    db.query(
      "INSERT INTO app_settings(key,value) VALUES('query_export_limits',?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      [settings],
    );
    return settings;
  });
}
