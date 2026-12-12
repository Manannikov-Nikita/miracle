import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { buildApp } from "../src/server/app";

it.each([".miracle", "custom", "../external"])(
  "reports local files and SQLite results once, including a separate data directory (%s)",
  async (dataFolder) => {
    const root = mkdtempSync(join(tmpdir(), "miracle-usage-"));
    const projectRoot = join(root, "project");
    const dataDir = join(projectRoot, dataFolder);
    mkdirSync(projectRoot);
    const host = "127.0.0.1:5178";
    const app = await buildApp({
      projectRoot,
      dataDir,
      appOrigin: `http://${host}`,
      limits: { quotaBytes: 12345 },
      serveStatic: false,
    });
    try {
      const url = "/api/settings/storage";
      expect((await app.inject({ url, headers: { host } })).statusCode).toBe(
        401,
      );
      const session = await app.inject({
        url: "/api/session",
        headers: { host },
      });
      const headers = {
        host,
        cookie: String(session.headers["set-cookie"]).split(";")[0]!,
      };
      const report = async () => {
        const response = await app.inject({ url, headers });
        expect(response.statusCode, response.body).toBe(200);
        expect(response.headers["cache-control"]).toBe("no-store");
        expect(response.body).not.toContain("private");
        expect(response.body).not.toContain(root);
        return response.json();
      };
      const first = await report();
      expect(first.snapshots.temporary).toEqual({ count: 0, bytes: 0 });
      expect(first.snapshots.quotaBytes).toBe(12345);
      expect(first.disk.cache).toBe(0);
      mkdirSync(join(projectRoot, "sample"));
      writeFileSync(join(projectRoot, "sample", "private.txt"), "текст");
      mkdirSync(join(projectRoot, ".git"));
      writeFileSync(join(projectRoot, ".git", "ignored"), "hidden");
      writeFileSync(join(root, "outside"), "ignored");
      symlinkSync(join(root, "outside"), join(projectRoot, "link"));
      symlinkSync(root, join(projectRoot, "loop"));

      const { db } = app.miracle;
      db.sqlite.exec(`
        INSERT INTO result_sets(id,columns,row_count,byte_count,source,created_at)
          VALUES ('a','[]',1,120,'{"sql":"private"}','2020-01-01'),
                 ('b','[]',2,80,'{}','2020-01-01'),
                 ('c','[]',1,10,'{}','2020-01-01'),
                 ('d','[]',1,20,'{}','2020-01-01'),
                 ('e','[]',1,30,'{}','2020-01-01');
        INSERT INTO boards(id,name,document) VALUES ('board','private','{}');
        INSERT INTO board_result_refs VALUES ('board','a');
        INSERT INTO markdown_result_refs VALUES ('private.md','a'), ('private.md','b');
        INSERT INTO query_runs(id,status,source,result_set_id)
          VALUES ('a','running','{}','a'), ('c','paused','{}','c'),
                 ('d','completed','{}','d'), ('e','cancelling','{}','e');
        INSERT INTO board_images(id,mime_type,bytes) VALUES ('image','image/png',zeroblob(2456));
      `);
      const before = db.sqlite.prepare("SELECT total_changes()").get();
      const next = await report();
      expect(db.sqlite.prepare("SELECT total_changes()").get()).toEqual(before);
      expect(next.partial).toBe(false);
      expect(next.disk.project).toEqual({
        count: first.disk.project.count + 1,
        bytes: first.disk.project.bytes + Buffer.byteLength("текст"),
      });
      const fileSize = (name: string) => statSync(join(dataDir, name)).size;
      expect(next.disk.database).toBe(fileSize("miracle.sqlite"));
      expect(next.disk.auxiliary).toBe(
        readdirSync(dataDir)
          .filter(
            (name) =>
              name.startsWith("miracle.sqlite-") || name === "encryption.key",
          )
          .reduce((sum, name) => sum + fileSize(name), 0),
      );
      expect(next.database.images).toBe(2456);
      expect(next.database.history - first.database.history).toBe(8);
      expect(next.snapshots).toEqual({
        quotaBytes: 12345,
        pinned: { count: 2, bytes: 200 },
        active: { count: 2, bytes: 40 },
        temporary: { count: 1, bytes: 20 },
      });
    } finally {
      await app.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it("requires a fresh, explicit cleanup choice and keeps references, paused runs, history and files intact", async () => {
  const projectRoot = mkdtempSync(join(tmpdir(), "miracle-clean-"));
  const host = "127.0.0.1:5178";
  const app = await buildApp({
    projectRoot,
    dataDir: join(projectRoot, ".miracle"),
    appOrigin: "http://" + host,
    serveStatic: false,
  });
  try {
    const url = "/api/settings/storage";
    const session = await app.inject({
      url: "/api/session",
      headers: { host },
    });
    const headers = {
      host,
      cookie: String(session.headers["set-cookie"]).split(";")[0]!,
      "x-csrf-token": session.json().csrfToken,
    };
    const report = async () => (await app.inject({ url, headers })).json();
    const clean = (action: string, revision?: string) =>
      app.inject({
        url: url + "/cleanup",
        method: "POST",
        headers,
        payload: { action, revision },
      });
    const { db } = app.miracle;
    writeFileSync(join(projectRoot, "keep.md"), "keep");
    db.sqlite.exec(`
      INSERT INTO result_sets(id,columns,row_count,byte_count,source) VALUES
        ('doc','[]',1,5,'{}'),('board','[]',1,5,'{}'),('paused','[]',1,5,'{}'),
        ('old','[]',1,10,'{}'),('new','[]',1,10,'{}');
      INSERT INTO result_chunks VALUES ('new',0,json_array(hex(zeroblob(131072))));
      INSERT INTO boards(id,name,document) VALUES ('board','name','{}');
      INSERT INTO board_result_refs VALUES ('board','board');
      INSERT INTO markdown_result_refs VALUES ('keep.md','doc'),('keep.md','new');
      INSERT INTO query_runs(id,status,source,result_set_id) VALUES
        ('run','paused','{}','paused'),('done','completed','{}','new');
      INSERT INTO connections(id,name,engine,url,username,password_encrypted,database_name)
        VALUES ('test','test','sqlite','','','','');
      INSERT INTO connection_metadata_pages VALUES ('test','tables',1,'[]');
    `);
    const first = await report();
    expect((await clean("temporary")).statusCode).toBe(400);
    expect((await clean("pinned", first.cleanup.temporary)).statusCode).toBe(
      400,
    );
    expect(
      (
        await app.inject({
          url: url + "/cleanup",
          method: "POST",
          headers: { host, cookie: headers.cookie },
          payload: { action: "temporary", revision: first.cleanup.temporary },
        })
      ).statusCode,
    ).toBe(403);
    db.sqlite.exec(
      `UPDATE markdown_result_refs SET result_set_id='old' WHERE result_set_id='new'`,
    );
    const next = await report();
    expect(next.snapshots).toEqual(first.snapshots);
    expect((await clean("temporary", first.cleanup.temporary)).statusCode).toBe(
      409,
    );
    expect((await clean("temporary", next.cleanup.metadata)).statusCode).toBe(
      409,
    );
    expect(db.query("SELECT id FROM result_sets").rowCount).toBe(5);
    expect((await clean("temporary", next.cleanup.temporary)).statusCode).toBe(
      204,
    );
    const after = await report();
    expect(after.snapshots.temporary.count).toBe(0);
    expect(after.database.metadata).toBe(2);
    expect(after.database.reusable).toBeGreaterThan(200_000);
    expect((await clean("metadata", after.cleanup.metadata)).statusCode).toBe(
      204,
    );
    const beforeCompact = await report();
    expect(beforeCompact.database.metadata).toBe(0);
    expect(beforeCompact.compact.estimatedSavings).toBeGreaterThan(200_000);
    expect(beforeCompact.compact.estimatedSavings).toBeLessThan(
      beforeCompact.disk.database + beforeCompact.compact.walBytes,
    );
    const compact = await clean("compact", beforeCompact.cleanup.compact);
    expect(compact.statusCode, compact.body).toBe(204);
    const last = await report();
    expect(last.database.reusable).toBe(0);
    expect(last.compact.walBytes).toBe(0);
    expect(last.compact.estimatedSavings).toBe(0);
    expect(last.disk.database + last.disk.auxiliary).toBeLessThan(
      beforeCompact.disk.database + beforeCompact.disk.auxiliary,
    );
    expect(
      db
        .query("SELECT id FROM result_sets ORDER BY id")
        .rows.map((row) => row.id),
    ).toEqual(["board", "doc", "old", "paused"]);
    expect(db.query("SELECT 1 FROM result_chunks").rowCount).toBe(0);
    expect(db.query("SELECT 1 FROM query_runs").rowCount).toBe(2);
    expect(db.query("SELECT 1 FROM connections WHERE id='test'").rowCount).toBe(
      1,
    );
    expect(statSync(join(projectRoot, "keep.md")).size).toBe(4);
    expect(db.query("PRAGMA integrity_check").rows[0].integrity_check).toBe(
      "ok",
    );
  } finally {
    await app.close();
    rmSync(projectRoot, { recursive: true, force: true });
  }
});
