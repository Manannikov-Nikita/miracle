import { isIPv4, type LookupFunction } from "node:net";
import { ConnectionDiagnosticError } from "./connectionErrors.js";
import { getCACertificates } from "node:tls";

/** OS discovery honors Node's platform trust rules. Never import peer chains or
 * change process trust: a manually supplied CA applies only to its connection. */
export function connectionTlsOptions(caCert?: string | null) {
  return {
    ca: caCert || [
      ...new Set([
        ...getCACertificates("default"),
        ...getCACertificates("system"),
      ]),
    ],
    rejectUnauthorized: true,
  };
}

export function isLoopbackHostname(host: string) {
  return (
    host === "localhost" ||
    host === "[::1]" ||
    (isIPv4(host) && host.startsWith("127."))
  );
}

/** HTTP is only used within the machine. Stored profiles pass this guard again
 * at the transport, including metadata, cancellations and continuation pages. */
export function requireSecureSqlTransport(url: URL) {
  if (url.protocol === "https:") return;
  if (url.protocol === "http:" && isLoopbackHostname(url.hostname)) return;
  throw new ConnectionDiagnosticError(
    "Для удалённого SQL-сервера требуется HTTPS с проверкой сертификата. Укажите HTTPS-адрес в настройках подключения.",
    "VALIDATION_ERROR",
  );
}

export function parseSqlEndpoint(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ConnectionDiagnosticError(
      "Некорректный адрес сервера. Укажите полный URL с http:// или https://.",
      "VALIDATION_ERROR",
      "url: Invalid URL",
    );
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username || url.password || url.search || url.hash
  )
    throw new ConnectionDiagnosticError(
      "URL должен быть http(s), без пароля и параметров. Укажите логин и пароль в отдельных полях.",
      "VALIDATION_ERROR",
      "url: URL должен быть http(s), без пароля и параметров",
    );
  requireSecureSqlTransport(url);
  return url;
}

// Preserve Host and Trino continuation URLs, while keeping localhost off DNS.
export const loopbackLookup: LookupFunction = (_host, options, done) => {
  const ipv4 = { address: "127.0.0.1", family: 4 };
  const ipv6 = { address: "::1", family: 6 };
  const family = options.family;
  if (family === 4 || family === "IPv4")
    done(null, options.all ? [ipv4] : ipv4.address, 4);
  else if (family === 6 || family === "IPv6")
    done(null, options.all ? [ipv6] : ipv6.address, 6);
  else if (options.all) done(null, [ipv4, ipv6]);
  else done(null, ipv4.address, 4);
};

export function sqlSocketOptions(url: URL, caCert?: string | null) {
  requireSecureSqlTransport(url);
  if (url.protocol === "https:") return connectionTlsOptions(caCert);
  return url.hostname === "localhost" ? { lookup: loopbackLookup } : {};
}
