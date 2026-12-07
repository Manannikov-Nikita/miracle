import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  DEFAULT_QUERY_EXPORT_SETTINGS,
  type QueryExportSettings,
} from "../shared/query-exports.js";
import { ensureExportFolder } from "./project-files.js";
import { assertProjectGitIdle } from "./project-git.js";
import type { ProjectStore } from "./project-store.js";
import type { Database } from "./db.js";

const settingsSchema = z.strictObject({
  exportFolder: z.string().trim().min(1).max(4096).optional(),
  maxRows: z.number().int().positive(),
  maxBytes: z.number().int().positive(),
});

export function getQueryExportSettings(db: Database): QueryExportSettings {
  const record = db.query(
    "SELECT value FROM app_settings WHERE key='query_export_limits'",
  ).rows[0];
  return record
    ? {
        ...DEFAULT_QUERY_EXPORT_SETTINGS,
        ...settingsSchema.parse(JSON.parse(record.value)),
      }
    : { ...DEFAULT_QUERY_EXPORT_SETTINGS };
}

export function registerQueryExportSettings(
  app: FastifyInstance,
  store: ProjectStore,
) {
  const { db } = store;
  app.get("/api/settings/query-exports", async () =>
    getQueryExportSettings(db),
  );
  app.put("/api/settings/query-exports", async (request) => {
    const input = settingsSchema.parse(request.body);
    const previous = getQueryExportSettings(db);
    const settings = { ...previous, ...input };
    if (input.exportFolder !== undefined) {
      assertProjectGitIdle(store.context);
      settings.exportFolder = ensureExportFolder(
        store.context,
        input.exportFolder,
        (path) => store.work.checkProjectFileEntries([path], false),
      );
    }
    return store.atomic(() => {
      db.query(
        "INSERT INTO app_settings(key,value) VALUES('query_export_limits',?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        [settings],
      );
      if (settings.exportFolder !== previous.exportFolder)
        store.publish("duckdb.exports.changed", undefined, {
          exportFolder: settings.exportFolder,
        });
      return settings;
    });
  });
}
