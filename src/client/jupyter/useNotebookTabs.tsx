import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { JupyterNotebookModel, JupyterProfile } from "../../shared/jupyter";
import { api } from "../api";
import {
  connectionPath,
  useJupyterConnection,
  type NotebookConnection,
} from "./useJupyterConnection";
import { useNotebookEditor, withConnection } from "./useJupyterNotebook";

type Column = 0 | 1;
type Editor = ReturnType<typeof useNotebookEditor>;
type Tab = { path: string; column: Column; initial?: JupyterNotebookModel };

// Keep the document and kernel mounted under the same key as the tab moves.
const NotebookController = memo(function NotebookController({
  session,
  path,
  initial,
  publish,
}: {
  session: NotebookConnection;
  path: string;
  initial?: JupyterNotebookModel;
  publish: (path: string, editor: Editor) => void;
}) {
  const editor = useNotebookEditor(session);
  useLayoutEffect(() => publish(path, editor));
  useEffect(() => {
    void editor.openNotebook(path, initial);
  }, [path, initial]);
  return null;
});

export function useNotebookTabs(workspaceId: string, profiles?: readonly JupyterProfile[]) {
  const currentSession = useJupyterConnection(workspaceId, profiles);
  const { scope } = currentSession;
  // Controllers are keyed by connection and path. A column change never reloads them.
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
  const [editors, setEditors] = useState<Map<string, Editor>>(() => new Map());
  const [revision, setRevision] = useState(0);
  const creating = useRef(false);
  const idle = useNotebookEditor(session);
  const allEditors = [idle, ...editors.values()];
  useEffect(() => {
    setLayout(emptyLayout());
    setEditors(new Map());
  }, [workspaceId, connection?.id]);
  const publish = useCallback((path: string, editor: Editor) => {
    setEditors((current) => new Map(current).set(path, editor));
  }, []);

  function open(
    path: string,
    column: Column,
    move: boolean,
    initial?: JupyterNotebookModel,
  ) {
    const target = move
      ? column
      : (tabs.find((tab) => tab.path === path)?.column ?? column);
    setLayout((current) => {
      const existing = current.tabs.find((tab) => tab.path === path);
      const destination = move ? column : (existing?.column ?? column);
      const nextTabs = !existing
        ? [...current.tabs, { path, column: destination, initial }]
        : existing.column !== destination
          ? current.tabs.map((tab) =>
              tab.path === path ? { ...tab, column: destination } : tab,
            )
          : current.tabs;
      const nextSelected: [string | null, string | null] = [
        ...current.selected,
      ];
      nextSelected[destination] = path;
      if (
        existing &&
        existing.column !== destination &&
        nextSelected[existing.column] === path
      ) {
        nextSelected[existing.column] =
          nextTabs.filter((tab) => tab.column === existing.column).at(-1)
            ?.path ?? null;
      }
      return { tabs: nextTabs, selected: nextSelected };
    });
    return target;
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
        setRevision((r) => r + 1);
        return model;
      }
    } finally {
      creating.current = false;
    }
  }
  async function close(path: string) {
    const editor = editors.get(path);
    if (editor?.busy || (editor?.document && !(await editor.closeNotebook())))
      return false;
    setLayout((current) => {
      const remaining = current.tabs.filter((tab) => tab.path !== path);
      const afterClose = (column: Column) =>
        current.selected[column] === path
          ? (remaining.filter((tab) => tab.column === column).at(-1)?.path ??
            null)
          : current.selected[column];
      return { tabs: remaining, selected: [afterClose(0), afterClose(1)] };
    });
    setEditors((current) => {
      const next = new Map(current);
      next.delete(path);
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
        key={JSON.stringify([connection.id, tab.path])}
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
    create,
    close,
    tabs,
    editors,
    workspace,
  };
}
