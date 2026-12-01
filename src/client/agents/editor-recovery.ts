// SQL documents are shared by the project, but unsaved text belongs to the
// browser window where it was typed. Hold the backup slot across remounts;
// the browser releases its Web Lock when the page goes away.
const reserved = new Map<string, string>();
const pending = new Map<string, Promise<void>>();

function baseKey(workspaceId: string) {
  return `miracle:sql-recovery:${workspaceId}`;
}

export function recoveryKey(workspaceId: string) {
  return reserved.get(workspaceId) ?? baseKey(workspaceId);
}

function fileKey(sqlKey: string) {
  return sqlKey.replace(/^miracle:sql-recovery:/, "miracle:project-files:");
}

export function recoveryFileKey(workspaceId: string) {
  return fileKey(recoveryKey(workspaceId));
}

function hasFileDraft(key: string) {
  const stored = localStorage.getItem(fileKey(key));
  if (!stored) return false;
  try {
    const files: unknown = JSON.parse(stored);
    return (
      Array.isArray(files) &&
      files.some(
        (file) => file && (file.deleted || file.content !== file.savedContent),
      )
    );
  } catch {
    return false;
  }
}

function claim(key: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    void navigator.locks
      .request(key, { ifAvailable: true }, (lock) => {
        resolve(Boolean(lock));
        if (lock) return new Promise<void>(() => {});
      })
      .catch(reject);
  });
}

async function reserve(workspaceId: string) {
  const base = baseKey(workspaceId);
  const prefix = base + ":window:";
  const previous = sessionStorage.getItem(base);
  const isWindowSlot = (key: string) =>
    key.startsWith(prefix) && !key.slice(prefix.length).includes(":");
  const slots = new Set([base]);
  for (let index = 0; index < localStorage.length; index++) {
    const key = localStorage.key(index);
    if (!key) continue;
    const slot = key.replace(
      /^miracle:project-files:/,
      "miracle:sql-recovery:",
    );
    if (isWindowSlot(slot)) slots.add(slot);
  }
  const candidates = new Set<string>();
  if (previous === base || (previous && isWindowSlot(previous)))
    candidates.add(previous);
  // A fresh session can recover an abandoned draft before using an empty slot.
  for (const key of slots) {
    const draft = localStorage.getItem(key);
    if (draft && draft !== "[]") candidates.add(key);
  }
  for (const key of slots) {
    if (hasFileDraft(key)) candidates.add(key);
  }
  for (const key of slots) candidates.add(key);
  candidates.add(prefix + crypto.randomUUID());
  for (const key of candidates) {
    if (await claim(key)) {
      reserved.set(workspaceId, key);
      sessionStorage.setItem(base, key);
      return;
    }
  }
}

export function reserveEditorRecovery(workspaceId: string): Promise<void> {
  if (
    reserved.has(workspaceId) ||
    typeof window === "undefined" ||
    !navigator.locks
  )
    return Promise.resolve();
  let reservation = pending.get(workspaceId);
  if (!reservation) {
    reservation = reserve(workspaceId).finally(() =>
      pending.delete(workspaceId),
    );
    pending.set(workspaceId, reservation);
  }
  return reservation;
}
