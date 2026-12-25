import { X509Certificate } from "node:crypto";

const begin = "-----BEGIN CERTIFICATE-----";
const end = "-----END CERTIFICATE-----";

/** Validate every PEM block, returning the leaf for optional key verification. */
export function parseCertificateChain(pem: string): X509Certificate {
  // Split once on the closing marker. Repeated, unterminated headers must
  // never cause rescans of the remaining input.
  const blocks = pem.split(end);
  if (blocks.pop()?.trim()) throw new Error("Invalid PEM certificate chain");
  let first: X509Certificate | undefined;
  for (const block of blocks) {
    const body = block.trimStart();
    if (!body.startsWith(begin) || body.includes(begin, begin.length))
      throw new Error("Invalid PEM certificate boundary");
    const certificate = new X509Certificate(body + end);
    first ??= certificate;
  }
  if (!first) throw new Error("Empty PEM certificate chain");
  return first;
}
