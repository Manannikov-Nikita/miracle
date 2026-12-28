import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { JupyterProfile } from "../shared/jupyter.js";
import type { Database } from "./db.js";
import { sendSettingsJson } from "./json-response.js";
import type { JupyterService } from "./jupyter-service.js";
import { connectionFields, JupyterHostKeyChanged, JupyterHostKeyUnknown, normalizeJupyterConnection } from "./jupyter-ssh.js";
import { jupyterHostKeys } from "./jupyter-host-key.js";
import { hash, problem } from "./project-store.js";
import type { SecretBox } from "./secrets.js";

const prefix = "jupyter-profile:";
const input = connectionFields.extend({
  name: z.string().trim().min(1).max(120),
});
const savedProfile = input.extend({ profileScope: z.uuid().optional(), canonicalBaseUrl: z.literal(true).optional() });
type SavedProfile = z.infer<typeof savedProfile>;

// Existing clients connect with either an empty body or {}.
const connectInput = z.union([
  z.object({}).strict().transform(() => undefined),
  z.object({
    token: connectionFields.shape.token.unwrap().min(1),
    profileRevision: z.string().regex(/^[a-f0-9]{64}$/),
  }).strict(),
]).optional();
const staleProfile = () => problem(
  409,
  "Профиль Jupyter изменился или удалён. Проверьте адрес сервера и повторите подключение.",
  "JUPYTER_PROFILE_CHANGED",
);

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
  localWindow: (req: FastifyRequest) => boolean,
) {
  const root = "/api/jupyter/profiles";
  const item = root + "/:id";
  function decode(value: string): SavedProfile {
    const { canonicalBaseUrl, ...profile } = savedProfile.parse(JSON.parse(box.decrypt(value)));
    return normalizeJupyterConnection(profile, canonicalBaseUrl === true);
  }
  function stored(id: string, retry = false): string {
    const row = db.query("SELECT value FROM app_settings WHERE key=?1", [
      prefix + id,
    ]).rows[0];
    if (!row) throw retry ? staleProfile() : problem(404, "Подключение Jupyter не найдено.");
    return row.value;
  }
  const read = (id: string) => decode(stored(id));
  const hostKeys = jupyterHostKeys((id) => hash(stored(id)));
  function encryptProfile(profile: SavedProfile, profileScope: string) {
    return box.encrypt(JSON.stringify({ ...profile, canonicalBaseUrl: true, profileScope }));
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
    const value = encryptProfile(profile, profileScope ?? randomUUID());
    db.query(
      previous
        ? "UPDATE app_settings SET value=?2 WHERE key=?1"
        : "INSERT INTO app_settings(key,value) VALUES(?1,?2)",
      [prefix + id, value],
    );
    hostKeys.forget(id);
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
    hostKeys.forget(id);
    return { ok: true };
  });
  app.post(item + "/connect", async (req, reply) => {
    const profileId = idOf(req);
    const parsed = connectInput.safeParse(req.body);
    if (!parsed.success) throw problem(400, "Проверьте токен Jupyter и версию профиля подключения.");
    const retry = parsed.data;
    const saved = stored(profileId, !!retry);
    if (retry && retry.profileRevision !== hash(saved)) throw staleProfile();
    hostKeys.forget(profileId);
    const profile = decode(saved);
    const { name: _, profileScope, ...connection } = profile;
    const scope = retry && retry.token !== profile.token ? randomUUID() : profileScope ?? profileId;
    if (retry) connection.token = retry.token;
    let connected;
    try {
      connected = await runtime.connect(connection, scope);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "JUPYTER_API_ACCESS_DENIED") {
        if (stored(profileId, true) !== saved) throw staleProfile();
        return sendSettingsJson(reply.code(422), {
          error: error.message, code: error.code,
          tokenRetry: { revision: hash(saved), profile: publicProfile(profileId, profile) },
        });
      }
      if (!(error instanceof JupyterHostKeyChanged || error instanceof JupyterHostKeyUnknown) || !error.entry ||
          connection.transport === "direct" || !req.sessionId || !localWindow(req) ||
          stored(profileId) !== saved) throw error;
      const hostKey = hostKeys.remember(profileId, req.sessionId, hash(saved), connection, error.entry);
      return reply.code(error.statusCode).send({ error: error.message, code: error.code, hostKey });
    }
    if (retry) {
      try {
        // Never overwrite an edit made while the server was checking the candidate.
        const value = encryptProfile({ ...profile, token: retry.token }, scope);
        const result = db.query("UPDATE app_settings SET value=?2 WHERE key=?1 AND value=?3", [
          prefix + profileId, value, saved,
        ]);
        if (result.rowCount !== 1) throw staleProfile();
        hostKeys.forget(profileId);
      } catch (error) {
        await runtime.disconnect(connected.id);
        throw error;
      }
    }
    return connected;
  });
  for (const step of ["preview", "confirm"]) {
    app.post(item + "/host-key/" + step, { config: { rateLimit: { max: 30 } } }, async (req) => {
      const id = idOf(req);
      if (!req.sessionId || !localWindow(req))
        throw problem(403, "Сохранить ключ SSH можно только из окна текущего проекта Miracle.");
      return hostKeys.run(id, req.sessionId, req.body, step === "confirm");
    });
  }
}
