import { z } from "zod";
import type { AgentWindow } from "../shared/agent-windows";
import type { SearchGroupKey } from "../shared/workspace-search";
import { isMarkdownFile } from "../shared/markdown-result";
import { isSqlProjectFile, projectPathContains } from "./project-file-drafts";

const field = z.string().min(1);
const documentSchema = z.union([
  z.object({ kind: z.enum(["board", "presentation"]), id: field, name: field }),
  z.object({ kind: z.literal("query"), id: field, path: field }),
  z.object({ kind: z.literal("file"), path: field }),
  z.object({
    kind: z.enum(["notebook", "remote-file"]),
    connectionId: field,
    path: field,
  }),
]);
export type ClosedDocument = z.infer<typeof documentSchema>;

function key(doc: ClosedDocument) {
  if ("connectionId" in doc)
    return JSON.stringify([doc.connectionId, doc.path]);
  if ("path" in doc) return "file:" + doc.path;
  return doc.kind + ":" + doc.id;
}

function groupFor(doc: ClosedDocument): SearchGroupKey {
  switch (doc.kind) {
    case "board":
      return "boards";
    case "presentation":
      return "presentations";
    case "notebook":
      return "notebooks";
    case "query":
      return "sql";
    default:
      if (isSqlProjectFile(doc.path)) return "sql";
      return isMarkdownFile(doc.path) ? "markdown" : "files";
  }
}

export function closedDocumentPreview(doc: ClosedDocument) {
  const title = "name" in doc ? doc.name : doc.path.split("/").pop()!;
  const subtitle =
    "path" in doc
      ? "connectionId" in doc
        ? "Jupyter · " + doc.path
        : doc.path
      : doc.kind === "board"
        ? "Доска"
        : "Презентация";
  return {
    key: key(doc),
    group: groupFor(doc),
    title,
    subtitle,
    document: doc,
  };
}

// A bounded history per workspace and browser tab. Keep references only, never
// draft text, query results, connection details or the contents of a notebook.
export function closedDocuments(workspaceId: string) {
  const storageKey = "miracle:closed-documents:" + workspaceId;
  const limit = 12;
  let entries: ClosedDocument[] = [];
  try {
    entries = documentSchema
      .array()
      .max(limit)
      .parse(JSON.parse(sessionStorage.getItem(storageKey) ?? "[]"));
  } catch {
    // Invalid or unavailable session storage starts an in-memory history.
  }
  function save(next: ClosedDocument[]) {
    entries = next.slice(0, limit);
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(entries));
    } catch {
      // The launcher still works without browser storage.
    }
  }
  return {
    remember(doc: ClosedDocument) {
      save([doc, ...entries.filter((item) => key(item) !== key(doc))]);
    },
    suggestions(open: AgentWindow[], connectionId?: string) {
      return entries
        .filter((doc) => {
          if ("connectionId" in doc && doc.connectionId !== connectionId)
            return false;
          return !open.some((tab) => {
            if ("connectionId" in doc)
              return (
                tab.connectionId === doc.connectionId && tab.path === doc.path
              );
            if ("path" in doc)
              return (
                (!tab.connectionId && tab.path === doc.path) ||
                (doc.kind === "query" && tab.queryId === doc.id)
              );
            return tab.kind === doc.kind && tab.documentId === doc.id;
          });
        })
        .slice(0, 2);
    },
    changePath(path: string, next?: string, connectionId?: string) {
      save(
        entries.flatMap((doc) => {
          if (
            !("path" in doc) ||
            ("connectionId" in doc ? doc.connectionId : undefined) !==
              connectionId ||
            !projectPathContains(path, doc.path)
          )
            return [doc];
          return next
            ? [{ ...doc, path: next + doc.path.slice(path.length) }]
            : [];
        }),
      );
    },
    forgetCanvas(id: string) {
      save(entries.filter((doc) => !("name" in doc) || doc.id !== id));
    },
  };
}
