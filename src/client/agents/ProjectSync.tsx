import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { AgentNotebookReference, AgentTargetContext, ProjectEvent } from "../../shared/agents";
import type { AgentWorkSnapshot } from "../../shared/agent-work";
import { api, localInstanceRestarted, openEventStream } from "../api";
import { ProjectEventReader } from "./events";
import { setMemoryPressure } from "../memory-pressure";
export type OpenEditorTab = {
  id: string;
  name: string;
  path?: string;
  notebook?: AgentNotebookReference;
};
type Surface = {
  context: () => AgentTargetContext;
  editorTabs?: () => OpenEditorTab[];
  flush: (
    context?: AgentTargetContext,
  ) => Promise<void | Pick<AgentTargetContext, "editorDocumentId" | "jupyterNotebook">>;
};
export class ProjectSync {
  private work: AgentWorkSnapshot = { revision: -1, locks: [] };
  private workListeners = new Set<(snapshot: AgentWorkSnapshot) => void>();
  constructor(
    private loadWork: () => Promise<AgentWorkSnapshot> = () =>
      api("/api/agent-work"),
  ) {}
  workSnapshot() {
    return this.work;
  }
  subscribeWork(fn: (snapshot: AgentWorkSnapshot) => void) {
    this.workListeners.add(fn);
    return () => {
      this.workListeners.delete(fn);
    };
  }
  receiveWorkSnapshot(snapshot: AgentWorkSnapshot) {
    if (
      !snapshot ||
      !Number.isSafeInteger(snapshot.revision) ||
      !Array.isArray(snapshot.locks) ||
      snapshot.revision <= this.work.revision
    )
      return;
    this.work = snapshot;
    for (const fn of this.workListeners) fn(snapshot);
  }
  async hydrateWork() {
    this.receiveWorkSnapshot(await this.loadWork());
  }
  resetWorkRevision() {
    this.work = { ...this.work, revision: -1 };
  }
  private surfaces = new Map<string, Surface>();
  private listeners = new Set<(event: ProjectEvent) => void>();
  private rehydrators = new Set<(firstConnection: boolean) => void>();
  private receivedReconnect = false;
  get hasRehydrated() {
    return this.receivedReconnect;
  }
  private contextListeners = new Set<(context: AgentTargetContext) => void>();
  private editorTabListeners = new Set<(tabs: OpenEditorTab[]) => void>();
  register(name: string, surface: Surface) {
    this.surfaces.set(name, surface);
    this.contextChanged();
    return () => {
      if (this.surfaces.get(name) === surface) {
        this.surfaces.delete(name);
        this.contextChanged();
      }
    };
  }
  context(): AgentTargetContext {
    return structuredClone(
      Object.assign(
        {},
        ...[...this.surfaces.values()].map((surface) => surface.context()),
      ),
    );
  }
  subscribeContext(fn: (context: AgentTargetContext) => void) {
    this.contextListeners.add(fn);
    return () => {
      this.contextListeners.delete(fn);
    };
  }
  contextChanged() {
    const context = this.context();
    for (const fn of this.contextListeners) fn(context);
    this.editorTabsChanged();
  }
  editorTabs(): OpenEditorTab[] {
    return structuredClone(
      [...this.surfaces.values()].flatMap(
        (surface) => surface.editorTabs?.() || [],
      ),
    );
  }
  subscribeEditorTabs(fn: (tabs: OpenEditorTab[]) => void) {
    this.editorTabListeners.add(fn);
    return () => {
      this.editorTabListeners.delete(fn);
    };
  }
  editorTabsChanged() {
    const tabs = this.editorTabs();
    for (const fn of this.editorTabListeners) fn(tabs);
  }
  subscribe(fn: (event: ProjectEvent) => void) {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }
  onReconnect(fn: (firstConnection: boolean) => void) {
    this.rehydrators.add(fn);
    return () => {
      this.rehydrators.delete(fn);
    };
  }
  emit(event: ProjectEvent) {
    if (event.type === "agent.work")
      this.receiveWorkSnapshot({
        revision: event.id,
        locks: (event.data as AgentWorkSnapshot).locks,
      });
    for (const fn of this.listeners) fn(event);
  }
  rehydrate(startupWork?: Promise<boolean>) {
    this.receivedReconnect = true;
    // The initial work snapshot starts alongside the stream so an unavailable
    // stream cannot hide existing locks. Retry a failed initial read at handshake.
    if (startupWork) void startupWork.then(ok => { if (!ok) return this.hydrateWork(); }).catch(() => {});
    else void this.hydrateWork().catch(() => {});
    for (const fn of this.rehydrators) fn(!!startupWork);
  }
  async prepare(
    references: Partial<AgentTargetContext> = {},
  ): Promise<AgentTargetContext> {
    // Capture focus before the first asynchronous save. A later focus change never retargets this message.
    const targets = [...this.surfaces.values()].map((surface) => ({
      surface,
      context: surface.context(),
    }));
    const context = structuredClone(
      Object.assign({}, ...targets.map((t) => t.context), references),
    ) as AgentTargetContext;
    const saved = await Promise.all(
      targets.map((t) => t.surface.flush(context)),
    );
    // The requested SQL may have become a separate draft during the save.
    // Follow that draft without sampling the newly focused tab or board.
    for (const result of saved) {
      if (result?.editorDocumentId && context.editorDocumentId)
        context.editorDocumentId = result.editorDocumentId;
      if (result?.jupyterNotebook && context.jupyterNotebook)
        context.jupyterNotebook = result.jupyterNotebook;
    }
    return context;
  }
}
export const ProjectSyncContext = createContext<ProjectSync | null>(null);
const Context = ProjectSyncContext;
export const useProjectSync = () => useContext(Context);
export function useOpenEditorTabs(): OpenEditorTab[] {
  const project = useProjectSync();
  const [tabs, setTabs] = useState<OpenEditorTab[]>(
    () => project?.editorTabs?.() || [],
  );
  useEffect(() => {
    const update = (next: OpenEditorTab[]) =>
      setTabs((current) =>
        JSON.stringify(current) === JSON.stringify(next) ? current : next,
      );
    update(project?.editorTabs?.() || []);
    return project?.subscribeEditorTabs?.(update);
  }, [project]);
  return tabs;
}
export function useProjectTargetContext() {
  const project = useProjectSync();
  const [context, setContext] = useState<AgentTargetContext>(
    () => project?.context() || {},
  );
  useEffect(() => {
    const update = (next: AgentTargetContext) =>
      setContext((current) =>
        JSON.stringify(current) === JSON.stringify(next) ? current : next,
      );
    update(project?.context() || {});
    return project?.subscribeContext(update);
  }, [project]);
  return context;
}
export function ProjectSyncProvider({
  workspaceId,
  initialEventCursor,
  reloadRequired = false,
  children,
}: {
  workspaceId: string;
  initialEventCursor: number;
  reloadRequired?: boolean;
  children: ReactNode;
}) {
  const sync = useMemo(() => new ProjectSync(), [workspaceId]);
  const [connected, setConnected] = useState(true);
  useEffect(() => {
    if (reloadRequired) return;
    let active = true;
    let stream: AbortController | undefined;
    // The initial UI reads current state after opening the session. Replaying
    // older editor updates here would briefly reopen already closed documents.
    let cursor = initialEventCursor;
    let startupWork: Promise<boolean> | undefined = sync.hydrateWork().then(() => true, () => false);
    const restarted = (event: Event) => {
      const eventCursor = (event as CustomEvent<number>).detail;
      // Events are persisted in the workspace. Keep unseen events across the
      // restart and recover if the server has pruned its whole event log.
      if (Number.isSafeInteger(eventCursor)) cursor = Math.min(cursor, eventCursor);
      startupWork = undefined;
      sync.resetWorkRevision();
      stream?.abort();
    };
    window.addEventListener(localInstanceRestarted, restarted);
    const reconnect = async () => {
      while (active) {
        stream = new AbortController();
        const { signal } = stream;
        let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
        try {
          const response = await openEventStream(cursor, signal);
          reader = response.body?.getReader();
          signal.throwIfAborted();
          if (!reader) throw new Error("Поток событий недоступен");
          setConnected(true);
          sync.rehydrate(startupWork);
          startupWork = undefined;
          const frames = new ProjectEventReader(setMemoryPressure);
          const decoder = new TextDecoder();
          while (!signal.aborted) {
            const { value, done } = await reader.read();
            signal.throwIfAborted();
            if (done) throw new Error("Связь прервалась");
            const parsed = frames.push(decoder.decode(value, { stream: true }), cursor);
            cursor = parsed.cursor;
            for (const event of parsed.events) sync.emit(event);
          }
        } catch {
          if (!signal.aborted) setConnected(false);
        } finally {
          await reader?.cancel().catch(() => {});
        }
        if (signal.aborted) continue;
        await new Promise<void>((resolve) => {
          const resume = () => {
            clearTimeout(timer);
            signal.removeEventListener("abort", resume);
            resolve();
          };
          const timer = setTimeout(resume, 1500);
          signal.addEventListener("abort", resume, { once: true });
        });
      }
    };
    void reconnect();
    return () => {
      active = false;
      stream?.abort();
      window.removeEventListener(localInstanceRestarted, restarted);
    };
  }, [sync, reloadRequired, initialEventCursor]);
  return (
    <Context.Provider value={sync}>
      {!connected && !reloadRequired && (
        <div className="project-connection-status" role="status">
          Переподключаемся к проекту…
        </div>
      )}
      {children}
    </Context.Provider>
  );
}
