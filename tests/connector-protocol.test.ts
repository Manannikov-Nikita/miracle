import { expect, it } from "vitest";
import { parseEngineJson, validateNextUri } from "../src/server/connectors.js";
it("preserves integer and decimal precision from engine JSON", () => {
  const x = parseEngineJson(
    '{"data":[[9007199254740993,1.234567890123456789,42,0.1]]}',
  );
  expect(x.data[0]).toEqual([
    "9007199254740993",
    "1.234567890123456789",
    42,
    0.1,
  ]);
});
it("pins Trino continuation and cancellation to the configured origin", () => {
  expect(
    validateNextUri(
      "http://localhost:8080/v1/statement/x",
      "http://localhost:8080",
    ),
  ).toBe("http://localhost:8080/v1/statement/x");
  expect(() =>
    validateNextUri("http://evil.test/x", "http://localhost:8080"),
  ).toThrow();
  expect(() =>
    validateNextUri(
      "http://user:pass@localhost:8080/x",
      "http://localhost:8080",
    ),
  ).toThrow();
});
import { createServer, type Server } from "node:http";
import { executeEngine } from "../src/server/connectors.js";
async function serve(server: Server) {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("No fixture port");
  return "http://127.0.0.1:" + address.port;
}
async function stop(server: Server) {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
}
it("pins ClickHouse requests to the configured path and checks stored options before connecting", async () => {
  const paths: string[] = [];
  const server = createServer((req, res) => {
    paths.push(req.url!);
    res.end('["n"]\n["Int64"]\n[1]\n');
  });
  const url = (await serve(server)) + "/proxy/ch/";
  const run = (endpoint: string, requestTimeoutMs = 1000) => executeEngine(
    { engine: "clickhouse", name: "test", url: endpoint, username: "test", password: "", clickhouse: { requestTimeoutMs } },
    { connectionId: "test", sql: "SELECT 1", database: "a & b" }, "test",
    { timeoutMs: 2000, maxRows: 10, maxBytes: 10000 }, AbortSignal.timeout(3000), () => {},
  );
  try {
    expect((await run(url)).rows).toEqual([[1]]);
    const sent = new URL(paths[0], url);
    expect(sent.pathname).toBe("/proxy/ch/");
    expect(sent.searchParams.get("database")).toBe("a & b");
    for (const invalid of [url + "?query=x", url + "#fragment", url.replace("://", "://user@")])
      await expect(run(invalid)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    for (const timeout of [0, -1, 1000.5, 600001, NaN, Infinity])
      await expect(run(url, timeout)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(paths).toHaveLength(1);
  } finally {
    await stop(server);
  }
});

it.each(["initial", "continuation", "cancel"] as const)(
  "rejects cross-origin Trino %s redirects without forwarding identity",
  async (stage) => {
    let reached = 0;
    const foreign = createServer((_req, res) => {
      reached++;
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          columns: [{ name: "leak", type: "varchar" }],
          data: [["unexpected"]],
        }),
      );
    });
    const target = await serve(foreign);
    let origin = "";
    const coordinator = createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      const redirect =
        stage === "initial" ||
        (stage === "continuation" && req.url === "/v1/statement/valid") ||
        (stage === "cancel" && req.method === "DELETE");
      if (redirect) {
        res.writeHead(302, { Location: target + "/unexpected" });
        res.end();
      } else
        res.end(
          JSON.stringify(
            req.url === "/v1/statement"
              ? { nextUri: origin + "/v1/statement/valid" }
              : { columns: [{ name: "n", type: "bigint" }], data: [[1]] },
          ),
        );
    });
    origin = await serve(coordinator);
    let cancel: undefined | (() => Promise<void>);
    try {
      const run = executeEngine(
        {
          engine: "trino",
          name: "fixture",
          url: origin,
          username: "secret-identity",
          password: "",
        },
        { connectionId: "fixture", sql: "SELECT 1" },
        "fixture",
        { timeoutMs: 2000, maxRows: 10, maxBytes: 10000 },
        AbortSignal.timeout(2000),
        (fn) => {
          cancel = fn;
        },
      );
      if (stage === "cancel") {
        await run;
        expect(cancel).toBeTypeOf("function");
        await expect(cancel!()).rejects.toThrow();
      } else await expect(run).rejects.toThrow();
      expect(reached).toBe(0);
    } finally {
      await stop(coordinator);
      await stop(foreign);
    }
  },
);
it("sends a formatted Trino aggregate without the terminal editor delimiter and preserves its trailing comment", async () => {
  const sql = `SELECT\n  orderstatus,\n  count(*) AS orders\nFROM tpch.tiny.orders\nGROUP BY orderstatus\nORDER BY orderstatus; -- editor delimiter;\n`;
  let received = "";
  const server = createServer(async (req, res) => {
    for await (const part of req) received += part;
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        columns: [
          { name: "orderstatus", type: "varchar" },
          { name: "orders", type: "bigint" },
        ],
        data: [
          ["F", 1],
          ["O", 2],
          ["P", 3],
        ],
      }),
    );
  });
  const origin = await serve(server);
  try {
    const result = await executeEngine(
      {
        engine: "trino",
        name: "Trino fixture",
        url: origin,
        username: "miracle_reader",
        password: "",
        catalog: "tpch",
        schema: "tiny",
      },
      { connectionId: "fixture", sql },
      "fixture",
      { timeoutMs: 2000, maxRows: 20, maxBytes: 100000 },
      AbortSignal.timeout(2000),
      () => {},
    );
    expect(received).toBe(sql.replace("orderstatus; --", "orderstatus --"));
    expect(result.rows).toEqual([
      ["F", 1],
      ["O", 2],
      ["P", 3],
    ]);
  } finally {
    await stop(server);
  }
});
