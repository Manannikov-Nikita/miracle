// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import * as client from "../src/client/api";
import { BOARD_IMAGE_MAX_BYTES } from "../src/shared/board-images";
import { validateCanvasInsertion } from "../src/client/board/presentation-model";
import { renderToStaticMarkup } from "react-dom/server";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import {
  NotebookOutputs,
  OutputList,
  useStreamPreview,
} from "../src/client/jupyter/NotebookOutputs";
import {
  normalizeOutputs,
  startOutputDrag,
  readOutputDrag,
  endOutputDrag,
  saveDroppedOutput,
} from "../src/client/jupyter/output";
import { boardDocumentSchema } from "../src/shared/board-schema";

const title = "analysis.ipynb · [3]";

it("pauses stream preview reads while hidden and avoids a second poll during a slow request", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const pending = Promise.withResolvers<unknown>();
  const api = vi.spyOn(client, "api").mockReturnValueOnce(pending.promise);
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  const root = createRoot(document.createElement("div"));
  function Probe() {
    return useStreamPreview("active")?.text ?? "";
  }
  async function visibility(value: boolean) {
    await act(async () => {
      hidden.mockReturnValue(value);
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(1_000);
    });
  }
  try {
    await act(async () => root.render(createElement(Probe)));
    await visibility(true);
    expect(api).not.toHaveBeenCalled();
    await visibility(false);
    await visibility(true);
    await visibility(false);
    expect(api).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve({ status: "done" }));
    await visibility(false);
    expect(api).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    hidden.mockRestore();
    api.mockRestore();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("updates only the active cell's preview and cancels outstanding reads on completion", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const api = vi.spyOn(client, "api");
  const latest = Promise.withResolvers<unknown>();
  const host = document.createElement("div");
  const root = createRoot(host);
  function Probe({ url }: { url?: string }) {
    return useStreamPreview(url)?.text ?? "";
  }
  const render = (url?: string) => act(async () => root.render(createElement(Probe, { url })));
  const poll = () => act(async () => { await vi.advanceTimersByTimeAsync(500); });
  try {
    api.mockResolvedValueOnce({ status: "preparing" })
      .mockResolvedValueOnce({ status: "running", preview: { output_type: "stream", name: "stderr", text: "25%" } })
      .mockReturnValueOnce(latest.promise)
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce({ status: "running", preview: { output_type: "stream", name: "stderr", text: "75%" } });
    await render("job1");
    expect(api).not.toHaveBeenCalled();
    await poll();
    expect(host.textContent).toBe("");
    await poll();
    expect(host.textContent).toBe("25%");
    await poll();
    await render("job2");
    expect(api.mock.calls[2][1]?.signal?.aborted).toBe(true);
    await act(async () => latest.resolve({ status: "running", preview: { text: "stale" } }));
    await poll();
    expect(host.textContent).toBe("");
    await poll();
    expect(host.textContent).toBe("75%");
    await render();
    await poll();
    expect(api).toHaveBeenCalledTimes(5);
    expect(host.textContent).toBe("");
  } finally {
    await act(async () => root.unmount());
    api.mockRestore();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("replaces progress updates across stream chunks without swallowing logs, CRLF or errors", () => {
  const stream = (text: string | string[], name = "stderr") => ({ output_type: "stream", name, text });
  expect(normalizeOutputs([
    stream("starting\r"), stream(["\n\r[Stage 0:>   (0 + 1) / 1]", "\r[Stage 2:==>   (10 + 10) / 20]"]),
    stream("\r[Stage 2:====> (17 + 3) / 20]\r"),
    stream("done\n", "stdout"), stream("warning\n"),
  ])).toEqual([
    { type: "text", error: true, text: "starting\n[Stage 2:====> (17 + 3) / 20]" },
    { type: "text", text: "done\n" },
    { type: "text", error: true, text: "warning\n" },
  ]);
  expect(normalizeOutputs([stream("10%\r100%\r    \r")])).toEqual([]);
  expect(normalizeOutputs([stream("[Stage 2:=> (12 + 8) / 20]\n[Stage 2:==> (17 + 3) / 20]\n")]))
    .toEqual([{ type: "text", error: true, text: "[Stage 2:==> (17 + 3) / 20]\n" }]);
});
it("keeps live and finished tqdm bars neutral alongside stderr warnings", () => {
  const stream = (text: string) => ({ output_type: "stream", name: "stderr", text });
  const live = [
    stream("Warning: 10% remaining\n\r  0%|    | 0/4 [00:00<?, ?it/s]"),
    stream("\rСделки:  50%|\u001b[3"),
    stream("2m██  \u001b[0m| 2/4 [00:01<00:01,  2.00it/s]"),
  ];
  const warning = { type: "text", error: true, text: "Warning: 10% remaining\n" };
  expect(normalizeOutputs(live)).toEqual([
    warning,
    { type: "text", text: "Сделки:  50%|██  | 2/4 [00:01<00:01,  2.00it/s]" },
  ]);
  const done = "Сделки: 100%|####| 4/4 [00:02<00:00,  2.00it/s]\n";
  expect(normalizeOutputs([...live, stream("\r" + done), stream("\u001b[31mWarning\u001b[0m\n")])).toEqual([
    warning,
    { type: "text", text: done },
    { type: "text", error: true, text: "Warning\n" },
  ]);
  expect(normalizeOutputs([stream("\r" + done.trimEnd()), stream("\r     \r")])).toEqual([]);
  const log = "warning\n".repeat(10_000);
  expect(normalizeOutputs([stream(log), stream(done + done), stream(log)])).toEqual([
    { type: "text", error: true, text: log },
    { type: "text", text: done + done },
    { type: "text", error: true, text: log },
  ]);
});

it("renders an IPython Markdown display in preference to its plain object repr", () => {
  const outputs = [
    {
      output_type: "display_data",
      data: {
        "text/markdown": ["# Итоги\n", "**42**"],
        "text/plain": "<IPython.core.display.Markdown object>",
      },
    },
  ];
  const items = normalizeOutputs(outputs);
  const html = renderToStaticMarkup(
    createElement(OutputList, { items, title }),
  );
  expect(html).toContain("<h1>Итоги</h1>");
  expect(html).toContain("<strong>42</strong>");
  expect(html).not.toContain("Markdown object");
});
it("highlights fenced languages in notebook Markdown while preserving code as literal text", () => {
  const cases = [
    ["python", 'def greet():\n    return "<img src=x onerror=alert(1)> & hi"'],
    ["sql", "SELECT 'sample', 42 FROM results"],
    ["javascript", "const value = 'sample'"],
    ["ts", "const value: number = 42"],
    ["json", '{"value": true, "count": 42}'],
    ["bash", 'if true; then echo "sample"; fi'],
    ["", "SELECT count(*) FROM orders"],
    ["", "def total(x):\n    return x + 1"],
  ];
  const plain = ["", "unknown-language", "miracle-result", "math"];
  const source = [
    ...cases.map(([language, code]) => ["```" + language, code, "```"].join("\n")),
    ...plain.map(language => ["```" + language, 'SELECT "<script>literal()</script>"', "```"].join("\n")),
    "`SELECT 'inline'`",
  ].join("\n\n");
  const items = normalizeOutputs([{ output_type: "display_data", data: { "text/markdown": source } }]);
  const dom = new DOMParser().parseFromString(renderToStaticMarkup(createElement(OutputList, { items, title })), "text/html");
  const blocks = [...dom.querySelectorAll("pre > code")];
  expect(blocks).toHaveLength(cases.length + plain.length);
  for (const [index, [language, code]] of cases.entries()) {
    expect(blocks[index].textContent).toBe(code + "\n");
    expect(blocks[index].querySelectorAll("span[class]").length, language).toBeGreaterThan(1);
  }
  for (const block of blocks.slice(cases.length)) {
    expect(block.textContent).toBe('SELECT "<script>literal()</script>"\n');
    expect(block.children).toHaveLength(0);
  }
  expect(dom.querySelector("p > code")?.textContent).toBe("SELECT 'inline'");
  expect(dom.querySelector("img, script, [onerror]")).toBeNull();
});
const figure = {
  data: [{ type: "bar", x: ["A"], y: [3] }],
  layout: { title: { text: "Sales" } },
};
it("catches Save inside a focused Plotly frame and routes it only to its own notebook", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const save = vi.fn();
  const { PlotlyOutput } = await import("../src/client/jupyter/PlotlyOutput");
  let chart: JSDOM | undefined, receivingPort: MessagePort | undefined;
  try {
    await act(async () => root.render(createElement(PlotlyOutput, { figure, onSave: save })));
    const frame = host.querySelector("iframe")!;
    chart = new JSDOM(frame.srcdoc, {
      runScripts: "dangerously",
      beforeParse(child) {
        Object.defineProperty(child, "MessageChannel", { value: MessageChannel });
        Object.defineProperty(child, "parent", { value: {
          postMessage(data: unknown, _origin: string, ports: MessagePort[]) {
            receivingPort = ports[0];
            window.dispatchEvent(Object.assign(new Event("message"), { data, source: frame.contentWindow, ports }));
          },
        } });
      },
    });
    const press = (options?: KeyboardEventInit) => {
      const event = new chart!.window.KeyboardEvent("keydown", {
        key: "ы", code: "KeyS", metaKey: true, cancelable: true, ...options,
      });
      chart!.window.dispatchEvent(event);
      return event;
    };
    frame.focus();
    expect(press({ shiftKey: true }).defaultPrevented).toBe(false);
    expect(press({ repeat: true }).defaultPrevented).toBe(true);
    expect(press().defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    frame.blur();
    const nextMessage = new Promise<void>((resolve) =>
      receivingPort!.addEventListener("message", () => resolve(), { once: true }),
    );
    press();
    await nextMessage;
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => root.render(createElement(PlotlyOutput, { figure })));
    expect(host.querySelector("iframe")!.srcdoc).not.toContain("save-notebook");
  } finally {
    chart?.window.close();
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
const dataFrame =
  '<div><table class="dataframe"><thead><tr><th></th><th>score</th></tr></thead><tbody><tr><th>0</th><td>12 &amp; 15</td></tr></tbody></table><p>1 rows × 1 columns</p></div>';
const outputs = [
  { output_type: "stream", name: "stdout", text: ["first\n", "second\n"] },
  {
    output_type: "execute_result",
    data: { "text/html": dataFrame, "text/plain": "fallback" },
  },
  {
    output_type: "display_data",
    data: { "application/vnd.plotly.v1+json": figure },
  },
  { output_type: "display_data", data: { "image/png": "aGVsbG8=" } },
];

it("offers a disclosure for tall output while preserving its content and drag handle", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get")
    .mockReturnValue(24);
  const traceback = Array.from({ length: 25 }, (_, index) => "trace line " + index);
  try {
    await act(async () => root.render(createElement(NotebookOutputs, {
      title,
      outputs: [{ output_type: "stream", name: "stdout", text: "short output" }],
    })));
    expect(host.querySelector('button[aria-expanded]')).toBeNull();

    height.mockReturnValue(320);
    await act(async () => root.render(createElement(NotebookOutputs, {
      title,
      outputs: [
        { output_type: "error", ename: "ValueError", evalue: "test", traceback },
        { output_type: "display_data", data: { "text/markdown": "[details](https://example.com)" } },
        { output_type: "stream", name: "stdout", text: "large output " + "x".repeat(34_000) },
      ],
    })));
    const collapse = host.querySelector<HTMLButtonElement>('button[aria-expanded="true"]');
    expect(collapse).not.toBeNull();
    expect(collapse?.getAttribute("aria-label")).toBe("Свернуть вывод");
    const content = document.getElementById(collapse!.getAttribute("aria-controls")!);
    const link = host.querySelector("a");
    expect(link?.getAttribute("href")).toBe("https://example.com");
    expect(content?.hidden).toBe(false);
    await act(async () => collapse!.click());
    expect(collapse?.getAttribute("aria-expanded")).toBe("false");
    expect(collapse?.getAttribute("aria-label")).toBe("Развернуть вывод");
    expect(content?.hidden).toBe(true);
    expect(content?.textContent).not.toContain("large output");
    expect(host.querySelector<HTMLElement>(".notebook-output-grip")?.draggable).toBe(true);
    await act(async () => collapse!.click());
    expect(collapse?.getAttribute("aria-expanded")).toBe("true");
    expect(content?.hidden).toBe(false);
    expect(content?.textContent).toContain("trace line 24");
    expect(content?.textContent).toContain("large output");
    expect(content?.querySelector("a")).toBe(link);
  } finally {
    height.mockRestore();
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

describe("Jupyter output snapshots", () => {
  it("renders static Spark HTML in order around native tables and keeps the truncation message", async () => {
    const items = normalizeOutputs([{
      output_type: "execute_result",
      data: {
        "text/html": [
          '<div><strong>Stage 2</strong> <progress max="10" value="7"></progress>',
          '<table border="1"><tr><th>city</th></tr><tr><td>Orel<br>Орёл</td></tr></table>',
          'only showing top 1 row<br><details open><summary>Plan</summary><pre>Scan</pre></details>',
          '<a href="http://spark.example:4040/">Spark UI</a></div>',
        ],
        "text/plain": "fallback",
      },
    }]);
    const output = renderToStaticMarkup(createElement(OutputList, { items, title }));
    expect(output).not.toContain("fallback");
    const doc = new DOMParser().parseFromString(output, "text/html");
    expect(doc.querySelector("strong")?.textContent).toBe("Stage 2");
    expect(doc.querySelector("progress")?.value).toBe(7);
    expect(doc.querySelector("progress")?.max).toBe(10);
    expect(doc.querySelector("details")?.open).toBe(true);
    expect(doc.querySelector("a")?.href).toBe("http://spark.example:4040/");
    expect(doc.querySelector("a")?.rel).toBe("noopener noreferrer");
    expect(doc.querySelector("td")?.textContent).toBe("Orel\nОрёл");
    expect(doc.body.textContent).toMatch(/Stage 2.*city.*only showing top 1 row.*PlanScan/s);
    const nodes = await saveDroppedOutput({ title, items }, { x: 0, y: 0 });
    expect(nodes.map(node => node.data.kind)).toEqual(["notebook-output", "table", "notebook-output"]);
    expect(nodes[0].data.outputs?.[0]).toEqual({ type: "text", text: "Stage 2 7/10" });
  });
  it("keeps scripts, attributes and external loads out of static HTML results", () => {
    const items = normalizeOutputs([{
      output_type: "display_data",
      data: {
        "text/html": '<b id="id" onclick="bad()">Hello</b><script>bad()</script><style>body{}</style>' +
          '<img src="//external"><a href="javascript:bad()">label</a><iframe src="//external"></iframe>' +
          '<svg><script>bad()</script></svg><input autofocus><div style="background:url(//external)">ok</div>',
      },
    }, {
      output_type: "display_data",
      data: { "text/html": "<script>bad()</script>", "text/plain": "fallback" },
    }]);
    const output = renderToStaticMarkup(createElement(OutputList, { items, title }));
    expect(output).toContain("<b>Hello</b>label<div>ok</div>");
    expect(output).toContain("fallback");
    expect(output).not.toMatch(/external|iframe|bad|onclick|<script|<style|<input|<svg|autofocus/);
  });
  it("renders a Pandas preview, a sandboxed Plotly figure and a matplotlib PNG in cell order", () => {
    const html = renderToStaticMarkup(
      createElement(NotebookOutputs, { title, outputs }),
    );
    expect(html).toContain('draggable="true"');
    expect(html).toContain("<th>score</th>");
    expect(html).toContain("<td>12 &amp; 15</td>");
    expect(html).toContain("1 rows × 1 columns");
    expect(html).toContain('sandbox="allow-scripts"');
    expect(html).toContain("data:image/png;base64,aGVsbG8=");
    expect(html).not.toContain("fallback");
  });
  it("reads inert table cells as text; unsupported executable content cannot enter the document", () => {
    const data = normalizeOutputs([
      {
        output_type: "display_data",
        data: {
          "text/html":
            '<table><tr><td onclick="bad()">ok<img src="//external"><script>danger()</script></td></tr></table><iframe src="//external"></iframe>',
          "application/javascript": "malicious",
        },
      },
    ]);
    const html = renderToStaticMarkup(
      createElement(OutputList, { items: data, title }),
    );
    expect(html).toContain("<td>ok</td>");
    expect(html).not.toMatch(/external|iframe|danger|onclick|<script/);
  });
  it("rejects an oversized image anywhere in a cell before uploading any project assets", async () => {
    const upload = vi.fn();
    const maximumAndOne = Buffer.alloc(BOARD_IMAGE_MAX_BYTES + 1).toString(
      "base64",
    );
    const items = normalizeOutputs([
      outputs[3],
      { output_type: "display_data", data: { "image/png": maximumAndOne } },
    ]);
    await expect(
      saveDroppedOutput({ title, items }, { x: 0, y: 0 }, upload),
    ).rejects.toThrow("до 5 МиБ");
    expect(upload).not.toHaveBeenCalled();
  });

  it("rejects snapshots exceeding the existing board byte limit", async () => {
    const nodes = await saveDroppedOutput(
      { title, items: [{ type: "text", text: "д".repeat(1024 * 1024) }] },
      { x: 0, y: 0 },
    );
    expect(() =>
      validateCanvasInsertion({ schemaVersion: 1, nodes, edges: [] }),
    ).toThrow("слишком много данных");
  });

  it("persists one complete drag as native table and rich output cards using local image assets; stale and forged drags are ignored", async () => {
    const entries = new Map<string, string>();
    const transfer = {
      setData: (k: string, v: string) => entries.set(k, v),
      getData: (k: string) => entries.get(k) ?? "",
      effectAllowed: "",
    };
    const displayed = normalizeOutputs(outputs);
    startOutputDrag(transfer, { title, items: displayed });
    const drop = readOutputDrag(transfer)!;
    expect(drop.title).toBe(title);
    endOutputDrag();
    expect(readOutputDrag(transfer)).toBeNull();
    expect([...entries.values()].join("")).not.toContain("score");
    const id = "a".repeat(64);
    const nodes = await saveDroppedOutput(
      drop,
      { x: 45, y: 67 },
      async (image) => {
        expect(image.mimeType).toBe("image/png");
        expect(image.dataUrl).toContain("aGVsbG8=");
        return { id, name: "plot.png", mimeType: "image/png", size: 5 };
      },
    );
    const saved = boardDocumentSchema.parse(
      JSON.parse(JSON.stringify({ schemaVersion: 1, nodes, edges: [] })),
    );
    expect(saved.nodes[0].position).toEqual({ x: 45, y: 67 });
    expect(saved.nodes.map((node) => node.data.kind)).toEqual([
      "notebook-output",
      "table",
      "notebook-output",
    ]);
    expect(saved.nodes.map((node) => node.data.title)).toEqual([title, "", title]);
    expect(saved.nodes[1].data.subtitle).toBe("1 rows × 1 columns");
    expect(saved.nodes[1].data.visualTable?.columns.map((c) => c.name)).toEqual(
      ["Индекс", "score"],
    );
    const payload = JSON.stringify(saved.nodes);
    expect(payload).toContain("score");
    expect(payload).toContain('"bar"');
    expect(payload).toContain(id);
    expect(payload).not.toContain("base64");
    expect(payload).not.toContain("script");
  });
});
