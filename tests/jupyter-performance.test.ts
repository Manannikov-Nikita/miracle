import { expect, it, vi } from "vitest";
import {
  NotebookSourceCache,
  searchRemoteNotebooks,
} from "../src/server/jupyter-search";
import { contentsPath, type JupyterTunnel } from "../src/server/jupyter-ssh";

it("reuses only sources at a verified revision and reads file names without opening notebooks", async () => {
  const cache = new NotebookSourceCache();
  const path = "report.ipynb";
  let revision: string | undefined = "t1";
  const json = vi.fn(async (url: string) => {
    const entry = {
      type: "notebook",
      name: path,
      path,
      last_modified: revision,
    };
    if (url === contentsPath(""))
      return { type: "directory", path: "", content: [entry] };
    return {
      ...entry,
      content: {
        cells: [
          {
            id: "a",
            source: ["print(", "amount)"],
            outputs: [{ text: "large" }],
          },
        ],
      },
    };
  });
  const search = (mode: "content" | "names" = "content") =>
    searchRemoteNotebooks(
      { json } as unknown as JupyterTunnel,
      "connection",
      "server",
      "amount",
      "",
      undefined,
      new AbortController().signal,
      mode,
      cache,
    );
  const reads = () =>
    json.mock.calls.filter(([url]) => url === contentsPath(path)).length;
  await search("names");
  expect(reads()).toBe(0);
  const results = await search();
  expect(await search()).toEqual(results);
  expect(reads()).toBe(1);
  expect(cache.get(path, "t1")?.content.cells).toEqual([
    { id: "a", source: "print(amount)" },
  ]);
  revision = "t2";
  await search();
  expect(reads()).toBe(2);
  cache.invalidate(path);
  await search();
  expect(reads()).toBe(3);
  revision = undefined;
  await search();
  await search();
  expect(reads()).toBe(5);
  cache.clear();
  expect(cache.get(path, "t2")).toBeUndefined();
});

it("evicts least recently used notebooks and skips oversized source strings", () => {
  const cache = new NotebookSourceCache();
  const put = (path: string, source = "x") =>
    cache.put({ path, last_modified: "t", content: { cells: [{ source }] } });
  for (let i = 0; i < 64; i++) put(String(i));
  cache.get("0", "t");
  put("64");
  expect(cache.get("0", "t")).toBeDefined();
  expect(cache.get("1", "t")).toBeUndefined();
  put("large", "x".repeat(1024 * 1024));
  expect(cache.get("large", "t")).toBeUndefined();
});
