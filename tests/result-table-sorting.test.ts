// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ResultTable from "../src/client/components/ResultTable";
import type { ResultSet } from "../src/shared/types";

let host: HTMLDivElement;
let root: Root;
const result = {
  id: "snapshot",
  columns: [
    { id: "amount/1", name: "amount", type: "Int64" },
    { id: "title", name: "name", type: "String" },
  ],
  rowCount: 501,
  byteCount: 10_000,
  createdAt: "2026-12-16",
  source: { connectionId: "source", sql: "SELECT * FROM sales" },
} satisfies ResultSet;

const response = (n: number) =>
  new Response(
    JSON.stringify({
      result,
      rows: [[String(n), "test"]],
      offset: 0,
      total: result.rowCount,
    }),
  );
const requests = vi.fn(async (_url: string, _init?: RequestInit) =>
  response(1),
);
const write = vi.fn(async (_text: string) => {});
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", requests);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: write },
  });
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(300);
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(800);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  Reflect.deleteProperty(navigator, "clipboard");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});
const render = (data: ResultSet = result) =>
  act(async () =>
    root.render(createElement(ResultTable, { result: data, onNotify() {} })),
  );
const header = (index = 0) => host.querySelectorAll("th")[index + 1];
const toggle = (index = 0) =>
  act(async () =>
    header(index)
      .querySelector<HTMLButtonElement>(".result-column-sort")!
      .click(),
  );
const click = (name: string) =>
  act(async () =>
    host.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`)!.click(),
  );
const path = () => requests.mock.calls.at(-1)![0];

function expectPriority(index: number, priority?: number) {
  const button = header(index).querySelector<HTMLButtonElement>(".result-column-sort")!;
  expect(button.querySelector("b")?.textContent).toBe(priority?.toString());
  for (const text of [button.title, button.getAttribute("aria-label")]) {
    if (priority) expect(text).toContain(`Приоритет ${priority}`);
    else expect(text).not.toContain("Приоритет");
  }
}

it("sorts the entire result from page one, tracks pagination and restores the original order", async () => {
  await render();
  const scroll = host.querySelector<HTMLElement>(".result-table-scroll")!;
  scroll.scrollTo = vi.fn();
  await click("Следующая страница");
  expect(path()).toBe("/api/result-sets/snapshot/rows?offset=500&limit=500");
  scroll.scrollTop = 90;
  scroll.scrollLeft = 100;
  await toggle();
  expect(header().getAttribute("aria-sort")).toBe("ascending");
  expectPriority(0);
  expect(scroll.scrollTop).toBe(0);
  expect(scroll.scrollLeft).toBe(100);
  expect(path()).toBe(
    "/api/result-sets/snapshot/rows?offset=0&limit=500&sort=amount%2F1&direction=asc",
  );
  await click("Следующая страница");
  expect(path()).toContain(
    "offset=500&limit=500&sort=amount%2F1&direction=asc",
  );
  await toggle();
  expect(path()).toContain("offset=0&limit=500&sort=amount%2F1&direction=desc");
  expect(header().getAttribute("aria-sort")).toBe("descending");
  expectPriority(0);
  await toggle();
  expect(path()).toBe("/api/result-sets/snapshot/rows?offset=0&limit=500");
  expect(host.querySelector("th[aria-sort=descending]")).toBeNull();
  await toggle();
  await toggle(1);
  expect(path()).toContain("&sort=amount%2F1&direction=asc&sort=title&direction=asc");
  expect(host.querySelectorAll('th[aria-sort="ascending"]')).toHaveLength(2);
  expectPriority(0, 1);
  expectPriority(1, 2);
  await toggle();
  expect(path()).toContain("&sort=amount%2F1&direction=desc&sort=title&direction=asc");
  await click("Скопировать таблицу в Markdown");
  expect(path()).toContain("/table?sort=amount%2F1&direction=desc&sort=title&direction=asc");
  await toggle();
  expect(path()).not.toContain("amount%2F1");
  expect(header(1).getAttribute("aria-sort")).toBe("ascending");
  expectPriority(0);
  expectPriority(1);
  await render({ ...result, rowCount: 575 });
  expect(path()).toContain("&sort=title&direction=asc");
  await render({ ...result, id: "new" });
  expect(path()).toBe("/api/result-sets/new/rows?offset=0&limit=500");
  expect(
    requests.mock.calls.filter(([url]) => url.includes("/new/")),
  ).toHaveLength(1);
});

it("keeps the previous rows mounted during sorting but only copies the requested order", async () => {
  await render();
  const first = host.querySelector("tbody .numeric-value");
  expect(first?.textContent).toBe("1");
  let resolve!: (response: Response) => void;
  requests.mockImplementationOnce(
    () =>
      new Promise<Response>((done) => {
        resolve = done;
      }),
  );
  await toggle();
  expect(host.querySelector("tbody .numeric-value")).toBe(first);
  expect(host.querySelector(".result-table-scroll")?.getAttribute("aria-busy")).toBe("true");
  expect(
    host.querySelector<HTMLButtonElement>(
      '[aria-label="Скопировать текущую страницу"]',
    )!.disabled,
  ).toBe(true);
  requests.mockResolvedValueOnce(response(34100));
  await toggle();
  await act(async () => resolve(response(5)));
  expect(host.querySelector("tbody .numeric-value")!.textContent).toBe("34100");
  await click("Скопировать текущую страницу");
  expect(write).toHaveBeenLastCalledWith("amount\tname\n34100\ttest");
  requests.mockResolvedValueOnce(response(34100));
  await click("Скопировать таблицу в Markdown");
  expect(path()).toBe(
    "/api/result-sets/snapshot/table?sort=amount%2F1&direction=desc",
  );
  expect(write).toHaveBeenLastCalledWith(
    "| amount | name |\n| --- | --- |\n| 34100 | test |",
  );
});
