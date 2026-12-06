// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { BOARD_IMAGE_MAX_BYTES } from "../src/shared/board-images";
import { validateCanvasInsertion } from "../src/client/board/presentation-model";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import {
  NotebookOutputs,
  OutputList,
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
const figure = {
  data: [{ type: "bar", x: ["A"], y: [3] }],
  layout: { title: { text: "Sales" } },
};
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
describe("Jupyter output snapshots", () => {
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
