import { setImmediate } from "node:timers/promises";
import { projectMemory } from "./memory-budget.js";
import { extname } from "node:path";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Board } from "../shared/types.js";
import { boardCardSubtitle } from "../shared/canvas-search-text.js";
import {
  SEARCH_GROUPS,
  normalizeSearchText,
  searchSnippet,
  type SearchGroupKey,
  type SearchResponse,
  type SearchResult,
  type SearchTarget,
} from "../shared/workspace-search.js";
import { scanProjectTextFiles } from "./project-files.js";
import type { ProjectStore } from "./project-store.js";
import {
  findRelevantMatch,
  nameRelevance,
  prepareSearchQuery,
  relevanceScore,
  type PreparedSearchQuery,
} from "../shared/search-relevance.js";

type CanvasTarget = Extract<SearchTarget, { kind: "board" | "presentation" }>;
type Candidate = SearchResult & {
  rank: number;
  coverage: number;
  phrase: boolean;
};
const LIMIT = 20;
const MAX_INDEX_BYTES = 4 * 1024 * 1024;
type Address = Pick<CanvasTarget, "slideId" | "nodeId" | "edgeId" | "field">;
type IndexedText = {
  base: SearchResult;
  fields: { text: string; address?: Address }[];
  bytes: number;
};
// Keep only authored text and its location. The project still enumerates
// current IDs/revisions for every search, including while a cache is cold.
let searchIndexes = new WeakMap<ProjectStore, Map<string, IndexedText>>();
projectMemory.onPressure(() => {
  // An in-flight search can finish with its own generation, without
  // repopulating the index that subsequent searches will consult.
  searchIndexes = new WeakMap();
});

function compareRelevance(a: Candidate, b: Candidate) {
  return (
    b.coverage - a.coverage ||
    Number(b.phrase) - Number(a.phrase) ||
    a.rank - b.rank
  );
}
function bestResult(...candidates: (Candidate | undefined)[]) {
  return candidates.reduce<Candidate | undefined>(
    (best, candidate) =>
      candidate && (!best || compareRelevance(candidate, best) < 0)
        ? candidate
        : best,
    undefined,
  );
}
function nameResult(
  base: SearchResult,
  name: string,
  path: string,
  query: PreparedSearchQuery,
) {
  const title = nameRelevance(name, query);
  const location = path ? nameRelevance(path, query, true) : undefined;
  // An exact launcher path must survive the group limit even when many
  // filenames share a prefix. A managed document can omit its suffix.
  if (location?.phrase) {
    const full = normalizeSearchText(path);
    if (
      full === query.normalized ||
      full.replace(/\.(?:sql|board\.json|presentation\.json)$/, "") === query.normalized
    )
      location.rank = 0;
  }
  return bestResult(
    title && { ...base, ...title },
    location && { ...base, ...location },
  );
}
function textResult(
  base: SearchResult,
  text: string,
  query: PreparedSearchQuery,
): Candidate | undefined {
  const found = findRelevantMatch(text, query);
  return found
    ? {
        ...base,
        rank: 5,
        coverage: found.coverage,
        phrase: found.phrase,
        snippet: searchSnippet(text, found.match),
        target: { ...base.target, match: found.match },
      }
    : undefined;
}
function canvasText(board: Board): IndexedText {
  const kind =
    board.document.kind === "presentation" ? "presentation" : "board";
  const target: CanvasTarget = { kind, id: board.id, revision: board.revision };
  const base: SearchResult = {
    key: `${kind}:${board.id}`,
    group: kind === "board" ? "boards" : "presentations",
    title: board.name,
    subtitle: kind === "board" ? "Доска" : "Презентация",
    target,
  };
  const index: IndexedText = { base, fields: [], bytes: 640 + 2 * board.name.length };
  const include = (text: string | undefined, address: Address) => {
    if (typeof text !== "string" || !text) return;
    index.fields.push({ text, address });
    index.bytes += 192 + 2 * (text.length + (address.nodeId?.length ?? 0) +
      (address.edgeId?.length ?? 0) + (address.slideId?.length ?? 0));
  };
  for (const slide of board.document.slides ?? []) {
    include(slide.title, {
      field: "slide.title",
      slideId: slide.id,
    });
  }
  for (const node of board.document.nodes) {
    const address = { nodeId: node.id, slideId: node.slideId };
    const fields: [string, string | undefined][] = [
      ["node.title", node.data.title],
      ["node.subtitle", boardCardSubtitle(board, node)],
      ["node.text", node.data.text],
      ["node.source.sql", node.data.source?.sql],
      ["node.chart.xLabel", node.data.chart?.xLabel],
      ["node.chart.yLabel", node.data.chart?.yLabel],
      ["node.customChart.description", node.data.customChart?.description],
    ];
    for (const [field, text] of fields) include(text, { ...address, field });
  }
  for (const edge of board.document.edges) {
    include(edge.label, {
      field: "edge.label",
      edgeId: edge.id,
      slideId: edge.slideId,
    });
  }
  return index;
}
function queryText(document: { id: string; name: string; revision: number; sql: string }): IndexedText {
  const base: SearchResult = {
    key: `query:${document.id}`,
    group: "sql",
    title: document.name,
    subtitle: "Сохранённый запрос",
    target: { kind: "query", id: document.id, revision: document.revision },
  };
  return {
    base, fields: [{ text: document.sql }],
    bytes: 768 + 2 * (document.name.length + document.sql.length),
  };
}
function documentResult(index: IndexedText, query: PreparedSearchQuery, path = "") {
  const base = path ? { ...index.base, subtitle: path } : index.base;
  let best = nameResult(base, base.title, path, query);
  for (const { text, address } of index.fields) {
    const candidate = address ? { ...base, target: { ...base.target, ...address } } : base;
    best = bestResult(best, textResult(candidate, text, query));
  }
  return best;
}
export async function searchWorkspace(
  store: ProjectStore,
  input: string,
  signal?: AbortSignal,
): Promise<SearchResponse> {
  const query = input.trim();
  const prepared = prepareSearchQuery(query);
  const groups = new Map<SearchGroupKey, { total: number; items: Candidate[] }>(
    SEARCH_GROUPS.map((type) => [type, { total: 0, items: [] }]),
  );
  const compare = (a: Candidate, b: Candidate) =>
    compareRelevance(a, b) ||
    a.title.localeCompare(b.title, "ru") ||
    a.key.localeCompare(b.key);
  const add = (result: Candidate | undefined) => {
    if (!result) return;
    const group = groups.get(result.group)!;
    group.total++;
    group.items.push(result);
    group.items.sort(compare);
    return group.items.length <= LIMIT || group.items.pop() !== result;
  };
  const response = (incomplete: boolean): SearchResponse => ({
    query,
    groups: SEARCH_GROUPS.map((type) => ({
      type,
      total: groups.get(type)!.total,
      items: groups
        .get(type)!
        .items.map(({ rank, coverage, phrase, ...result }) => ({
          ...result,
          relevance: relevanceScore({ rank, coverage, phrase }),
        })),
    })),
    incomplete,
  });
  signal?.throwIfAborted();
  if (!query) return response(false);
  const indexes = projectMemory.pressure() ? undefined : searchIndexes;
  const previous = indexes?.get(store);
  const next = new Map<string, IndexedText>();
  let available = indexes ? MAX_INDEX_BYTES : 0;
  // A move can change the path without changing the document revision.
  // Use one binding snapshot for search results and filesystem deduplication.
  const paths = store.documents
    ? new Map<string, string>(
        store.db
          .query("SELECT id,path FROM project_documents")
          .rows.map((row) => [row.id, row.path]),
      )
    : undefined;
  // Page lightweight headers. A miss materializes only one board at a time.
  // A document over budget remains fully searchable via the same algorithm.
  for (const table of ["boards", "queries"] as const) {
    let after = "";
    for (;;) {
      signal?.throwIfAborted();
      const rows = store.db.query(
        `SELECT id,name,revision,updated_at FROM ${table} WHERE id>?1 ORDER BY id LIMIT 32`,
        [after],
      ).rows;
      if (!rows.length) break;
      for (const row of rows) {
        signal?.throwIfAborted();
        const key = JSON.stringify([table, row.id, row.revision, row.updated_at, row.name]);
        let index = previous?.get(key);
        if (!index) {
          if (table === "boards") {
            const { document } = store.db.query(
              "SELECT document FROM boards WHERE id=?1", [row.id],
            ).rows[0];
            index = canvasText({
              id: row.id, name: row.name, revision: row.revision,
              document: store.readBoardDocument(document), updatedAt: row.updated_at,
            });
          } else {
            const { source } = store.db.query(
              "SELECT source FROM queries WHERE id=?1", [row.id],
            ).rows[0];
            index = queryText({ id: row.id, name: row.name, revision: row.revision, sql: source.sql });
          }
        }
        const bytes = index.bytes + 2 * key.length;
        if (bytes <= available) {
          next.set(key, index);
          available -= bytes;
        }
        add(documentResult(index, prepared, paths?.get(row.id)));
        after = row.id;
      }
      await setImmediate();
    }
  }
  indexes?.set(store, next);
  const scan = await scanProjectTextFiles(
    store.context,
    (file) => {
      const extension = extname(file.path).toLowerCase();
      const group: SearchGroupKey =
        extension === ".sql"
          ? "sql"
          : extension === ".ipynb"
            ? "notebooks"
            : [".md", ".markdown", ".mdx"].includes(extension)
              ? "markdown"
              : "files";
      const base: SearchResult = {
        key: `file:${file.path}`,
        group,
        title: file.name,
        subtitle: file.path,
        target: { kind: "file", path: file.path, revision: "" },
      };
      const hit = bestResult(
        nameResult(base, file.name, file.path, prepared),
        textResult(base, file.content, prepared),
      );
      if (hit && add(hit) && hit.target.kind === "file")
        hit.target.revision = file.revision;
    },
    signal,
    paths && new Set(paths.values()),
  );
  return response(scan.incomplete);
}

export function registerWorkspaceSearchRoutes(
  app: FastifyInstance,
  store: ProjectStore,
  need: (request: FastifyRequest) => void,
) {
  app.get("/api/search", async (request, reply) => {
    need(request);
    const { q } = z
      .object({ q: z.string().max(200).default("") })
      .parse(request.query);
    const controller = new AbortController();
    const abort = () => controller.abort();
    request.raw.once("aborted", abort);
    reply.raw.once("close", abort);
    try {
      return await searchWorkspace(store, q, controller.signal);
    } finally {
      request.raw.off("aborted", abort);
      reply.raw.off("close", abort);
    }
  });
}
