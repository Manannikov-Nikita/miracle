import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import dns from "node:dns";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { createGunzip, gzipSync } from "node:zlib";
import type { Readable } from "node:stream";
import type { EngineConnection } from "./connectors.js";
import { parseSqlEndpoint, sqlSocketOptions } from "./tlsTrust.js";
import {
  CONNECTION_ERROR_MAX_BYTES,
  CONNECTION_ERROR_TOO_LARGE,
  ConnectionDiagnosticError,
  connectionHttpError,
  connectionTransportError,
} from "./connectionErrors.js";

// Enforce the link-local boundary on the socket's actual address, including
// DNS answers and IPv4-mapped IPv6. Local and private SQL servers are supported.
const blockList = new BlockList();
blockList.addSubnet("169.254.0.0", 16);
blockList.addSubnet("fe80::", 10, "ipv6");
function blocked(address: string) {
  return blockList.check(address, isIP(address) === 6 ? "ipv6" : "ipv4");
}
const invalidAddress = () => new ConnectionDiagnosticError(
  "Выберите адрес ClickHouse вне локального диапазона link-local.",
  "VALIDATION_ERROR",
);

// HTTPS sockets do not consistently inherit net.Socket's blockList. Return
// the approved DNS answers directly to the socket, with no second resolution.
const clickhouseLookup: LookupFunction = (host, options, done) => {
  dns.lookup(host, { ...options, all: true }, (error, records) => {
    if (error) return done(error, []);
    const allowed = records.filter(({ address }) => !blocked(address));
    if (!allowed.length) return done(invalidAddress(), []);
    if (options.all) done(null, allowed);
    else done(null, allowed[0].address, allowed[0].family);
  });
};

/** A request-scoped TLS configuration: never changes process trust or pools credentials. */
export async function clickhouseRequest(
  c: EngineConnection,
  params: URLSearchParams | undefined,
  sql: string,
  signal: AbortSignal,
): Promise<{ response: IncomingMessage; body: Readable }> {
  // Only the configured endpoint determines the destination. Per-query
  // settings can supply encoded parameters, never an alternate URL.
  const url = parseSqlEndpoint(c.url);
  const hostname = url.hostname.startsWith("[") ? url.hostname.slice(1, -1) : url.hostname;
  if (isIP(hostname) && blocked(hostname)) throw invalidAddress();
  const tls = c.clickhouse?.tls;
  const connect = sqlSocketOptions(url, tls?.caCert);
  const compression = c.clickhouse?.compression === true;
  const body = compression ? gzipSync(Buffer.from(sql)) : Buffer.from(sql);
  const request = url.protocol === "https:" ? httpsRequest : httpRequest;
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    const req = request(
      {
        protocol: url.protocol,
        hostname,
        port: url.port || undefined,
        path: url.pathname + (params?.size ? "?" + params.toString() : ""),
        lookup: clickhouseLookup,
        method: "POST",
        agent: false,
        signal,
        ...connect,
        ...(url.protocol === "https:"
          ? {
              ...(tls?.clientCert ? { cert: tls.clientCert } : {}),
              ...(tls?.clientKey ? { key: tls.clientKey } : {}),
            }
          : {}),
        headers: {
          ...(tls?.certificateAuth
            ? {
                "X-ClickHouse-SSL-Certificate-Auth": "on",
                "X-ClickHouse-User": c.username,
              }
            : {
                Authorization:
                  "Basic " +
                  Buffer.from(c.username + ":" + c.password).toString("base64"),
              }),
          "Content-Type": "text/plain; charset=utf-8",
          "Content-Length": body.byteLength,
          ...(compression
            ? { "Accept-Encoding": "gzip", "Content-Encoding": "gzip" }
            : {}),
        },
      },
      resolve,
    );
    req.on("error", (error) =>
      reject(error instanceof ConnectionDiagnosticError
        ? error : connectionTransportError("ClickHouse", error, signal)),
    );
    req.end(body);
  });
  // IncomingMessage abort/error must not escape unhandled while a decompressor owns the consumer.
  const encoding = response.headers["content-encoding"];
  let decoded: Readable = response;
  if (encoding === "gzip") {
    const gunzip = createGunzip();
    decoded = gunzip;
    response.on("error", (e) => gunzip.destroy(e));
    response.pipe(gunzip);
    decoded.once("close", () => response.destroy());
  } else if (encoding && encoding !== "identity") {
    response.destroy();
    throw new Error("Неподдерживаемое сжатие ответа ClickHouse");
  }
  if ((response.statusCode || 0) < 200 || (response.statusCode || 0) >= 300) {
    // Bound collection before decoding and never return transport/config diagnostics.
    const parts: Buffer[] = [];
    let bytes = 0;
    let truncated = false;
    let interrupted = false;
    try {
      for await (const chunk of decoded) {
        const part = Buffer.from(chunk);
        bytes += part.byteLength;
        if (bytes > CONNECTION_ERROR_MAX_BYTES) {
          truncated = true;
          break;
        }
        parts.push(part);
      }
    } catch {
      interrupted = true;
    } finally {
      decoded.destroy();
      response.destroy();
    }
    if (interrupted)
      throw connectionHttpError(
        c,
        response.statusCode || 0,
        "не удалось прочитать сообщение движка",
      );
    // A clipped response can contain only a prefix of a secret, which exact
    // redaction cannot recognize. Never expose any engine body in that case.
    if (truncated)
      throw connectionHttpError(
        c,
        response.statusCode || 0,
        CONNECTION_ERROR_TOO_LARGE,
      );
    throw connectionHttpError(
      c,
      response.statusCode || 0,
      Buffer.concat(parts).toString("utf8"),
    );
  }

  return { response, body: decoded };
}
