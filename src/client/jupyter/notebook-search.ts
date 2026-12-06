import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { connectionPath } from "./useJupyterNotebook";
import type { NotebookWorkspace } from "./useJupyterNotebook";
import type { JupyterEntry, JupyterNotebookModel } from "../../shared/jupyter";
import { prepareSearchQuery } from "../../shared/search-relevance";
import {
  notebookNameResult,
  notebookCellResults,
} from "../../shared/notebook-search";
import type {
  NotebookSearchTarget,
  SearchResult,
} from "../../shared/workspace-search";
import { sourceText } from "../../shared/notebook-cells";

export interface NotebookDirectoryListing {
  connectionId: string;
  entries: Pick<JupyterEntry, "name" | "path">[];
}
export interface NotebookSearchContext {
  connectionId: string;
  host: string;
  document: JupyterNotebookModel | null;
  cellKeys: string[];
  dirty: boolean;
  otherDocument?: Pick<
    NotebookSearchContext,
    "document" | "cellKeys" | "dirty"
  >;
  directory?: NotebookDirectoryListing;
}

const limit = 40;

/** Search only models already available in this browser: a directory listing and the live cell drafts. */
export function searchNotebooks(context: NotebookSearchContext, query: string) {
  const prepared = prepareSearchQuery(query);
  function* matches() {
    const { host, connectionId } = context;
    function byName(entry: Pick<JupyterEntry, "path" | "name">) {
      return notebookNameResult(
        host,
        { kind: "notebook", connectionId, path: entry.path },
        entry.name,
        prepared,
      );
    }
    const openPaths = new Set<string>();
    for (const draft of [context, context.otherDocument]) {
      const doc = draft?.document;
      if (!draft || !doc || openPaths.has(doc.path)) continue;
      openPaths.add(doc.path);
      const byTitle = byName(doc);
      if (byTitle) yield byTitle;
      for (const [index, cell] of doc.content.cells.entries()) {
        yield* notebookCellResults(
          host,
          {
            kind: "notebook",
            connectionId,
            path: doc.path,
            cellKey: draft.cellKeys[index],
          },
          doc.name,
          index,
          sourceText(cell.source),
          prepared,
        );
      }
    }
    if (context.directory?.connectionId === connectionId) {
      for (const entry of context.directory.entries) {
        if (openPaths.has(entry.path)) continue;
        const byTitle = byName(entry);
        if (byTitle) yield byTitle;
      }
    }
  }
  const items: SearchResult[] = [];
  for (const result of matches()) {
    if (items.length === limit) return { items, more: true };
    items.push(result);
  }
  return { items, more: false };
}

export async function openNotebookSearchResult(
  workspace: NotebookWorkspace,
  target: NotebookSearchTarget,
) {
  if (target.connectionId !== workspace.connection?.id)
    throw new Error("Подключение Jupyter изменилось. Повторите поиск.");
  if (target.path === workspace.document?.path) return;
  if (workspace.dirty)
    throw new Error(
      "Сохраните изменения в открытом ноутбуке перед переходом к другому.",
    );
  if (!(await workspace.openNotebook(target.path)))
    throw new Error(
      "Не удалось открыть найденный ноутбук. Проверьте подключение и доступ к файлу.",
    );
}

type RemoteResults = { items: SearchResult[]; incomplete: boolean };
export function useNotebookSearch(
  context: NotebookSearchContext | undefined,
  query: string,
  retry: number,
) {
  const local = useMemo(
    () => (query && context ? searchNotebooks(context, query) : undefined),
    [context, query],
  );
  const connectionId = context?.connectionId;
  const openPath = context?.document?.path;
  const [response, setResponse] = useState<
    (RemoteResults & { scope: string }) | null
  >(null);
  const scope = JSON.stringify([connectionId, openPath, query, retry]);
  const remote = response?.scope === scope ? response : null;

  useEffect(() => {
    if (!connectionId || !query) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ q: query });
    if (openPath) params.set("excludePath", openPath);
    const url = connectionPath(connectionId) + "/search?" + params;
    async function read() {
      let result: RemoteResults;
      try {
        result = await api<RemoteResults>(url, { signal: controller.signal });
      } catch {
        result = { items: [], incomplete: true };
      }
      if (!controller.signal.aborted) setResponse({ ...result, scope });
    }
    void read();
    return () => {
      controller.abort();
      setResponse(null);
    };
  }, [scope, query, connectionId, openPath]);

  const items = [...(local?.items ?? [])];
  const known = new Set(items.map((item) => item.key));
  for (const result of remote?.items ?? []) {
    const { target } = result;
    if (
      target.kind !== "notebook" ||
      target.connectionId !== connectionId ||
      target.path === openPath ||
      target.path === context?.otherDocument?.document?.path ||
      known.has(result.key)
    )
      continue;
    items.push(result);
    known.add(result.key);
  }
  return {
    items,
    limited: local?.more,
    incomplete: remote?.incomplete,
    pending: Boolean(query && connectionId && !remote),
  };
}
