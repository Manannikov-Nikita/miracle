import type { Connection } from "./types.js";

type Recipient = Pick<Connection, "engine" | "url" | "username">;

/** Preserve an already saved path, including any significant trailing slash. */
export function normalizedSqlUrl(url: URL, savedUrl?: string): string {
  return url.href === savedUrl ? savedUrl : url.href.replace(/\/$/, "");
}

function recipientUrl(input: string, savedUrl?: string): string | undefined {
  const url = new URL(input);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    return undefined;
  return new URL(normalizedSqlUrl(url, savedUrl)).href;
}

export function sameSqlPasswordRecipient(
  previous: Recipient,
  next: Recipient,
  savedUrl?: string,
): boolean {
  if (previous.engine !== next.engine || previous.username !== next.username)
    return false;
  try {
    const endpoint = recipientUrl(previous.url, savedUrl);
    return (
      endpoint !== undefined && endpoint === recipientUrl(next.url, savedUrl)
    );
  } catch {
    return false;
  }
}
