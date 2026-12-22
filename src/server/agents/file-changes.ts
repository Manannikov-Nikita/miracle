import { z } from "zod";
import { readProjectFile } from "../project-files.js";
import type { ProjectStore } from "../project-store.js";

const prefix = "agent-write:";
const revision = z
  .string()
  .regex(/^[0-9a-f]{64}$/)
  .nullable();
const record = z.strictObject({
  chatId: z.uuid(),
  before: revision,
  after: revision,
});

function parse(value: unknown) {
  try {
    if (typeof value === "string")
      return record.safeParse(JSON.parse(value)).data;
  } catch {
    /* Missing or malformed history cannot establish ownership. */
  }
}

type Claim = { turnId: string; chatId: string; before: string | null };

/**
 * A lock is permission, not evidence that the holder wrote anything. Only a
 * successful Miracle save records a pair of revisions. Never infer authorship
 * from a directory diff or from changes noticed when a turn ends.
 */
export class AgentFileChanges {
  private readonly pending = new Map<string, Claim>();
  constructor(private readonly store: ProjectStore) {}

  private fingerprint(path: string) {
    try {
      return readProjectFile(this.store.context, path).revision;
    } catch (error) {
      // Only a genuinely missing file can represent a creation or deletion.
      if ((error as { code?: string }).code === "FILE_NOT_FOUND") return null;
      return undefined;
    }
  }

  // The document writer already verifies the previous bytes and hashes the
  // exact UTF-8 payload it installs atomically. Other writes need a disk read.
  begin(turnId: string, chatId: string, path: string, initial?: string | null) {
    const before = initial === undefined ? this.fingerprint(path) : initial;
    if (before === undefined) this.pending.delete(path);
    else this.pending.set(path, { turnId, chatId, before });
  }

  written(turnId: string, path: string, updated?: string | null) {
    const claim = this.pending.get(path);
    if (!claim || claim.turnId !== turnId) return;
    const after = updated === undefined ? this.fingerprint(path) : updated;
    if (after === undefined || after === claim.before) return;
    const key = prefix + path;
    const db = this.store.db;
    const previous = parse(
      db.query("SELECT value FROM app_settings WHERE key=?1", [key]).rows[0]
        ?.value,
    );
    const before =
      previous?.chatId === claim.chatId && previous.after === claim.before
        ? previous.before
        : claim.before;
    if (before === after) {
      db.query("DELETE FROM app_settings WHERE key=?1", [key]);
    } else {
      db.query(
        "INSERT INTO app_settings(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        [key, JSON.stringify({ chatId: claim.chatId, before, after })],
      );
    }
    claim.before = after;
  }

  clear(paths: string[]) {
    this.store.atomic(() => {
      for (const path of paths)
        this.store.db.query("DELETE FROM app_settings WHERE key=?1", [
          prefix + path,
        ]);
    });
  }

  end(turnId?: string) {
    if (!turnId) return this.pending.clear();
    for (const [path, claim] of this.pending)
      if (claim.turnId === turnId) this.pending.delete(path);
  }

  list() {
    const rows = this.store.db.query(
      "SELECT key,value FROM app_settings WHERE key GLOB 'agent-write:*'",
    ).rows;
    if (!rows.length) return [];
    const chats = new Map<string, string>(
      this.store.db
        .query("SELECT id,title FROM agent_chats")
        .rows.map((r) => [r.id, r.title]),
    );
    return rows.flatMap((row) => {
      const item = parse(row.value);
      if (!item || !chats.has(item.chatId)) return [];
      return [
        {
          path: String(row.key).slice(prefix.length),
          title: chats.get(item.chatId)!,
          ...item,
        },
      ];
    });
  }
}
