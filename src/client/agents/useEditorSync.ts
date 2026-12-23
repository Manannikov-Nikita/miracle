import {
  useEffect,
  useCallback,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import type { EditorDocument } from "../../shared/agents";
import { api, ApiRequestError, json } from "../api";
import { useFileAutosave } from "../use-file-autosave";
import { EditorSync, isFileBackedQuery, type EditorTab } from "./editor-sync";
import { useProjectSync } from "./ProjectSync";
import { currentAgentWork, editorAgentWork } from "./useAgentWork";
import { recoveryKey, reserveEditorRecovery } from "./editor-recovery";
export { recoveryKey } from "./editor-recovery";

// Leave room for the migration id and JSON envelope. Large individual drafts
// use the migration route's dedicated 8 MiB limit (1M SQL chars can be 6M
// escaped JSON bytes); ordinary batches stay below 1 MiB and 200 documents.
const importBatchBytes = 1024 * 1024 - 256;
const importDocumentBytes = 8 * 1024 * 1024 - 256;
function importBatches(legacy: EditorTab[]): EditorTab[][] {
  const batches: EditorTab[][] = [];
  let batch: EditorTab[] = [],
    bytes = 0;
  const encoder = new TextEncoder();
  for (const document of legacy) {
    const size = encoder.encode(json(document)).byteLength + 1;
    if (size > importDocumentBytes)
      throw new Error(
        `Черновик «${document.name || "SQL"}» слишком велик для переноса. Исходный текст сохранён в браузере.`,
      );
    if (
      batch.length &&
      (bytes + size > importBatchBytes || batch.length === 200)
    ) {
      batches.push(batch);
      batch = [];
      bytes = 0;
    }
    batch.push(document);
    bytes += size;
  }
  if (batch.length) batches.push(batch);
  return batches;
}
export async function loadEditorDocuments(
  workspaceId: string,
): Promise<EditorDocument[]> {
  let documents = await api<EditorDocument[]>("/api/editor-documents");
  const key = `miracle:sql-tabs:${workspaceId}`;
  if (localStorage.getItem(`${key}:imported`) !== "1") {
    let legacy: EditorTab[] = [];
    try {
      const stored = JSON.parse(localStorage.getItem(key) || "[]");
      if (Array.isArray(stored)) legacy = stored;
    } catch {}
    if (legacy.length) {
      let migrationId = localStorage.getItem(`${key}:migration-id`);
      if (!migrationId) {
        migrationId = crypto.randomUUID();
        localStorage.setItem(`${key}:migration-id`, migrationId);
      }
      for (const batch of importBatches(legacy)) {
        // A lost reply can follow a successful commit. Content-based batch ids
        // replay that commit safely, even if old tabs were added before retry.
        const digest = await crypto.subtle.digest(
          "SHA-256",
          new TextEncoder().encode(json(batch)),
        );
        const batchId = [...new Uint8Array(digest)]
          .map((byte) => byte.toString(16).padStart(2, "0"))
          .join("");
        documents = await api<EditorDocument[]>(
          "/api/editor-documents/import",
          {
            method: "POST",
            body: json({
              migrationId: `${migrationId}:${batchId}`,
              documents: batch,
            }),
          },
        );
      }
    }
    // The old drafts remain until the authoritative import has acknowledged them.
    localStorage.setItem(`${key}:imported`, "1");
  }
  await reserveEditorRecovery(workspaceId);
  return documents;
}
function dismissedEditors(key: string) {
  try {
    const ids: unknown = JSON.parse(sessionStorage.getItem(key) ?? "[]");
    if (Array.isArray(ids)) return new Set<string>(ids.filter(id => typeof id === "string"));
  } catch {
    // This window may have no browser storage.
  }
}
export function useEditorSync(
  workspaceId: string,
  documents: EditorDocument[],
  tabs: EditorTab[],
  setTabs: Dispatch<SetStateAction<EditorTab[]>>,
  notify: (message: string, tone?: "error" | "success" | "info") => void,
  filePathForTab: (id: string) => string | undefined,
  onDraftMoved: (from: string, to: string) => void,
  keepFileDraft: (tab: EditorTab) => boolean,
) {
  const project = useProjectSync();
  const draftMoved = useRef(onDraftMoved);
  draftMoved.current = onDraftMoved;
  const filePath = useRef(filePathForTab);
  filePath.current = filePathForTab;
  const keepDraft = useRef(keepFileDraft);
  keepDraft.current = keepFileDraft;
  const lockCheck = useRef<(tab: EditorTab) => boolean>(() => false);
  const refreshPending = useRef<Promise<void> | undefined>(undefined);
  lockCheck.current = (tab) =>
    Boolean(
      editorAgentWork(currentAgentWork(project), tab, filePathForTab?.(tab.id)),
    );
  const [error, setError] = useState("");
  const notifyRef = useRef(notify);
  notifyRef.current = notify;
  const syncRef = useRef<EditorSync | null>(null);
  const dismissedKey = `miracle:sql-dismissed:${workspaceId}`;
  if (!syncRef.current) {
    syncRef.current = new EditorSync(
      documents,
      api,
      setTabs,
      (tab) => lockCheck.current(tab),
      (from, to) => draftMoved.current(from, to),
      () => refreshPending.current,
      (tab) => keepDraft.current(tab),
    );
    syncRef.current.restore(tabs, dismissedEditors(dismissedKey));
    if (syncRef.current.tabs !== tabs) setTabs(syncRef.current.tabs);
  }
  const sync = syncRef.current;
  const dismissed = json(sync.dismissedIds);
  useEffect(() => {
    try {
      if (dismissed === "[]") sessionStorage.removeItem(dismissedKey);
      else sessionStorage.setItem(dismissedKey, dismissed);
    } catch {
      // Dismissals still apply in memory until the window reloads.
    }
  }, [dismissedKey, dismissed]);
  const flushDrafts = useCallback(async () => {
    try {
      await sync.flushDrafts();
      setError("");
    } catch (e) {
      // Agent claims pause autosave. Its release handler retries the draft.
      if (!(e instanceof ApiRequestError && e.code === "ENTITY_AGENT_LOCKED"))
        setError((e as Error).message);
      throw e;
    }
  }, [sync]);
  const cleanRecoveryKey = useRef<string | null>(null);
  useEffect(() => {
    const persist = () => {
      try {
        const key = recoveryKey(workspaceId);
        const drafts = sync.recoveryTabs();
        if (!drafts.length && cleanRecoveryKey.current === key) return;
        cleanRecoveryKey.current = null;
        localStorage.setItem(key, json(drafts));
        if (!drafts.length) cleanRecoveryKey.current = key;
      } catch {
        notifyRef.current(
          "Не удалось сохранить резервный SQL-черновик в браузере",
          "error",
        );
      }
    };
    persist();
    const timer = setTimeout(() => void flushDrafts().catch(() => {}), 500);
    return () => clearTimeout(timer);
  }, [tabs, workspaceId, sync, flushDrafts]);
  const dirtyFiles = tabs.filter(tab => isFileBackedQuery(tab) && sync.dirty(tab));
  useFileAutosave(dirtyFiles.some(tab => !sync.fileSaveError(tab)), () => {
    for (const tab of sync.tabs) {
      if (isFileBackedQuery(tab)) void sync.autosaveFile(tab).catch(() => {});
    }
  });
  useEffect(() => {
    if (!project) return;
    const changed = project.subscribe((event) => {
      if (event.type === "editor.updated")
        sync.receive(event.data as EditorDocument);
      if (event.type === "editor.deleted")
        sync.deleted(event.entityId || (event.data as { id: string }).id);
    });
    let needsRefresh = false;
    const refreshAndSave = () => {
      needsRefresh = true;
      if (refreshPending.current) return;
      const refresh = async () => {
        while (needsRefresh) {
          needsRefresh = false;
          await sync.refresh();
        }
      };
      const pending = refresh().finally(() => {
        refreshPending.current = undefined;
      });
      refreshPending.current = pending;
      void pending.then(
        () => void flushDrafts().catch(() => {}),
        (error) => setError(error.message),
      );
    };
    const reconnect = project.onReconnect(refreshAndSave);
    // Include events that arrived between the initial document read and subscription.
    refreshAndSave();
    let previous = currentAgentWork(project);
    const workChanged = project.subscribeWork?.((snapshot) => {
      const released = previous.some(
        (work) =>
          sync.tabs.some((tab) =>
            editorAgentWork([work], tab, filePath.current?.(tab.id)),
          ) &&
          !snapshot.locks.some(
            (next) =>
              next.turnId === work.turnId &&
              JSON.stringify(next.target) === JSON.stringify(work.target),
          ),
      );
      previous = snapshot.locks;
      if (released) refreshAndSave();
    });
    return () => {
      changed();
      reconnect();
      workChanged?.();
    };
  }, [project, sync, flushDrafts]);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (sync.tabs.some((t) => sync.dirty(t))) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [sync]);
  const failed = dirtyFiles.find(tab => sync.fileSaveError(tab));
  return {
    sync,
    error: error || (failed ? `${failed.projectPath ?? failed.name}: ${sync.fileSaveError(failed)}` : ""),
    retry: () => error || !failed ? flushDrafts() : sync.flushEditor(failed.id),
  };
}
