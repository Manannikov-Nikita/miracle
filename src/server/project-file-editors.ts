import { randomUUID } from "node:crypto";
import type { Database } from "./db.js";
import type { ProjectTextFile } from "../shared/project-files.js";

const prefix = "project-file-editor:";
type Binding = { id: string; identity: string };

/** The filesystem entry distinguishes a replacement from the original draft at the same path. */
export class ProjectFileEditors {
  constructor(private readonly db: Database) {}

  private binding(path: string): Binding | undefined {
    const row = this.db.query("SELECT value FROM app_settings WHERE key=?1", [
      prefix + path,
    ]).rows[0];
    return row && JSON.parse(row.value);
  }
  private put(path: string, value: Binding) {
    this.db.query(
      "INSERT INTO app_settings(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      [prefix + path, JSON.stringify(value)],
    );
  }
  open(
    file: ProjectTextFile,
    identity: string,
    previousIdentity?: string,
  ): ProjectTextFile {
    const previous = this.binding(file.path);
    if (previous?.identity === identity)
      return { ...file, editorId: previous.id };
    const id =
      previous && previous.identity === previousIdentity
        ? previous.id
        : randomUUID();
    this.put(file.path, { id, identity });
    return { ...file, editorId: id };
  }
  move(from: string, to?: string) {
    const source = prefix + from;
    this.db.transaction(() => {
      const entries = this.db.query(
        "SELECT key,value FROM app_settings WHERE key=?1 OR substr(key,1,length(?1)+1)=?1||'/'",
        [source],
      ).rows;
      for (const { key, value } of entries) {
        this.db.query("DELETE FROM app_settings WHERE key=?1", [key]);
        if (to) this.put(to + key.slice(source.length), JSON.parse(value));
      }
    });
  }
}
