import { createHash, randomUUID } from "node:crypto";
import { createReadStream, lstatSync } from "node:fs";
import { mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { JDBC_MAX_JAR_BYTES, JDBC_MAX_JARS } from "../../shared/jdbc.js";
import type { JdbcOptions } from "../../shared/types.js";
import { installRoot } from "../config.js";
import { ConnectionDiagnosticError } from "../connectionErrors.js";

// Drivers are executable, machine-local dependencies. Never resolve a project
// file, a URL or the client-supplied display name as part of the class path.
const directory = () => join(installRoot(), "jdbc-drivers");
const missing = () =>
  new ConnectionDiagnosticError(
    "JAR-файл JDBC отсутствует или изменился. Выберите драйвер заново.",
    "JDBC_DRIVER_MISSING",
  );

export function registerJdbcDrivers(
  app: FastifyInstance,
  need: (req: FastifyRequest) => void,
) {
  app.register(async (scope) => {
    scope.addContentTypeParser(
      "application/octet-stream",
      { parseAs: "buffer" },
      (_req, body, done) => done(null, body),
    );
    scope.post(
      "/api/jdbc/drivers",
      { bodyLimit: JDBC_MAX_JAR_BYTES, config: { rateLimit: { max: 2 * JDBC_MAX_JARS } } },
      async (req) => {
        need(req);
        const jar = req.body;
        // Check the ZIP signatures without extracting any entries.
        if (
          !Buffer.isBuffer(jar) ||
          jar.length < 22 ||
          jar.readUInt32LE(0) !== 0x04034b50 ||
          !jar.subarray(-65557).includes(Buffer.from([0x50, 0x4b, 5, 6]))
        )
          throw new ConnectionDiagnosticError(
            "Выберите неповреждённый JAR-файл.",
            "JDBC_INVALID_JAR",
          );
        const sha256 = createHash("sha256").update(jar).digest("hex");
        const root = directory();
        await mkdir(root, { recursive: true, mode: 0o700 });
        const tmp = join(root, randomUUID() + ".tmp");
        try {
          await writeFile(tmp, jar, { mode: 0o600, flag: "wx" });
          await rename(tmp, join(root, sha256 + ".jar"));
        } finally {
          await unlink(tmp).catch(() => {});
        }
        return { sha256 };
      },
    );
  });
}

export function jdbcFiles(options: JdbcOptions | undefined) {
  const root = directory();
  if (!options?.jars.length || root.includes(delimiter)) throw missing();
  return options.jars.map(({ sha256 }) => {
    if (!/^[a-f0-9]{64}$/.test(sha256)) throw missing();
    const file = join(root, sha256 + ".jar");
    let stat;
    try {
      stat = lstatSync(file);
    } catch {
      throw missing();
    }
    if (!stat.isFile() || stat.size > JDBC_MAX_JAR_BYTES) throw missing();
    return { file, sha256 };
  });
}

export async function jdbcClassPath(
  options: JdbcOptions | undefined,
  signal: AbortSignal,
) {
  const files = jdbcFiles(options);
  for (const { file, sha256 } of files) {
    try {
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(file, { signal }))
        hash.update(chunk);
      if (hash.digest("hex") !== sha256) throw missing();
    } catch {
      signal.throwIfAborted();
      throw missing();
    }
  }
  return files.map(({ file }) => file).join(delimiter);
}
