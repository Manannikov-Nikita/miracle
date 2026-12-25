import { beforeEach, expect, it, vi } from "vitest";
import type { LookupAddress } from "node:dns";
import type { LookupFunction } from "node:net";
import { clickhouseRequest } from "../src/server/clickhouseTransport";

// Inspect the exact lookup passed to HTTPS without opening a socket or using DNS.
const transport = vi.hoisted(() => ({
  request: vi.fn((_options: { lookup: LookupFunction }) => {
    throw new Error("transport boundary");
  }),
  lookup: vi.fn(),
}));
vi.mock("node:https", () => ({ request: transport.request }));
vi.mock("node:dns", () => ({ default: { lookup: transport.lookup } }));
beforeEach(() => vi.clearAllMocks());

function request(host: string) {
  return clickhouseRequest(
    { engine: "clickhouse", name: "test", username: "test", password: "", url: `https://${host}/` },
    undefined, "SELECT 1", new AbortController().signal,
  );
}

it.each(["169.254.1.1", "[::ffff:169.254.1.1]", "[fe80::1]"])(
  "rejects a link-local ClickHouse address %s before the request",
  async (host) => {
    await expect(request(host)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(transport.request).not.toHaveBeenCalled();
  },
);

it.each([true, false])("connects using only checked DNS answers (all=%s)", async (all) => {
  await expect(request("db.example")).rejects.toThrow("transport boundary");
  const { lookup } = transport.request.mock.calls[0][0];
  const check = (records: LookupAddress[]) => {
    transport.lookup.mockImplementationOnce((_host, _options, done) => done(null, records));
    const done = vi.fn();
    lookup("db.example", { all }, done);
    return done;
  };
  const denied = [{ address: "fe80::1", family: 6 }, { address: "169.254.1.1", family: 4 }];
  const local = { address: "127.0.0.1", family: 4 };
  const privateDb = { address: "10.1.2.3", family: 4 };
  expect(check(denied)).toHaveBeenCalledWith(expect.objectContaining({ code: "VALIDATION_ERROR" }), []);
  const mixed = check([...denied, local, privateDb]);
  if (all) expect(mixed).toHaveBeenCalledWith(null, [local, privateDb]);
  else expect(mixed).toHaveBeenCalledWith(null, local.address, local.family);
  expect(transport.lookup).toHaveBeenCalledTimes(2);
});
