import { expect, it } from "vitest";
import { executeEngine, validateConnectionUrl } from "../src/server/connectors";
import { sqlSocketOptions } from "../src/server/tlsTrust";

it.each(["192.0.2.1", "db.example", "127.0.0.1.example", "0.0.0.0", "[::]"])(
  "requires HTTPS for new SQL connections to %s",
  (host) => {
    expect(() => validateConnectionUrl(`http://${host}/`)).toThrow(/HTTPS/);
    expect(validateConnectionUrl(`https://${host}/`)).toBe(`https://${host}`);
  },
);
it.each(["127.0.0.1", "[::1]", "localhost"])(
  "allows a local connection to %s",
  (host) => {
    expect(validateConnectionUrl(`http://${host}/`)).toBe(`http://${host}`);
  },
);
it("resolves plaintext localhost connections only to loopback addresses", () => {
  const options = sqlSocketOptions(new URL("http://localhost"));
  expect("lookup" in options).toBe(true);
  if ("lookup" in options)
    options.lookup!("localhost", { all: true }, (error, addresses) => {
      expect(error).toBeNull();
      expect(addresses).toEqual([
        { address: "127.0.0.1", family: 4 },
        { address: "::1", family: 6 },
      ]);
    });
});
it.each(["clickhouse", "trino"] as const)(
  "blocks an existing remote HTTP %s profile before executing a query",
  async (engine) => {
    await expect(
      executeEngine(
        {
          engine,
          name: "Old profile",
          url: "http://db.example.invalid",
          username: "test",
          password: "",
        },
        { connectionId: "test", sql: "SELECT 1" },
        "test",
        { timeoutMs: 1000, maxRows: 10, maxBytes: 1000 },
        AbortSignal.timeout(1000),
        () => {},
      ),
    ).rejects.toThrow(/HTTPS/);
  },
);
