import { rootCertificates } from "node:tls";
import { expect, it, vi } from "vitest";
import { validateClickHouseConnection } from "../src/server/clickhouseOptions.js";
import { TrinoAuthManager } from "../src/server/trinoAuth.js";
import { validateTrinoConnection } from "../src/server/trinoOptions.js";

vi.mock("../src/server/trinoTransport.js", () => ({
  createTrinoTransport: () => ({
    request: async () => new Response("{}"),
    close: async () => {},
  }),
}));

const connection = {
  name: "fixture",
  username: "reader",
  url: "https://localhost",
  password: "fixture-only",
};

it.each(["clickhouse", "trino"] as const)(
  "checks every %s CA certificate and rejects broken PEM boundaries",
  (engine) => {
    const validate = (caCert: string) => {
      const options = { tls: { caCert } };
      if (engine === "trino") validateTrinoConnection({ ...connection, engine, trino: options });
      else validateClickHouseConnection({ ...connection, engine, clickhouse: options });
    };
    const [first, second] = rootCertificates;
    expect(() => validate(` \n${first}\r\n\t${second}\n`)).not.toThrow();
    const begin = "-----BEGIN CERTIFICATE-----\n";
    for (const invalid of [
      begin.repeat(4000),
      first + "\n" + begin,
      first + "\n" + begin + "invalid\n-----END CERTIFICATE-----",
      first + "\nother\n" + second,
      first + "\n-----END CERTIFICATE-----",
      " \n\t ",
    ]) {
      expect(() => validate(invalid)).toThrow("PEM");
    }
  },
);

it("keeps Trino session fingerprints private to one manager and bound to the credentials", async () => {
  const c = { ...connection, engine: "trino" as const, trino: { externalAuthentication: true } };
  const a = new TrinoAuthManager();
  const b = new TrinoAuthManager();
  try {
    const one = await a.start(c);
    const two = await b.start(c);
    const session = a["sessions"].get(one.id)!;
    expect(session.fingerprint).not.toBe(b["sessions"].get(two.id)!.fingerprint);
    expect(session.connection.password).toBe("");
    expect(a.changed(c, { ...c, name: "renamed" })).toBe(false);
    await expect(a.sessionContext({ ...c }, one.id)).resolves.toBeDefined();
    for (const patch of [{ password: "changed" }, { schema: "changed" }]) {
      expect(a.changed(c, { ...c, ...patch })).toBe(true);
      await expect(a.sessionContext({ ...c, ...patch }, one.id)).rejects.toThrow();
    }
  } finally {
    a.close();
    b.close();
  }
});
