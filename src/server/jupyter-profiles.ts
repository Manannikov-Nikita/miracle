import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { JupyterProfile } from "../shared/jupyter.js";
import type { Database } from "./db.js";
import { sendSettingsJson } from "./json-response.js";
import type { JupyterService } from "./jupyter-service.js";
import { connectionFields, normalizeJupyterConnection } from "./jupyter-ssh.js";
import { problem } from "./project-store.js";
import type { SecretBox } from "./secrets.js";

const prefix = "jupyter-profile:";
const input = connectionFields.extend({
  name: z.string().trim().min(1).max(120),
});
const savedProfile = input.extend({ profileScope: z.uuid().optional(), canonicalBaseUrl: z.literal(true).optional() });
type SavedProfile = z.infer<typeof savedProfile>;

function publicProfile(
  id: string,
  { token, profileScope: _, ...fields }: SavedProfile,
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
  function decode(value: string): SavedProfile {
    const { canonicalBaseUrl, ...profile } = savedProfile.parse(JSON.parse(box.decrypt(value)));
    return normalizeJupyterConnection(profile, canonicalBaseUrl === true);
  }
  function read(id: string): SavedProfile {
    const row = db.query("SELECT value FROM app_settings WHERE key=?1", [
      prefix + id,
    ]).rows[0];
    if (!row) throw problem(404, "Подключение Jupyter не найдено.");
    return decode(row.value);
  }
  function save(profile: z.infer<typeof input>, id: string, previous?: SavedProfile) {
    const unchangedAddress = previous && previous.baseUrl === profile.baseUrl &&
      (previous.transport ?? "ssh") === (profile.transport ?? "ssh");
    profile = normalizeJupyterConnection(profile, unchangedAddress);
    let profileScope: string | undefined;
    if (previous) {
      const sameServer = (profile.transport ?? "ssh") === (previous.transport ?? "ssh") &&
        profile.sshHost === previous.sshHost &&
        profile.sshPort === previous.sshPort && profile.baseUrl === previous.baseUrl;
      if (previous.token && profile.token === undefined) {
        if (!sameServer)
          throw problem(400, "Для нового адреса введите токен или удалите сохранённый.");
        profile.token = previous.token;
      }
      if (sameServer && (profile.token ?? "") === (previous.token ?? ""))
        profileScope = previous.profileScope ?? id;
    }
    const value = box.encrypt(JSON.stringify({ ...profile, canonicalBaseUrl: true, profileScope: profileScope ?? randomUUID() }));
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
  app.get(root, async (req, reply) => {
    need(req);
    const profiles = db
      .query(
        "SELECT key,value FROM app_settings WHERE key GLOB ?1 ORDER BY rowid",
        [prefix + "*"],
      )
      .rows.map((row) =>
        publicProfile(
          row.key.slice(prefix.length),
          decode(row.value),
        ),
      );
    return sendSettingsJson(reply, profiles);
  });
  app.post(root, async (req, reply) => {
    need(req);
    return sendSettingsJson(reply, save(input.parse(req.body), randomUUID()));
  });
  app.put(item, async (req, reply) => {
    const id = idOf(req);
    return sendSettingsJson(reply, save(input.parse(req.body), id, read(id)));
  });
  app.delete(item, async (req) => {
    const id = idOf(req);
    db.query("DELETE FROM app_settings WHERE key=?1", [prefix + id]);
    return { ok: true };
  });
  app.post(item + "/connect", async (req) => {
    const profileId = idOf(req);
    const { name: _, profileScope, ...connection } = read(profileId);
    return runtime.connect(connection, profileScope ?? profileId);
  });
}
