import { createHash, createHmac, randomBytes } from "node:crypto";
import { constants, linkSync, lstatSync, mkdirSync, renameSync, unlinkSync, type BigIntStats } from "node:fs";
import { open } from "node:fs/promises";
import { dirname } from "node:path";
import { problem } from "./project-store.js";

const limit = 1024 * 1024;
const unsafe = () => problem(
  422,
  "Не удалось безопасно сохранить ключ SSH-сервера. Сверьте отпечаток по независимому каналу и проверьте known_hosts вручную.",
);
const changed = () => problem(
  409,
  "Не удалось подтвердить, что known_hosts остался без изменений. Проверьте файл и повторите подключение.",
);

function decodeKey(encoded: string) {
  if (!encoded || encoded.length > 16_384) throw unsafe();
  const blob = Buffer.from(encoded, "base64");
  if (blob.toString("base64") !== encoded) throw unsafe();
  return blob;
}

export function sshFingerprint(keyBase64: string): string {
  const digest = createHash("sha256").update(decodeKey(keyBase64)).digest("base64");
  return "SHA256:" + digest.replace(/=+$/, "");
}

// Check the SSH wire type and length-prefixed fields, not just the printed label.
function checkKey(type: string, encoded: string) {
  const blob = decodeKey(encoded);
  let offset = 0;
  const field = () => {
    if (offset + 4 > blob.length) throw unsafe();
    const size = blob.readUInt32BE(offset);
    const start = offset + 4;
    offset = start + size;
    if (!size || offset > blob.length) throw unsafe();
    return blob.subarray(start, offset);
  };
  if (field().toString("latin1") !== type) throw unsafe();
  if (type === "ssh-ed25519") {
    if (field().length !== 32) throw unsafe();
  } else if (type === "ssh-rsa") {
    field(); // exponent
    field(); // modulus
  } else if (/^ecdsa-sha2-nistp(256|384|521)$/.test(type)) {
    if (field().toString("latin1") !== type.slice("ecdsa-sha2-".length)) throw unsafe();
    field(); // point
  } else throw unsafe();
  if (offset !== blob.length) throw unsafe();
}

function matchesHost(entry: string, host: string) {
  if (!entry.startsWith("|")) return entry.toLowerCase() === host.toLowerCase();
  // OpenSSH |1|: verify just the exact host token reported by SSH, including its port.
  const parts = /^\|1\|([A-Za-z0-9+/]{27}=)\|([A-Za-z0-9+/]{27}=)$/.exec(entry);
  if (!parts) return false;
  const salt = Buffer.from(parts[1], "base64");
  return salt.toString("base64") === parts[1] &&
    createHmac("sha1", salt).update(host).digest("base64") === parts[2];
}

function checkInput(bytes: Buffer, host: string, type: string, key: string) {
  const match = /^(?:[a-z0-9._:%-]+|\[[a-z0-9._:%-]+\]:([1-9]\d{0,4}))$/i.exec(host);
  if (!match || Number(match[1]) > 65535 || host.length > 512 || bytes.includes(0)) throw unsafe();
  checkKey(type, key);
}

function replacement(bytes: Buffer, host: string, line: number, type: string, key: string) {
  if (!Number.isSafeInteger(line) || line < 1) throw unsafe();
  checkInput(bytes, host, type, key);
  // Latin-1 is a byte-for-byte mapping, including non-UTF-8 comments and CRLF.
  const rows = bytes.toString("latin1").split("\n");
  const record = /^[ \t]*(?:(@[^ \t\r]+)[ \t]+)?([^ \t\r]+)[ \t]+([^ \t\r]+)[ \t]+([^ \t\r]+)(?=[ \t]|\r?$)/;
  const checkedRecord = (row: string | undefined) => {
    const fields = row && record.exec(row);
    if (!fields || fields[1] || !matchesHost(fields[2], host) ||
        row.replace(/\r$/, "").includes("\r")) throw unsafe();
    checkKey(fields[3], fields[4]);
    return fields;
  };
  // OpenSSH can report the last matching line even if its key type differs.
  // Verify that line independently, then require exactly one key of the new type.
  const reported = checkedRecord(rows[line - 1]);
  let target = reported[3] === type ? line - 1 : -1;
  for (const [index, other] of rows.entries()) {
    if (index === line - 1 || /^[ \t]*#/.test(other)) continue;
    const fields = record.exec(other);
    if (!fields || fields[3] !== type) continue;
    if (!fields[2].split(",").some(name =>
      /[*?]/.test(name) || matchesHost(name.replace(/^!/, ""), host))) continue;
    if (target !== -1) throw unsafe();
    target = index;
  }
  if (target === -1) throw unsafe();
  const row = rows[target];
  const current = target === line - 1 ? reported : checkedRecord(row);
  if (current[4] === key) throw unsafe();
  const end = current[0].length;
  rows[target] = row.slice(0, end - current[4].length) + key + row.slice(end);
  const updated = Buffer.from(rows.join("\n"), "latin1");
  if (updated.length > limit) throw unsafe();
  return { updated, previousFingerprint: sshFingerprint(current[4]) };
}

// Host patterns use only '*' and '?'. Avoid treating bracketed ports as
// character classes or interpreting file contents as a regular expression.
function coversHost(name: string, host: string) {
  const pattern = name.replace(/^!/, "");
  if (!/[*?]/.test(pattern)) return matchesHost(pattern, host);
  const value = host.toLowerCase();
  const glob = pattern.toLowerCase();
  let star = -1, retry = 0, i = 0, j = 0;
  while (j < value.length) {
    if (glob[i] === "*") {
      star = i++;
      retry = j;
    } else if (glob[i] === "?" || glob[i] === value[j]) {
      i++;
      j++;
    } else if (star >= 0) {
      i = star + 1;
      j = ++retry;
    } else return false;
  }
  while (glob[i] === "*") i++;
  return i === glob.length;
}

function addition(bytes: Buffer, host: string, type: string, key: string) {
  checkInput(bytes, host, type, key);
  // Never add a parallel trust record for an existing host, even if the
  // record uses another key type, a group of hosts, a CA or a revocation.
  for (const row of bytes.toString("latin1").split("\n")) {
    if (/^[ \t]*(?:#|\r?$)/.test(row)) continue;
    const names = /^[ \t]*(?:@[^ \t\r]+[ \t]+)?([^ \t\r]+)/.exec(row)?.[1];
    if (!names || names.split(",").some(name => coversHost(name, host))) throw unsafe();
  }
  // OpenSSH's |1| format uses a fresh 20-byte salt and HMAC-SHA1.
  const salt = randomBytes(20);
  const digest = createHmac("sha1", salt).update(host).digest("base64");
  const newline = bytes.length && bytes.at(-1) !== 10 ? "\n" : "";
  const entry = Buffer.from(`${newline}|1|${salt.toString("base64")}|${digest} ${type} ${key}\n`);
  if (bytes.length + entry.length > limit) throw unsafe();
  return Buffer.concat([bytes, entry]);
}

const info = (path: string) => lstatSync(path, { bigint: true });
const sameId = (a: BigIntStats, b: BigIntStats) => a.dev === b.dev && a.ino === b.ino;
const unchanged = (a: BigIntStats, b: BigIntStats) =>
  sameId(a, b) && a.size === b.size && a.ctimeNs === b.ctimeNs && a.mtimeNs === b.mtimeNs &&
  a.mode === b.mode && a.uid === b.uid && a.gid === b.gid && a.nlink === b.nlink;

function directory(file: string) {
  const parent = info(dirname(file));
  if (!parent.isDirectory() || Number(parent.uid) !== process.geteuid?.() ||
      (parent.mode & 0o022n)) throw unsafe();
  return parent;
}

async function snapshot(file: string) {
  const parent = directory(file);
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat({ bigint: true });
    // Owner must be able to read and write. Reject execute/special bits and
    // group/other writes, while keeping ordinary 0600, 0640 and 0644 files.
    if (!stat.isFile() || stat.nlink !== 1n || stat.uid !== parent.uid ||
        (stat.mode & 0o7133n) || (stat.mode & 0o600n) !== 0o600n ||
        stat.size > limit) throw unsafe();
    const bytes = Buffer.alloc(Number(stat.size));
    for (let offset = 0; offset < bytes.length;) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw unsafe();
      offset += bytesRead;
    }
    if (!unchanged(stat, info(file)) || !sameId(parent, directory(file))) throw unsafe();
    return { parent, stat, bytes };
  } finally {
    await handle.close();
  }
}

export async function prepareKnownHostUpdate(
  file: string,
  lookupHost: string,
  line: number,
  keyType: string,
  keyBase64: string,
) {
  const original = await snapshot(file).catch(() => { throw unsafe(); });
  const { previousFingerprint, updated } = replacement(original.bytes, lookupHost, line, keyType, keyBase64);
  return { previousFingerprint, commit: prepareCommit(file, original, updated) };
}

type Original = Awaited<ReturnType<typeof snapshot>> |
  { stat?: undefined; parent: BigIntStats; missingDirectory: boolean; bytes: Buffer };

async function beforeAddition(file: string): Promise<Original> {
  // Remember the identity of the nearest directory without creating anything.
  const missingDirectory = !lstatSync(dirname(file), { throwIfNoEntry: false });
  if (!missingDirectory && lstatSync(file, { throwIfNoEntry: false })) return snapshot(file);
  return { parent: directory(missingDirectory ? dirname(file) : file), missingDirectory, bytes: Buffer.alloc(0) };
}

export async function prepareKnownHostAddition(
  file: string,
  lookupHost: string,
  keyType: string,
  keyBase64: string,
) {
  const original = await beforeAddition(file).catch(() => { throw unsafe(); });
  const updated = addition(original.bytes, lookupHost, keyType, keyBase64);
  return { commit: prepareCommit(file, original, updated) };
}

function prepareCommit(file: string, original: Original, updated: Buffer) {
  // The exclusive sibling doubles as the lock and the atomic replacement.
  // Never remove a lock left by someone else, even after a crash.
  const temp = file + ".miracle-update";
  return async function commit(checkCurrent?: () => void): Promise<void> {
    let handle;
    let created;
    let renamed = false;
    try {
      let parent = original.parent;
      if (!original.stat && original.missingDirectory) {
        if (!sameId(parent, directory(dirname(file)))) throw changed();
        checkCurrent?.();
        mkdirSync(dirname(file), { mode: 0o700 });
        parent = directory(file);
      } else if (!sameId(parent, directory(file))) throw changed();
      handle = await open(temp, "wx", 0o600);
      created = await handle.stat({ bigint: true });
      await handle.writeFile(updated);
      if (original.stat && created.gid !== original.stat.gid)
        await handle.chown(Number(original.stat.uid), Number(original.stat.gid));
      await handle.chmod(original.stat ? Number(original.stat.mode & 0o777n) : 0o600);
      await handle.sync();
      const ready = await handle.stat({ bigint: true });
      if (original.stat) {
        const live = await snapshot(file);
        if (!unchanged(original.stat, live.stat) || !original.bytes.equals(live.bytes)) throw changed();
      }
      checkCurrent?.();
      if (!sameId(parent, directory(file)) || ready.nlink !== 1n || !unchanged(ready, info(temp))) throw changed();
      if (original.stat) {
        if (!unchanged(original.stat, info(file))) throw changed();
        renameSync(temp, file);
        renamed = true;
      } else {
        // Publish a complete file exclusively. A concurrent creator wins
        // without being overwritten, including a symlink at the destination.
        linkSync(temp, file);
      }
    } catch (error) {
      if (error instanceof Error && "statusCode" in error && error.statusCode === 409) throw error;
      throw changed();
    } finally {
      if (created && !renamed) {
        try {
          if (sameId(created, info(temp))) unlinkSync(temp);
        } catch { /* Leave an uncertain path untouched. */ }
      }
      await handle?.close().catch(() => {});
    }
  };
}
