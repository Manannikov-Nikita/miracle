import { createHmac } from "node:crypto";
import {
  chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync,
  statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { prepareKnownHostAddition, prepareKnownHostUpdate, sshFingerprint } from "../src/server/jupyter-known-hosts.js";

const type = "ssh-ed25519";
const key = (byte: number) => Buffer.concat([
  Buffer.from([0, 0, 0, type.length]), Buffer.from(type),
  Buffer.from([0, 0, 0, 32]), Buffer.alloc(32, byte),
]).toString("base64");
const oldKey = key(7);
const newKey = key(8);
const previous = "SHA256:gNSIRW+2Iyiuvsdp/bgjy38bvWHw6wQm3tuoXrl3WjQ";
const entry = (host: string) => `${host} ${type} ${oldKey}`;
const rsa = (host: string) => `${host} ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAAAAQE=`;
function hashed(host: string) {
  const salt = Buffer.alloc(20, 5);
  return `|1|${salt.toString("base64")}|${createHmac("sha1", salt).update(host).digest("base64")}`;
}

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "miracle-hosts-"));
  file = join(dir, "known_hosts");
  writeFileSync(file, entry("fixture"), { mode: 0o600 });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const prepare = (host = "fixture", line = 1) =>
  prepareKnownHostUpdate(file, host, line, type, newKey);
const add = (host = "new.test") => prepareKnownHostAddition(file, host, type, newKey);

function expectAdded(text: string, host: string) {
  const [version, salt, hash] = text.split(" ")[0].slice(1).split("|");
  expect(version).toBe("1");
  const bytes = Buffer.from(salt, "base64");
  expect(bytes.length).toBe(20);
  expect(hash).toBe(createHmac("sha1", bytes).update(host).digest("base64"));
  expect(text).toBe(`|1|${salt}|${hash} ${type} ${newKey}\n`);
}

it.each([true, false])("creates private known_hosts only at confirmation (directory exists=%s)", async exists => {
  const ssh = join(dir, ".ssh");
  if (exists) mkdirSync(ssh, { mode: 0o700 });
  file = join(ssh, "known_hosts");
  const host = "[::1]:2200";
  const addition = await add(host);
  expect(existsSync(ssh)).toBe(exists);
  expect(existsSync(file)).toBe(false);
  await addition.commit();
  expectAdded(readFileSync(file, "utf8"), host);
  expect(statSync(ssh).mode & 0o777).toBe(0o700);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(readdirSync(ssh)).toEqual(["known_hosts"]);
  await expect(addition.commit()).rejects.toMatchObject({ statusCode: 409 });
  await expect(add(host)).rejects.toMatchObject({ statusCode: 422 });
});

it.each([
  "", entry("fixture"), `${entry("fixture")}\r\n`, `# Comment ÿ\n${entry(hashed("fixture"))}\n`,
  `@cert-authority ${rsa("*.other.test")}`,
])(
  "appends one hashed host preserving existing bytes and permissions %#", async before => {
    writeFileSync(file, before, "latin1");
    chmodSync(file, 0o640);
    const host = "[notebook.test]:2222";
    const addition = await add(host);
    expect(readFileSync(file, "latin1")).toBe(before);
    await addition.commit();
    const after = readFileSync(file, "latin1");
    const prefix = before && !before.endsWith("\n") ? before + "\n" : before;
    expect(after.startsWith(prefix)).toBe(true);
    expectAdded(after.slice(prefix.length), host);
    expect(statSync(file).mode & 0o777).toBe(0o640);
    expect(readdirSync(dir)).toEqual(["known_hosts"]);
  },
);

it.each([
  entry("fixture"), entry("Fixture"), entry("fixture,other"), entry("other,fixture"),
  entry(hashed("fixture")), rsa("fixture"), rsa(hashed("fixture")), entry("fi*e"), entry("fixt?re"),
  `@revoked ${entry("fixture")}`, `@cert-authority ${rsa("fix*")}`, "fixture invalid",
])("won't add a second trust record for an existing host %#", async content => {
  writeFileSync(file, content);
  await expect(add("fixture")).rejects.toMatchObject({ statusCode: 422 });
  expect(readFileSync(file, "utf8")).toBe(content);
});

it("rejects malformed hosts, keys and oversized additions", async () => {
  for (const host of ["", "other,fixture", "bad\nname", "a b", "*.test", "[test]:70000"]) {
    await expect(add(host)).rejects.toMatchObject({ statusCode: 422 });
  }
  await expect(prepareKnownHostAddition(file, "other", type, "AAAA")).rejects.toMatchObject({ statusCode: 422 });
  writeFileSync(file, "#" + "x".repeat(1024 * 1024 - 1));
  await expect(add()).rejects.toMatchObject({ statusCode: 422 });
});

it("rejects stale profile confirmation before even creating .ssh", async () => {
  const ssh = join(dir, ".ssh");
  file = join(ssh, "known_hosts");
  const addition = await add();
  const conflict = Object.assign(new Error("Профиль изменился"), { statusCode: 409 });
  await expect(addition.commit(() => { throw conflict; })).rejects.toBe(conflict);
  expect(existsSync(ssh)).toBe(false);
});

it("does not overwrite a file created at the moment of first publication", async () => {
  file = join(dir, "new_hosts");
  const addition = await add();
  await expect(addition.commit(() => writeFileSync(file, "other writer", { flag: "wx" })))
    .rejects.toMatchObject({ statusCode: 409 });
  expect(readFileSync(file, "utf8")).toBe("other writer");
  expect(readdirSync(dir)).toEqual(["known_hosts", "new_hosts"]);
});

it("does not lose an edit made during the final profile check", async () => {
  const addition = await add();
  await expect(addition.commit(() => writeFileSync(file, "other writer")))
    .rejects.toMatchObject({ statusCode: 409 });
  expect(readFileSync(file, "utf8")).toBe("other writer");
  expect(readdirSync(dir)).toEqual(["known_hosts"]);
});

it("fails closed when the SSH directory unexpectedly appeared", async () => {
  const ssh = join(dir, ".ssh");
  file = join(ssh, "known_hosts");
  const addition = await add();
  mkdirSync(ssh, { mode: 0o700 });
  await expect(addition.commit()).rejects.toMatchObject({ statusCode: 409 });
  expect(readdirSync(ssh)).toEqual([]);
});

it.each([
  ["fixture", false], ["[notebook.test]:2222", false],
  ["fixture", true], ["[notebook.test]:2222", true], ["[::1]:2200", true],
] as const)(
  "updates just the designated key for %s (hashed=%s) and preserves other bytes", async (host, hash) => {
    const name = hash ? hashed(host) : host;
    const content = (value: string) => Buffer.concat([
      Buffer.from([35, 255, 13, 10]),
      Buffer.from(`\t${name}  ${type}\t${value}  старый комментарий\r\n${entry("other")}\n`),
      Buffer.from(rsa(name)),
    ]);
    chmodSync(dir, 0o755);
    writeFileSync(file, content(oldKey));
    chmodSync(file, 0o644);
    const update = await prepare(host, 2);
    expect(sshFingerprint(oldKey)).toBe(previous);
    expect(update.previousFingerprint).toBe(previous);
    expect(readFileSync(file)).toEqual(content(oldKey));
    await update.commit();
    expect(readFileSync(file)).toEqual(content(newKey));
    expect(statSync(file).mode & 0o777).toBe(0o644);
    expect(readdirSync(dir)).toEqual(["known_hosts"]);
    await expect(update.commit()).rejects.toMatchObject({ statusCode: 409 });
  },
);

it.each([false, true])("resolves a unique same-type record when OpenSSH reports the RSA line (hashed=%s)", async hash => {
  const host = "[lab.test]:2222";
  const target = hash ? hashed(host) : host;
  const reported = rsa(hash ? host : hashed(host));
  const content = (value: string) => `${target} ${type} ${value} note\r\n${entry("other")}\n${reported}`;
  writeFileSync(file, content(oldKey));
  const update = await prepare(host, 3);
  expect(update.previousFingerprint).toBe(previous);
  await update.commit();
  expect(readFileSync(file, "utf8")).toBe(content(newKey));
});

it.each([
  entry("fixture,other"), entry("fix*"), entry("!fixture"), entry("other"),
  entry(hashed("other")), entry("|1|bad|bad"), `@revoked ${entry("fixture")}`,
  `@cert-authority ${entry("fixture")}`, `# ${entry("fixture")}`,
  `${entry("fixture")}\n${entry(hashed("fixture"))}`,
  `${entry("fixture")}\n${entry("other,fixture")}`,
  rsa("fixture"), `${rsa("other")}\n${entry("fixture")}`,
  `${rsa("fixture")}\n${entry("fixture")}\n${entry(hashed("fixture"))}`,
  `${rsa("fixture")}\n${entry("fixture,other")}`,
  `${rsa("fixture")}\n@revoked ${entry("fixture")}`,
  `fixture ssh-rsa ${oldKey}\n${entry("fixture")}`,
  `fixture ssh-rsa ${oldKey}`, `fixture ${type} AAAA`, `fixture ${type} ${oldKey}!`,
  `fixture ${type} AAAAB3NzaC1yc2EAAAADAQABAAAAAQE=`,
  `fixture ${type} ${oldKey.slice(0, -4)}`,
])("rejects ambiguous or invalid host record %# without revealing it", async content => {
  writeFileSync(file, content);
  const result = await prepare().catch((error: Error) => error);
  expect(result).toMatchObject({ statusCode: 422 });
  expect((result as Error).message).not.toContain(oldKey);
  expect((result as Error).message).not.toContain(dir);
  expect(readFileSync(file, "utf8")).toBe(content);
});

it("fails closed for missing lines, invalid replacement keys and oversized files", async () => {
  for (const line of [0, -1, 1.5, 2])
    await expect(prepare("fixture", line)).rejects.toMatchObject({ statusCode: 422 });
  for (const [kind, value] of [["ssh-rsa", newKey], [type, "!!!!"], [type, oldKey]])
    await expect(prepareKnownHostUpdate(file, "fixture", 1, kind, value))
      .rejects.toMatchObject({ statusCode: 422 });
  writeFileSync(file, entry("fixture") + "\n#" + "x".repeat(4 * 1024 * 1024));
  await expect(prepare()).rejects.toMatchObject({ statusCode: 422 });
});

it.each(["symlink", "hardlink", "writable file", "writable directory", "symlink directory"])(
  "rejects an unsafe path (%s)", async mode => {
    const target = join(dir, "target");
    if (mode === "writable file") chmodSync(file, 0o666);
    if (mode === "writable directory") chmodSync(dir, 0o777);
    if (mode === "symlink") {
      renameSync(file, target);
      symlinkSync(target, file);
    }
    if (mode === "hardlink") linkSync(file, target);
    if (mode === "symlink directory") {
      symlinkSync(dir, target, "dir");
      file = join(target, "known_hosts");
    }
    await expect(prepare()).rejects.toMatchObject({ statusCode: 422 });
    await expect(add()).rejects.toMatchObject({ statusCode: 422 });
  },
);

it.each(["content", "inode", "permissions", "hardlink", "symlink"])(
  "does not replace a file whose %s changed during confirmation", async change => {
    const update = await prepare();
    const addition = await add();
    const other = join(dir, "other");
    if (change === "content") writeFileSync(file, entry("other"));
    if (change === "permissions") chmodSync(file, 0o644);
    if (change === "hardlink") linkSync(file, other);
    if (change === "symlink") {
      renameSync(file, other);
      symlinkSync(other, file);
    }
    if (change === "inode") {
      writeFileSync(other, entry("fixture"), { mode: 0o600 });
      renameSync(other, file);
    }
    const live = readFileSync(file);
    await expect(update.commit()).rejects.toMatchObject({ statusCode: 409 });
    await expect(addition.commit()).rejects.toMatchObject({ statusCode: 409 });
    expect(readFileSync(file)).toEqual(live);
  },
);

it("commits just one concurrent operation and keeps private permissions", async () => {
  const updates = await Promise.all([prepare(), prepare()]);
  const results = await Promise.allSettled(updates.map(update => update.commit()));
  expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
  expect(results.find(result => result.status === "rejected")?.reason).toMatchObject({ statusCode: 409 });
  expect(readFileSync(file, "utf8")).toBe(`fixture ${type} ${newKey}`);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(readdirSync(dir)).toEqual(["known_hosts"]);
});

it("aborts just before rename if the selected profile changed", async () => {
  const update = await prepare();
  const conflict = Object.assign(new Error("Профиль изменился"), { statusCode: 409 });
  await expect(update.commit(() => { throw conflict; })).rejects.toBe(conflict);
  expect(readFileSync(file, "utf8")).toBe(entry("fixture"));
  expect(readdirSync(dir)).toEqual(["known_hosts"]);
});

it("never overwrites or removes a pre-existing update lock", async () => {
  const lock = file + ".miracle-update";
  writeFileSync(lock, "another operation");
  await expect((await prepare()).commit()).rejects.toMatchObject({ statusCode: 409 });
  expect(readFileSync(lock, "utf8")).toBe("another operation");
  expect(readFileSync(file, "utf8")).toBe(entry("fixture"));
});
