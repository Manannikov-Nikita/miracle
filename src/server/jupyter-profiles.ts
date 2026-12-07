import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { JupyterProfile } from "../shared/jupyter.js";
import type { Database } from "./db.js";
import type { JupyterService } from "./jupyter-service.js";
import { connectionInput, jupyterBaseUrl } from "./jupyter-ssh.js";
import { problem } from "./project-store.js";
import type { SecretBox } from "./secrets.js";

const prefix = "jupyter-profile:";
const input = connectionInput.extend({
  name: z.string().trim().min(1).max(120),
});
type SavedProfile = z.infer<typeof input>;

function publicProfile(
  id: string,
  { token, ...fields }: SavedProfile,
): JupyterProfile {
  return { id, ...fields, hasToken: Boolean(token) };
}

export function registerJupyterProfiles(
  app: FastifyInstance,
  need: (req: FastifyRequest) => void,
  db: Database,
  box: SecretBox,
  runtime: JupyterService,
) {
  const root = "/api/jupyter/profiles";
  const item = root + "/:id";
  function read(id: string): SavedProfile {
    const row = db.query("SELECT value FROM app_settings WHERE key=?1", [
      prefix + id,
    ]).rows[0];
    if (!row) throw problem(404, "Подключение Jupyter не найдено.");
    return input.parse(JSON.parse(box.decrypt(row.value)));
  }
  function save(profile: SavedProfile, id: string, previous?: SavedProfile) {
    const url = jupyterBaseUrl(profile.baseUrl).href;
    if (previous?.token && profile.token === undefined) {
      let previousUrl: string | undefined;
      try {
        previousUrl = jupyterBaseUrl(previous.baseUrl).href;
      } catch {
        // A legacy remote HTTP address cannot be reused with its saved token.
      }
      if (
        profile.sshHost !== previous.sshHost ||
        profile.sshPort !== previous.sshPort ||
        url !== previousUrl
      )
        throw problem(
          400,
          "Для нового адреса введите токен или удалите сохранённый.",
        );
      profile.token = previous.token;
    }
    const value = box.encrypt(JSON.stringify(profile));
    db.query(
      previous
        ? "UPDATE app_settings SET value=?2 WHERE key=?1"
        : "INSERT INTO app_settings(key,value) VALUES(?1,?2)",
      [prefix + id, value],
    );
    return publicProfile(id, profile);
  }
  function idOf(req: FastifyRequest) {
    need(req);
    return z.object({ id: z.string().uuid() }).parse(req.params).id;
  }
  app.get(root, async (req) => {
    need(req);
    return db
      .query(
        "SELECT key,value FROM app_settings WHERE key GLOB ?1 ORDER BY rowid",
        [prefix + "*"],
      )
      .rows.map((row) =>
        publicProfile(
          row.key.slice(prefix.length),
          input.parse(JSON.parse(box.decrypt(row.value))),
        ),
      );
  });
  app.post(root, async (req) => {
    need(req);
    return save(input.parse(req.body), randomUUID());
  });
  app.put(item, async (req) => {
    const id = idOf(req);
    return save(input.parse(req.body), id, read(id));
  });
  app.delete(item, async (req) => {
    const id = idOf(req);
    db.query("DELETE FROM app_settings WHERE key=?1", [prefix + id]);
    return { ok: true };
  });
  app.post(item + "/connect", async (req) => {
    const { name: _, ...connection } = read(idOf(req));
    return runtime.connect(connection);
  });
}
