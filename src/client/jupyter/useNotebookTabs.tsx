import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  JupyterEntry,
  JupyterNotebookModel,
  JupyterNotebookRename,
  JupyterProfile,
} from "../../shared/jupyter";
import { api } from "../api";
import { prepareNotebook } from "./notebook-output-memory";
import {
  connectionPath,
  useJupyterConnection,
  type NotebookConnection,
} from "./useJupyterConnection";
import {
  readNotebook,
  useNotebookEditor,
  validateNotebook,
  withConnection,
} from "./useJupyterNotebook";

type Column = 0 | 1;
type Editor = ReturnType<typeof useNotebookEditor>;
type Tab = {
  key: string;
  path: string;
  column: Column;
  initial?: JupyterNotebookModel;
};
type PendingRename = {
  id: string;
  from: string;
  to: string;
  version: string;
  confirmed?: JupyterNotebookRename;
};

// Keep the document and kernel mounted under the same key as the tab moves.
const NotebookController = memo(function NotebookController({
  tabKey,
  session,
  path,
  initial,
  publish,
}: {
  tabKey: string;
  session: NotebookConnection;
  path: string;
  initial?: JupyterNotebookModel;
  publish: (tabKey: string, editor: Editor) => void;
}) {
  const editor = useNotebookEditor(session, initial);
  useLayoutEffect(() => publish(tabKey, editor));
  useEffect(() => {
    if (!initial) void editor.openNotebook(path);
  }, []);
  return null;
});

export function useNotebookTabs(
  workspaceId: string,
  profiles?: readonly JupyterProfile[],
  onRenamed?: (id: string, change: JupyterNotebookRename) => void,
) {
  const currentSession = useJupyterConnection(workspaceId, profiles);
  const { scope } = currentSession;
  // Controller identity survives moving a tab and changing its remote filename.
  const session = useMemo(
    () => currentSession,
    [scope, scope.connection, scope.busy, scope.failure],
  );
  const connection = scope.connection;
  const emptyLayout = (): {
    tabs: Tab[];
    selected: [string | null, string | null];
  } => ({
    tabs: [],
    selected: [null, null],
  });
  const [layout, setLayout] = useState(emptyLayout);
  const { tabs, selected } = layout;
  const latestLayout = useRef(layout);
  function updateLayout(next: typeof layout) {
    latestLayout.current = next;
    setLayout(next);
  }
  const opening = useRef(new Set<{ path: string; moved: boolean }>());
  const pendingRenames = useRef(new Set<PendingRename>());
  const lastRename = useRef("");
  const renameListener = useRef(onRenamed);
  renameListener.current = onRenamed;
  const [controllersByKey, setControllersByKey] = useState<Map<string, Editor>>(
    () => new Map(),
  );
  const editors = useMemo(() => {
    const byPath = new Map<string, Editor>();
    for (const tab of tabs) {
      const editor = controllersByKey.get(tab.key);
      if (editor) byPath.set(tab.path, editor);
    }
    return byPath;
  }, [tabs, controllersByKey]);
  const latestControllers = useRef(controllersByKey);
  latestControllers.current = controllersByKey;
  function editorAt(path: string) {
    const tab = latestLayout.current.tabs.find((item) => item.path === path);
    return tab && latestControllers.current.get(tab.key);
  }
  const [revision, setRevision] = useState(0);
  const creating = useRef(false);
  const idle = useNotebookEditor(session);
  const allEditors = [idle, ...editors.values()];
  useEffect(() => {
    updateLayout(emptyLayout());
    lastRename.current = "";
    setControllersByKey(new Map());
  }, [workspaceId, connection?.id]);
  const publish = useCallback((key: string, editor: Editor) => {
    setControllersByKey((current) => new Map(current).set(key, editor));
  }, []);

  function open(
    path: string,
    column: Column,
    move: boolean,
    initial?: JupyterNotebookModel,
  ) {
    const current = latestLayout.current;
    const existing = current.tabs.find((tab) => tab.path === path);
    const destination = move ? column : (existing?.column ?? column);
    const nextTabs = !existing
      ? [
          ...current.tabs,
          { key: crypto.randomUUID(), path, column: destination, initial: initial && prepareNotebook(initial) },
        ]
      : existing.column !== destination
        ? current.tabs.map((tab) =>
            tab.path === path ? { ...tab, column: destination } : tab,
          )
        : current.tabs;
    const nextSelected: [string | null, string | null] = [...current.selected];
    nextSelected[destination] = path;
    if (
      existing &&
      existing.column !== destination &&
      nextSelected[existing.column] === path
    ) {
      nextSelected[existing.column] =
        nextTabs.filter((tab) => tab.column === existing.column).at(-1)?.path ??
        null;
    }
    updateLayout({ tabs: nextTabs, selected: nextSelected });
    return destination;
  }
  async function openFromExplorer(
    path: string,
    column: Column,
    signal: AbortSignal,
  ) {
    if (!connection) return false;
    const request = { path, moved: false };
    opening.current.add(request);
    try {
      const existing = latestLayout.current.tabs.some(
        (tab) => tab.path === path,
      );
      let model: JupyterNotebookModel | undefined;
      if (existing) {
        const editor = editorAt(path);
        if (
          editor?.document?.path !== path &&
          !(await editor?.openNotebook(path))
        )
          return false;
      } else {
        model = await readNotebook(connectionPath(connection.id), path, signal);
      }
      signal.throwIfAborted();
      if (
        request.moved ||
        !scope.active ||
        scope.connection?.id !== connection.id
      )
        return false;
      open(path, column, true, model);
      return true;
    } catch (error) {
      if (request.moved) return false;
      throw error;
    } finally {
      opening.current.delete(request);
    }
  }
  function applyRename(id: string, change: JupyterNotebookRename) {
    const { previousPath, path } = change;
    if (!scope.active || scope.connection?.id !== id || previousPath === path)
      return;
    for (const request of pendingRenames.current) {
      if (
        request.id === id &&
        request.from === previousPath &&
        request.to === path &&
        request.version === change.previousLastModified
      )
        request.confirmed = change;
    }
    // Both the mutation response and the project event carry the same rename.
    const signature = JSON.stringify([
      id,
      previousPath,
      path,
      change.previousLastModified,
      change.lastModified,
    ]);
    if (lastRename.current === signature) return;
    lastRename.current = signature;
    renameListener.current?.(id, change);
    for (const request of opening.current) {
      if (request.path === previousPath) request.moved = true;
    }
    const current = latestLayout.current;
    const sourceTab = current.tabs.find((tab) => tab.path === previousPath);
    const source = sourceTab && latestControllers.current.get(sourceTab.key);
    if (current.tabs.some((tab) => tab.path === path)) {
      // Another client can move a file onto the path of a deleted local draft.
      // Keep both drafts available and recheck the file now at the destination.
      source?.onRemoteChange(id, { path: previousPath, deleted: true });
      editorAt(path)?.onRemoteChange(id, change);
      return;
    }
    if (!sourceTab) return;
    const loaded = source?.followRename(change);
    const renamed = current.tabs.map((tab) => {
      if (tab !== sourceTab) return tab;
      // An empty controller may still be fetching the old path. Start it
      // afresh at the new path, preserving every already loaded editor.
      return loaded
        ? { ...tab, path }
        : { key: crypto.randomUUID(), column: tab.column, path };
    });
    const selectedPath = (column: Column) =>
      current.selected[column] === previousPath
        ? path
        : current.selected[column];
    updateLayout({
      tabs: renamed,
      selected: [selectedPath(0), selectedPath(1)],
    });
    if (!loaded)
      setControllersByKey((current) => {
        const next = new Map(current);
        next.delete(sourceTab.key);
        return next;
      });
  }
  async function rename(
    path: string,
    name: string,
    expectedLastModified?: string,
  ) {
    if (!connection || !scope.active || scope.connection !== connection)
      throw new Error("Соединение с Jupyter закрыто.");
    const target = path.slice(0, path.lastIndexOf("/") + 1) + name;
    if (
      target !== path &&
      latestLayout.current.tabs.some((tab) => tab.path === target)
    )
      throw new Error(
        "Ноутбук с таким именем уже открыт. Выберите другое имя.",
      );
    const connectionId = connection.id;
    const base = connectionPath(connectionId) + "/contents";
    const editor = editorAt(path);
    if (editor?.document?.path === path) return editor.withRename(path, send);
    return send(expectedLastModified);

    async function send(version?: string) {
      if (!version) {
        const params = new URLSearchParams({ path, content: "0" });
        const metadata = await api<JupyterEntry>(base + "?" + params);
        if (
          metadata.type !== "notebook" ||
          metadata.path !== path ||
          !metadata.last_modified
        )
          throw new Error(
            "Не удалось получить версию ноутбука. Обновите каталог Jupyter.",
          );
        version = metadata.last_modified;
      }
      if (!scope.active || scope.connection !== connection)
        throw new Error("Соединение с Jupyter закрыто.");
      const request: PendingRename = {
        id: connectionId,
        from: path,
        to: target,
        version,
      };
      pendingRenames.current.add(request);
      try {
        const change = await api<JupyterNotebookRename>(base, {
          method: "PATCH",
          body: JSON.stringify({ path, name, expectedLastModified: version }),
        });
        // The stream can deliver this rename and later changes before the HTTP
        // response. Applying it again would move the tab back in time.
        if (!request.confirmed) applyRename(connectionId, change);
        return change;
      } catch (error) {
        if (request.confirmed) return request.confirmed;
        throw error;
      } finally {
        pendingRenames.current.delete(request);
      }
    }
  }
  async function create(directory: string) {
    if (!connection || creating.current) return;
    creating.current = true;
    try {
      const model = await api<JupyterNotebookModel>(
        connectionPath(connection.id) + "/contents",
        {
          method: "POST",
          body: JSON.stringify({ path: directory }),
        },
      );
      if (scope.active && scope.connection === connection) {
        validateNotebook(model);
        setRevision((r) => r + 1);
        return model;
      }
    } finally {
      creating.current = false;
    }
  }
  async function close(path: string) {
    const key = latestLayout.current.tabs.find((tab) => tab.path === path)?.key;
    const editor = editorAt(path);
    // A just-mounted controller can still be opening its first model. There is
    // no editable document or running cell yet, so a newer file can replace it.
    if (editor?.busy && (editor.busy !== "open" || editor.document))
      return false;
    if (editor?.document && !(await editor.closeNotebook())) return false;
    const current = latestLayout.current;
    const closing = current.tabs.find((tab) => tab.key === key);
    if (!closing) return true;
    const remaining = current.tabs.filter((tab) => tab !== closing);
    const afterClose = (column: Column) =>
      current.selected[column] === closing.path
        ? (remaining.filter((tab) => tab.column === column).at(-1)?.path ??
          null)
        : current.selected[column];
    updateLayout({ tabs: remaining, selected: [afterClose(0), afterClose(1)] });
    setControllersByKey((current) => {
      const next = new Map(current);
      if (key) next.delete(key);
      return next;
    });
    return true;
  }
  function workspace(path: string | null) {
    const editor = (path && editors.get(path)) || idle;
    const value = withConnection(editor, session, allEditors);
    return { ...value, revision: value.revision + revision };
  }
  const controllers =
    connection &&
    tabs.map((tab) => (
      <NotebookController
        key={tab.key}
        tabKey={tab.key}
        session={session}
        path={tab.path}
        initial={tab.initial}
        publish={publish}
      />
    ));
  return {
    controllers,
    selected,
    open,
    openFromExplorer,
    rename,
    applyRename,
    create,
    close,
    tabs,
    editors,
    workspace,
  };
}
