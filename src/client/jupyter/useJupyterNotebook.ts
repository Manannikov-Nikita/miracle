import { useEffect, useMemo, useRef, useState } from "react";
import type {
  JupyterCell,
  JupyterConnection,
  JupyterCompletion,
  JupyterConnectionInput,
  JupyterExecution,
  JupyterKernelSpec,
  JupyterNotebook,
  JupyterNotebookModel,
  JupyterNotebookChange,
} from "../../shared/jupyter";
import { api } from "../api";

const connections = "/api/jupyter/connections";

export function connectionPath(id: string) {
  return `${connections}/${encodeURIComponent(id)}`;
}

function post(body: unknown): RequestInit {
  return { method: "POST", body: JSON.stringify(body) };
}

function dropConnection(id: string) {
  return api(connectionPath(id), { method: "DELETE", keepalive: true });
}

export const sourceText = (source: JupyterCell["source"]) =>
  Array.isArray(source) ? source.join("") : source;

function validateNotebook(model: JupyterNotebookModel) {
  const notebook = model.content;
  if (
    model.type !== "notebook" ||
    typeof model.path !== "string" ||
    typeof model.name !== "string" ||
    typeof model.last_modified !== "string" ||
    notebook?.nbformat !== 4 ||
    !notebook.metadata ||
    !Array.isArray(notebook.cells) ||
    !notebook.cells.every(
      (cell) =>
        cell &&
        typeof cell.cell_type === "string" &&
        (typeof cell.source === "string" ||
          (Array.isArray(cell.source) &&
            cell.source.every((line) => typeof line === "string"))) &&
        (cell.execution_count == null ||
          Number.isInteger(cell.execution_count)) &&
        (cell.outputs === undefined || Array.isArray(cell.outputs)),
    )
  ) {
    throw new Error("Поддерживаются ноутбуки в формате Jupyter nbformat 4.");
  }
}

async function readNotebook(base: string, path: string, signal?: AbortSignal) {
  const model = await api<JupyterNotebookModel>(
    base + "/contents?path=" + encodeURIComponent(path),
    { signal },
  );
  validateNotebook(model);
  return model;
}

function withKernel(
  content: JupyterNotebook,
  spec: JupyterKernelSpec,
): JupyterNotebook {
  return {
    ...content,
    metadata: {
      ...content.metadata,
      kernelspec: {
        ...content.metadata.kernelspec,
        name: spec.name,
        display_name: spec.displayName,
        language: "python",
      },
    },
  };
}

export function useJupyterNotebook(workspaceId: string) {
  const scope = useMemo(
    () => ({
      active: true,
      connectionId: "",
      kernelId: "",
      starting: null as Promise<string> | null,
    }),
    [workspaceId],
  );
  const [connection, setConnection] = useState<
    (JupyterConnection & { host: string }) | null
  >(null);
  const [document, setDocument] = useState<JupyterNotebookModel | null>(null);
  const [savedContent, setSavedContent] = useState<JupyterNotebook | null>(
    null,
  );
  const [kernelName, setKernelName] = useState("");
  const [busy, setBusy] = useState("");
  const [runningCell, setRunningCell] = useState<number | null>(null);
  const [failure, setFailure] = useState<{
    kind: string;
    message: string;
  } | null>(null);
  const [revision, setRevision] = useState(0);
  const [checkRemote, setCheckRemote] = useState<{
    id: string;
    path: string;
  } | null>(null);
  const [remoteNotice, setRemoteNotice] = useState("");
  const localEditVersion = useRef(0);
  const operation = useRef<symbol | null>(null);
  const dirty = Boolean(document && document.content !== savedContent);
  const base = connection ? connectionPath(connection.id) : "";

  useEffect(() => {
    scope.active = true;
    operation.current = null;
    setBusy("");
    setFailure(null);
    setRemoteNotice("");
    setCheckRemote(null);
    setConnection(null);
    setDocument(null);
    setSavedContent(null);
    setRunningCell(null);
    setKernelName("");
    function release() {
      if (scope.connectionId)
        void dropConnection(scope.connectionId).catch(() => {});
      scope.connectionId = "";
      scope.kernelId = "";
    }
    const pageHide = (event: PageTransitionEvent) => {
      if (!event.persisted) release();
    };
    window.addEventListener("pagehide", pageHide);
    return () => {
      scope.active = false;
      window.removeEventListener("pagehide", pageHide);
      release();
    };
  }, [scope]);

  const path = document?.path;
  const lastModified = document?.last_modified;
  useEffect(() => {
    if (
      !checkRemote ||
      connection?.id !== checkRemote.id ||
      path !== checkRemote.path ||
      busy
    )
      return;
    const controller = new AbortController();
    const { signal } = controller;
    const editVersion = localEditVersion.current;
    void readNotebook(base, path, signal)
      .then((model) => {
        if (signal.aborted) return;
        if (model.last_modified === lastModified) {
          setRemoteNotice("");
        } else if (
          dirty ||
          operation.current ||
          editVersion !== localEditVersion.current
        ) {
          setRemoteNotice(
            "Ноутбук изменён на сервере. В редакторе остаются ваши правки.",
          );
        } else {
          setDocument(model);
          setSavedContent(model.content);
          setRemoteNotice("");
        }
      })
      .catch((error) => {
        if (!signal.aborted)
          setRemoteNotice(
            "Не удалось загрузить изменения ноутбука. " +
              (error instanceof Error ? error.message : String(error)),
          );
      })
      .finally(() => {
        if (!signal.aborted) setCheckRemote(null);
      });
    return () => controller.abort();
  }, [checkRemote, connection?.id, path, lastModified, base, dirty, busy]);

  function onRemoteChange(id: string, change?: JupyterNotebookChange) {
    if (connection?.id !== id) return;
    if (!change || change.created) setRevision((current) => current + 1);
    if (
      path &&
      (!change ||
        (change.path === path && change.lastModified !== lastModified))
    ) {
      setCheckRemote({ id, path });
    }
  }

  async function reloadRemote() {
    if (
      !document ||
      operation.current ||
      (dirty &&
        !window.confirm(
          "Загрузить версию с сервера и заменить несохранённые изменения?",
        ))
    )
      return;
    return perform("reload", async () => {
      const model = await readNotebook(base, document.path);
      if (!scope.active) return;
      setDocument(model);
      setSavedContent(model.content);
      setRemoteNotice("");
      setCheckRemote(null);
    });
  }

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  function mayReplace() {
    return (
      !dirty ||
      window.confirm(
        "В ноутбуке есть несохранённые изменения. Закрыть его без сохранения?",
      )
    );
  }

  async function perform(kind: string, work: () => Promise<void>) {
    if (operation.current) return false;
    const ticket = Symbol(kind);
    operation.current = ticket;
    setBusy(kind);
    setFailure(null);
    try {
      await work();
      return scope.active;
    } catch (e) {
      if (scope.active)
        setFailure({
          kind,
          message: e instanceof Error ? e.message : String(e),
        });
      return false;
    } finally {
      if (scope.active && operation.current === ticket) {
        operation.current = null;
        setBusy("");
        setRunningCell(null);
      }
    }
  }

  async function connect(input: JupyterConnectionInput) {
    if (connection) return false;
    return perform("connect", async () => {
      const connected = await api<JupyterConnection>(connections, post(input));
      if (!scope.active) {
        await dropConnection(connected.id);
        return;
      }
      scope.connectionId = connected.id;
      setConnection({ ...connected, host: input.sshHost });
    });
  }

  async function disconnect() {
    if (!connection || operation.current || !mayReplace()) return false;
    return perform("disconnect", async () => {
      await dropConnection(connection.id);
      if (!scope.active) return;
      scope.connectionId = "";
      scope.kernelId = "";
      setConnection(null);
      setDocument(null);
      setSavedContent(null);
      setRemoteNotice("");
      setCheckRemote(null);
      setKernelName("");
    });
  }

  async function ensureKernel(path: string, name: string) {
    if (scope.kernelId) return scope.kernelId;
    if (!scope.starting) {
      scope.starting = api<{ id: string }>(
        base + "/kernels",
        post({ name, path }),
      )
        .then((kernel) => {
          if (scope.active && scope.connectionId) scope.kernelId = kernel.id;
          return kernel.id;
        })
        .finally(() => {
          scope.starting = null;
        });
    }
    return scope.starting;
  }

  async function complete(
    code: string,
    cursorPos: number,
    explicit: boolean,
    signal: AbortSignal,
  ) {
    if (
      !document ||
      !kernelName ||
      !scope.active ||
      operation.current ||
      signal.aborted ||
      (!explicit && !scope.kernelId)
    )
      return null;
    const kernel = await ensureKernel(document.path, kernelName);
    if (
      !scope.active ||
      scope.kernelId !== kernel ||
      operation.current ||
      signal.aborted
    )
      return null;
    return api<JupyterCompletion>(
      base + "/kernels/" + encodeURIComponent(kernel) + "/complete",
      { ...post({ code, cursorPos }), signal },
    );
  }

  async function releaseKernel() {
    // An explicit completion may have requested the first kernel just before a
    // notebook or kernel switch. Release that kernel before changing documents.
    if (scope.starting) await scope.starting.catch(() => {});
    if (!scope.kernelId) return;
    await api(`${base}/kernels/${encodeURIComponent(scope.kernelId)}`, {
      method: "DELETE",
    });
    scope.kernelId = "";
  }

  async function closeNotebook() {
    if (!document || operation.current || !mayReplace()) return false;
    return perform("close", async () => {
      await releaseKernel();
      if (!scope.active) return;
      setDocument(null);
      setSavedContent(null);
      setRemoteNotice("");
      setCheckRemote(null);
      setKernelName("");
    });
  }

  async function loadNotebook(path: string, create = false) {
    if (!connection || operation.current) return false;
    if (!create && document?.path === path) return true;
    if (!mayReplace()) return false;
    return perform(create ? "create" : "open", async () => {
      const model = create
        ? await api<JupyterNotebookModel>(base + "/contents", post({ path }))
        : await readNotebook(base, path);

      if (create && scope.active) setRevision((value) => value + 1);
      if (create) validateNotebook(model);
      if (!scope.active) return;
      await releaseKernel();
      if (!scope.active) return;
      setDocument(model);
      setSavedContent(model.content);
      setRemoteNotice("");
      setCheckRemote(null);
      const preferred = model.content.metadata.kernelspec?.name;
      setKernelName(
        connection.kernels.find((spec) => spec.name === preferred)?.name ??
          connection.kernels[0]?.name ??
          "",
      );
    });
  }

  async function chooseKernel(name: string) {
    const spec = connection?.kernels.find((item) => item.name === name);
    if (!document || !spec || name === kernelName || operation.current) return;
    if (
      scope.kernelId &&
      !window.confirm("Сменить ядро? Переменные текущего ядра будут потеряны.")
    )
      return;
    await perform("kernel", async () => {
      await releaseKernel();
      if (!scope.active) return;
      setKernelName(name);
      if (document.writable !== false) {
        setDocument({
          ...document,
          content: withKernel(document.content, spec),
        });
      }
    });
  }

  function editCell(index: number, source: string) {
    if (operation.current) return;
    localEditVersion.current++;
    setDocument((doc) => {
      const cell = doc?.content.cells[index];
      if (
        !doc ||
        doc.writable === false ||
        !cell ||
        sourceText(cell.source) === source
      )
        return doc;
      const cells = [...doc.content.cells];
      cells[index] =
        cell.cell_type === "code"
          ? { ...cell, source, execution_count: null, outputs: [] }
          : { ...cell, source };
      return { ...doc, content: { ...doc.content, cells } };
    });
  }

  function addCell() {
    if (operation.current) return;
    localEditVersion.current++;
    const cell: JupyterCell = {
      cell_type: "code",
      ...(document && document.content.nbformat_minor >= 5
        ? { id: crypto.randomUUID() }
        : {}),
      source: "",
      metadata: {},
      execution_count: null,
      outputs: [],
    };
    setDocument((doc) =>
      doc && doc.writable !== false
        ? {
            ...doc,
            content: { ...doc.content, cells: [...doc.content.cells, cell] },
          }
        : doc,
    );
  }

  async function runCell(index: number) {
    const cell = document?.content.cells[index];
    if (!document || cell?.cell_type !== "code" || !kernelName || !connection)
      return;
    await perform("execute", async () => {
      setRunningCell(index);
      const kernel = await ensureKernel(document.path, kernelName);
      if (!scope.active) return;
      const result = await api<JupyterExecution>(
        `${base}/kernels/${encodeURIComponent(kernel)}/execute`,
        post({ code: sourceText(cell.source) }),
      );
      if (!scope.active) return;
      const cells = document.content.cells.map((existing, i) =>
        i === index
          ? {
              ...existing,
              outputs: result.outputs,
              execution_count: result.executionCount,
            }
          : existing,
      );
      const spec = connection.kernels.find((item) => item.name === kernelName);
      const content = {
        ...(spec ? withKernel(document.content, spec) : document.content),
        cells,
      };
      setDocument({ ...document, content });
      if (document.writable === false) setSavedContent(content);
    });
  }

  async function interrupt() {
    if (!scope.kernelId || busy !== "execute") return;
    try {
      await api(
        `${base}/kernels/${encodeURIComponent(scope.kernelId)}/interrupt`,
        post({}),
      );
    } catch (e) {
      if (scope.active)
        setFailure({
          kind: "execute",
          message: e instanceof Error ? e.message : String(e),
        });
    }
  }

  async function save() {
    if (!document || document.writable === false || operation.current)
      return false;
    if (!dirty) return true;
    return perform("save", async () => {
      const result = await api<{ lastModified: string }>(base + "/contents", {
        method: "PUT",
        body: JSON.stringify({
          path: document.path,
          content: document.content,
          expectedLastModified: document.last_modified,
        }),
      });
      if (!scope.active) return;
      setDocument({ ...document, last_modified: result.lastModified });
      setSavedContent(document.content);
    });
  }

  return {
    connection,
    document,
    busy,
    error: failure?.message ?? "",
    errorKind: failure?.kind,
    dirty,
    revision,
    remoteNotice,
    onRemoteChange,
    reloadRemote,
    kernelName,
    runningCell,
    connect,
    disconnect,
    closeNotebook,
    openNotebook: (path: string) => loadNotebook(path),
    createNotebook: (directory: string) => loadNotebook(directory, true),
    chooseKernel,
    complete,
    editCell,
    addCell,
    runCell,
    save,
    interrupt,
  };
}

export type NotebookWorkspace = ReturnType<typeof useJupyterNotebook>;
