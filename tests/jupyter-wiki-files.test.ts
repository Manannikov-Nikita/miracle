import { beforeEach, expect, it, vi } from "vitest";
import { api } from "../src/client/api";
import {
  filterWikiFiles,
  resolveWikiFile,
  searchWikiFiles,
  wikiTarget,
  type WikiFile,
  type WikiLocation,
} from "../src/client/wiki-files";

vi.mock("../src/client/api", () => ({ api: vi.fn() }));

const location = { connectionId: "lab 1", path: "team/overview.ipynb" };
const local = { path: "docs/overview.md" };
const connected: WikiLocation = { ...local, scope: "project", connectionId: "lab 1" };
const remoteNote = { ...local, connectionId: "lab 1" };
const signal = new AbortController().signal;
const project = (path: string): WikiFile => ({ scope: "project", path });
const remote = (path: string): WikiFile => ({ scope: "jupyter", path });
const resolve = (target: string) => resolveWikiFile(location, target, signal);

beforeEach(() => {
  vi.mocked(api).mockReset();
});

function listings(local: string[] | Error, server: string[] | Error) {
  vi.mocked(api).mockImplementation(async (path) => {
    const files = path.startsWith("/api/project/files?") ? local : server;
    if (files instanceof Error) throw files;
    return { files };
  });
}

it("searches only names and paths, ranking exact matches, stems, prefixes and substrings", async () => {
  listings(
    ["queries/report.sql", "report/old.md", "report"],
    ["other/report.md", "team/report10.py", "team/report.ipynb", "team/report2.py"],
  );
  const result = await searchWikiFiles(location, " Report ", signal);
  expect(result).toEqual({
    incomplete: false,
    files: [
      project("report"),
      remote("team/report.ipynb"),
      project("queries/report.sql"),
      remote("other/report.md"),
      remote("team/report2.py"),
      remote("team/report10.py"),
      project("report/old.md"),
    ],
  });
  const requests = vi.mocked(api).mock.calls.map(([path]) => new URL(path, "http://local"));
  const local = requests.find((url) => url.pathname === "/api/project/files");
  const jupyter = requests.find((url) => url.pathname === "/api/jupyter/connections/lab%201/search");
  expect(local?.searchParams.get("q")).toBe("report");
  expect(jupyter?.searchParams.get("q")).toBe("report");
  expect(jupyter?.searchParams.get("filesOnly")).toBe("1");
  expect(jupyter?.searchParams.get("excludePath")).toBe(location.path);
});

it("omits the open notebook, binary project files and paths that cannot make valid links", async () => {
  listings(
    ["query.sql", "data.parquet", "copy.ipynb", "raw.DB", "plot.png", ".git/config", "a|b.md"],
    [location.path, "team/.cache/a.py", "team/[draft].md", "../outside", "team/Итоги 📊.ipynb"],
  );
  const { files } = await searchWikiFiles(location, "", signal);
  expect(files).toEqual([remote("team/Итоги 📊.ipynb"), project("query.sql")]);
});

it("restricts explicitly scoped completions to one source", async () => {
  listings(["queries/data.sql"], ["team/data.sql", "other/data.sql"]);
  const local = await searchWikiFiles(location, "project:data", signal);
  expect(local.files).toEqual([project("queries/data.sql")]);
  expect(api).toHaveBeenCalledTimes(1);
  expect(vi.mocked(api).mock.calls[0][0]).toMatch(/^\/api\/project\//);
  vi.mocked(api).mockClear();
  const nearby = await searchWikiFiles(location, "./data", signal);
  expect(nearby.files).toEqual([remote("team/data.sql")]);
  expect(api).toHaveBeenCalledTimes(1);
  expect(vi.mocked(api).mock.calls[0][0]).toMatch(/^\/api\/jupyter\//);
});

it("round-trips suggested paths even if the project and Jupyter have the same file", async () => {
  const files = [
    project("readme.md"),
    project("queries/Отчёт за май.sql"),
    remote("team/Отчёт за май.ipynb"),
    remote("queries/Отчёт за май.sql"),
  ];
  for (const file of files) {
    const target = wikiTarget(file, location);
    await expect(resolve(target)).resolves.toEqual(file);
  }
  await expect(resolve(" ../archive/summary.ipynb ")).resolves.toEqual(remote("archive/summary.ipynb"));
  await expect(resolve("other/next.ipynb")).resolves.toEqual(remote("other/next.ipynb"));
  await expect(resolve("project:team/notes.md")).resolves.toEqual(project("team/notes.md"));
  expect(api).not.toHaveBeenCalled();
});

it("keeps relative paths in the source document's file system", async () => {
  for (const [source, file] of [[local, project], [connected, project], [remoteNote, remote]] as const) {
    await expect(resolveWikiFile(source, "./итоги.md", signal)).resolves.toEqual(file("docs/итоги.md"));
    await expect(resolveWikiFile(source, "../queries/data.sql", signal)).resolves.toEqual(file("queries/data.sql"));
    await expect(resolveWikiFile(source, "/readme.md", signal)).resolves.toEqual(file("readme.md"));
    await expect(resolveWikiFile(source, "queries/a.sql", signal)).resolves.toEqual(project("queries/a.sql"));
  }
  await expect(resolveWikiFile(connected, "jupyter:archive/Next.ipynb", signal))
    .resolves.toEqual(remote("archive/Next.ipynb"));
  await expect(resolveWikiFile(connected, "archive/Next.IPYNB", signal))
    .resolves.toEqual(remote("archive/Next.IPYNB"));
  expect(api).not.toHaveBeenCalled();
});

it("writes concise and unambiguous links from project Markdown", async () => {
  const examples = [
    [project("docs/notes.md"), "./notes.md"],
    [project("README.md"), "/README.md"],
    [project("queries/revenue.sql"), "queries/revenue.sql"],
    [remote("docs/notes.md"), "jupyter:docs/notes.md"],
    [remote("book.ipynb"), "jupyter:book.ipynb"],
  ] as const;
  for (const [file, link] of examples) {
    expect(wikiTarget(file, connected)).toBe(link);
    await expect(resolveWikiFile(connected, link, signal)).resolves.toEqual(file);
  }
  expect(api).not.toHaveBeenCalled();
});

it("works in a project without Jupyter and never sends requests to a missing connection", async () => {
  listings([local.path, "docs/план.md", "docs/план.md", "docs/.hidden/a.md"], new Error("offline"));
  await expect(searchWikiFiles(local, "", signal)).resolves.toEqual({
    files: [project("docs/план.md")], incomplete: false,
  });
  await expect(resolveWikiFile(local, "План", signal)).resolves.toEqual(project("docs/план.md"));
  expect(vi.mocked(api).mock.calls.every(([path]) => path.startsWith("/api/project/"))).toBe(true);
  vi.mocked(api).mockClear();
  for (const target of ["jupyter:docs/план.md", "jupyter:thing", "notebooks/Next.ipynb", "Next.ipynb"])
    await expect(resolveWikiFile(local, target, signal)).rejects.toThrow(/подключитесь к Jupyter/i);
  expect((await searchWikiFiles(local, "jupyter:", signal)).files).toEqual([]);
  expect(filterWikiFiles(local, "", [remote("plan.md")])).toEqual([]);
  expect(api).not.toHaveBeenCalled();
});

it("keeps distinct project and remote paths and excludes only the active document", async () => {
  listings(
    [local.path, "docs/other.md", "archive/other.md", "docs/other.md"],
    [local.path, "docs/other.md", "docs/other.md"],
  );
  const { files } = await searchWikiFiles(connected, "", signal);
  expect(files).toEqual([
    project("docs/other.md"), project("archive/other.md"),
    remote("docs/other.md"), remote(local.path),
  ]);
  expect(filterWikiFiles(connected, "jupyter:other", files)).toEqual([remote("docs/other.md")]);
  expect(filterWikiFiles(connected, "./other", files)).toEqual([project("docs/other.md")]);
  const request = vi.mocked(api).mock.calls.find(([path]) => path.startsWith("/api/jupyter/"));
  expect(request?.[0]).not.toContain("excludePath");
});

it("uses the nearest project match before falling back to Jupyter for short names", async () => {
  listings(["docs/may.md", "archive/may.md", "archive/june.md"], ["docs/june.md", "docs/july.md"]);
  await expect(resolveWikiFile(connected, "may", signal)).resolves.toEqual(project("docs/may.md"));
  await expect(resolveWikiFile(connected, "june", signal)).resolves.toEqual(project("archive/june.md"));
  await expect(resolveWikiFile(connected, "july", signal)).resolves.toEqual(remote("docs/july.md"));
  listings(["a/may.md", "b/may.md"], ["docs/may.md"]);
  await expect(resolveWikiFile(connected, "may", signal)).rejects.toThrow(/несколько/i);
});

it("does not leave an explicitly specified directory when looking up an omitted extension", async () => {
  listings(["docs/may.md", "archive/may.md", "old/docs/june.md"], ["docs/may.md"]);
  await expect(resolveWikiFile(connected, "./may", signal)).resolves.toEqual(project("docs/may.md"));
  await expect(resolveWikiFile(connected, "../archive/may", signal)).resolves.toEqual(project("archive/may.md"));
  await expect(resolveWikiFile(connected, "docs/june", signal)).rejects.toThrow(/не найден/i);
  await expect(resolveWikiFile(remoteNote, "./may", signal)).resolves.toEqual(remote("docs/may.md"));
  await expect(resolveWikiFile(connected, "jupyter:docs/may", signal)).resolves.toEqual(remote("docs/may.md"));
});

it("rejects hidden and escaping paths in project and remote Markdown", async () => {
  for (const source of [connected, remoteNote]) {
    for (const target of ["../../outside", "./.secret/key", "/.hidden", "project:../foo", "jupyter:../foo"]) {
      await expect(resolveWikiFile(source, target, signal)).rejects.toThrow(/путь/i);
      expect((await searchWikiFiles(source, target, signal)).files).toEqual([]);
    }
  }
  expect(api).not.toHaveBeenCalled();
});

it("resolves a short name with or without extension and prefers a sibling notebook", async () => {
  listings(
    ["boards/Итоги.board.json", "presentations/Доклад.presentation.json", "queries/сводка.sql"],
    ["team/Сводка.ipynb", "archive/сводка.ipynb"],
  );
  await expect(resolve("сводка")).resolves.toEqual(remote("team/Сводка.ipynb"));
  await expect(resolve("СВОДКА.ipynb")).resolves.toEqual(remote("team/Сводка.ipynb"));
  await expect(resolve("сводка.sql")).resolves.toEqual(project("queries/сводка.sql"));
  await expect(resolve("итоги")).resolves.toEqual(project("boards/Итоги.board.json"));
  await expect(resolve("доклад")).resolves.toEqual(project("presentations/Доклад.presentation.json"));
});

it("does not guess between ambiguous names or use a substring as a match", async () => {
  listings(["queries/total.sql"], ["archive/total.sql", "team/may.py", "team/may.ipynb"]);
  await expect(resolve("total.sql")).rejects.toThrow(/несколько/i);
  await expect(resolve("may")).rejects.toThrow(/несколько/i);
  await expect(resolve("tot")).rejects.toThrow(/не найден/i);
});

it("rejects escaping paths, hidden files, schemes and invalid characters before making requests", async () => {
  for (const target of [
    "../../outside", "/../file", "project:../file", "folder/../file", ".env",
    "https://example.org/a", "//example.org/a", "file:///tmp/x", "javascript:void(0)",
    "a\\b.sql", "a\0b.sql", "a\nb.sql", "a|alias", "a[[b]]", "x".repeat(4097),
  ]) {
    await expect(resolve(target)).rejects.toThrow(/путь/i);
    expect((await searchWikiFiles(location, target, signal)).files).toEqual([]);
  }
  expect(api).not.toHaveBeenCalled();
});

it("preserves results from a working source and reports missing matches as inconclusive", async () => {
  listings(["queries/month.sql"], new Error("offline"));
  await expect(searchWikiFiles(location, "month", signal)).resolves.toEqual({
    files: [project("queries/month.sql")], incomplete: true,
  });
  await expect(resolve("missing")).rejects.toThrow(/ограничен|полный путь/i);
  await expect(resolve("month")).rejects.toThrow(/ограничен|полный путь/i);
  listings(new Error("offline"), ["team/month.ipynb"]);
  await expect(resolve("month.ipynb")).resolves.toEqual(remote("team/month.ipynb"));
  await expect(searchWikiFiles(location, "month", signal)).resolves.toEqual({
    files: [remote("team/month.ipynb")], incomplete: true,
  });
});

it("offers matches from the first source while waiting for the second", async () => {
  const remotePage = Promise.withResolvers<{ files: string[] }>();
  const early = Promise.withResolvers<WikiFile[]>();
  vi.mocked(api).mockImplementation(async path => path.startsWith("/api/project/")
    ? { files: ["queries/march.sql"] } : remotePage.promise);
  const pending = searchWikiFiles(location, "march", signal, { onPartial: early.resolve });
  expect(await early.promise).toEqual([project("queries/march.sql")]);
  remotePage.resolve({ files: ["team/march.ipynb"] });
  expect((await pending).files).toEqual([remote("team/march.ipynb"), project("queries/march.sql")]);
});

it("keeps a partial search distinct from a confirmed missing file", async () => {
  vi.mocked(api).mockResolvedValue({ files: [], truncated: true });
  expect((await searchWikiFiles(location, "project:data", signal)).incomplete).toBe(true);
  vi.mocked(api).mockResolvedValue({ files: [], incomplete: true });
  expect((await searchWikiFiles(location, "./data", signal)).incomplete).toBe(true);
});

it("forwards cancellation to both sources and discards late results", async () => {
  listings(["query.sql"], ["team/query.ipynb"]);
  const controller = new AbortController();
  const pending = searchWikiFiles(location, "query", controller.signal);
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(api).toHaveBeenCalledTimes(2);
  for (const [, options] of vi.mocked(api).mock.calls)
    expect(options?.signal).toBe(controller.signal);
});
