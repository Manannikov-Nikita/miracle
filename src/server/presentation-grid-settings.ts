import { presentationGridSchema } from "../shared/board-schema.js";
import { DEFAULT_PRESENTATION_GRID } from "../shared/presentation.js";
import type { PresentationGrid } from "../shared/types.js";
import type { Database } from "./db.js";

export function getDefaultPresentationGrid(db: Database): PresentationGrid {
  const row = db.query("SELECT value FROM app_settings WHERE key='presentation_grid'").rows[0];
  return row ? presentationGridSchema.parse(JSON.parse(row.value)) : { ...DEFAULT_PRESENTATION_GRID };
}

export function saveDefaultPresentationGrid(db: Database, input: unknown): PresentationGrid {
  const grid = presentationGridSchema.parse(input);
  db.query(
    "INSERT INTO app_settings(key,value) VALUES('presentation_grid',?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    [grid],
  );
  return grid;
}
