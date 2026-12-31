import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { boardDocumentSchema } from "../src/shared/board-schema";
import { isLocalFont, resolveTextStyle, textStyleSchema } from "../src/shared/text-style";
import { Database, migrate } from "../src/server/db";
import { SecretBox } from "../src/server/secrets";
import { ProjectStore } from "../src/server/project-store";
import { WorkspaceOperations } from "../src/server/workspace-operations";
import {
  createBoardFragment,
  pasteBoardFragment,
  readBoardClipboard,
  writeBoardClipboard,
} from "../src/client/board/clipboard";

const style = {
  background: "#fdecba",
  padding: 64,
  sizing: "auto",
  fontFamily: "serif",
  fontSize: 48,
  textColor: "#123456",
  bold: true,
  italic: true,
  underline: true,
  textAlign: "right",
  verticalAlign: "bottom",
};
const textDocument = (textStyle: unknown = style) => ({
  schemaVersion: 1,
  nodes: [
    {
      id: "text",
      type: "artifact",
      position: { x: 100, y: 80 },
      width: 320,
      height: 100,
      data: {
        title: "Текст",
        kind: "text",
        text: "Заголовок\nВторая строка",
        textStyle,
      },
    },
  ],
  edges: [],
});
const textRun = {
  start: 0,
  end: 9,
  textColor: "#224466",
  bold: false,
  fontSize: 64,
  fontFamily: "marck",
  italic: false,
  underline: false,
  strikethrough: true,
};
const textRunDocument = (...textRuns: unknown[]) => {
  const document = textDocument();
  return {
    ...document,
    nodes: document.nodes.map((node) => ({
      ...node,
      data: { ...node.data, textRuns },
    })),
  };
};

describe("standalone text blocks", () => {
  it.each([
    "local:Новый Шрифт (ТТ)-2.0",
    "local:ＭＳ　Ｐゴシック",
    "local:Cafe\u0301 Sans",
    "local:M+ 1c",
    "local:" + "𐐀".repeat(128),
  ])("accepts a single device font in blocks and runs (%s)", (fontFamily) => {
    expect(isLocalFont(fontFamily)).toBe(true);
    const document = textRunDocument({ ...textRun, fontFamily });
    document.nodes[0].data.textStyle = { fontFamily };
    expect(boardDocumentSchema.parse(document)).toEqual(document);
  });

  it("rejects unsafe and malformed local family names in blocks and runs", () => {
    for (const fontFamily of [
      null, 42, {}, "Arial", "local:", "local: ", "local:...", "local: Name",
      "local:Name ", "local:Name\u00a0", "local:Name\n", "local:A\tB",
      "local:A\u0000B", "local:A\u200bB", "local:A\u202eB", "local:A\u2066B",
      "local:\u3164", "local:A\u034fB",
      'local:A"B', "local:A'B", "local:A`B", "local:A\\B", "local:A, serif",
      "local:A;color:red", "local:A{}", "local:</style>", "local:A&B",
      "local:url(https://example.invalid/font)", "local:" + "𐐀".repeat(129),
    ]) {
      expect(isLocalFont(fontFamily)).toBe(false);
      expect(textStyleSchema.safeParse({ fontFamily }).success).toBe(false);
      expect(boardDocumentSchema.safeParse(textRunDocument({ ...textRun, fontFamily })).success).toBe(false);
    }
    expect(isLocalFont("arial")).toBe(false);
  });

  it("accepts typography and preserves plain multiline text on roundtrip", () => {
    const document = textDocument();
    expect(boardDocumentSchema.safeParse(document).success).toBe(true);
    expect(
      boardDocumentSchema.parse(JSON.parse(JSON.stringify(document))),
    ).toEqual(document);
  });

  it("accepts text blocks without explicit font settings", () => {
    const document = textDocument();
    delete (document.nodes[0].data as { textStyle?: unknown }).textStyle;
    expect(boardDocumentSchema.parse(document)).toEqual(document);
  });

  it("resolves text defaults without altering the saved settings", () => {
    const saved = textStyleSchema.parse({ fontFamily: "mono", bold: false });
    expect(resolveTextStyle(saved)).toEqual({
      fontFamily: "mono",
      fontSize: 32,
      textColor: "#172033",
      bold: false,
      italic: false,
      underline: false,
      textAlign: "left",
      verticalAlign: "top",
    });
    expect(saved).toEqual({ fontFamily: "mono", bold: false });
    expect(resolveTextStyle().fontFamily).toBe("sans");
  });

  it.each([
    { background: "url(https://example.invalid)" },
    { padding: -1 },
    { padding: 65 },
    { padding: 1.5 },
    { sizing: "stretch" },
    { fontSize: 7 },
    { fontSize: 145 },
    { fontSize: Infinity },
    { fontSize: "32" },
    { fontFamily: "url(https://example.invalid/font)" },
    { textColor: "red" },
    { textColor: "#12345678" },
    { bold: 1 },
    { italic: "true" },
    { underline: null },
    { strikethrough: true },
    { textAlign: "justify" },
    { verticalAlign: "center" },
    { css: "position:fixed" },
  ])("rejects invalid text styles %j", (invalid) => {
    expect(boardDocumentSchema.safeParse(textDocument(invalid)).success).toBe(
      false,
    );
  });

  it("retains the text length limit for standalone text", () => {
    const document = textDocument();
    document.nodes[0].data.text = "a".repeat(200000);
    expect(boardDocumentSchema.safeParse(document).success).toBe(true);
    document.nodes[0].data.text += "a";
    expect(boardDocumentSchema.safeParse(document).success).toBe(false);
  });

  it.each([
    [{ start: 0, end: 1, background: "#ffffff" }],
    [{ start: 0, end: 1, padding: 8 }],
    [{ start: 0, end: 1, sizing: "fixed" }],
    [{ start: 1, end: 1, bold: true }],
    [{ start: 0, end: 24, bold: true }],
    [{ start: 0, end: 1, fontSize: 200 }],
    [{ start: 0, end: 1, lineHeight: 0 }],
    [{ start: 0, end: 1, lineHeight: "normal" }],
    [{ start: 0, end: 1, textColor: "red" }],
    [{ start: 0, end: 1, fontFamily: "unsupported" }],
    [{ start: 0, end: 1, italic: "false" }],
    [{ start: 0, end: 1, underline: null }],
    [{ start: 0, end: 1, strikethrough: 1 }],
    [{ start: 0, end: 1, textAlign: "left" }],
    [{ start: 0, end: 1, verticalAlign: "top" }],
    [{ start: 0, end: 1 }],
    [textRun, { start: 7, end: 10, bold: true }],
  ])("rejects invalid text run ranges or overrides (%j)", (...runs) => {
    expect(
      boardDocumentSchema.safeParse(textRunDocument(...runs)).success,
    ).toBe(false);
  });

  it("accepts a single inline property, including explicit false", () => {
    const document = textRunDocument(
      { start: 0, end: 1, fontFamily: "serif" },
      { start: 1, end: 2, italic: false },
      { start: 2, end: 3, underline: false },
      { start: 3, end: 4, strikethrough: false },
      { start: 4, end: 5, lineHeight: 1.15 },
      { start: 5, end: 6, lineHeight: "auto" },
    );
    expect(boardDocumentSchema.parse(document)).toEqual(document);
  });

  it("rejects a run boundary inside a surrogate pair", () => {
    const document = textRunDocument({ start: 0, end: 1, bold: true });
    document.nodes[0].data.text = "🎉";
    expect(boardDocumentSchema.safeParse(document).success).toBe(false);
  });

  it("keeps validated inline styles on sticky notes", () => {
    const input = textRunDocument({ start: 0, end: 2, bold: true });
    const data = input.nodes[0].data;
    const note = { ...input, nodes: [{ ...input.nodes[0], data: { ...data, kind: "note" } }] };
    expect(boardDocumentSchema.parse(note)).toEqual(note);
    note.nodes[0].data.text = "a";
    expect(boardDocumentSchema.safeParse(note).success).toBe(false);
  });
});

describe("text block persistence and copy", () => {
  let directory: string;
  let db: Database;
  let store: ProjectStore;
  let operations: WorkspaceOperations;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "miracle-text-"));
    db = new Database(directory);
    migrate(db, () => {});
    store = new ProjectStore(db, new SecretBox(Buffer.alloc(32, 1)), {
      projectRoot: directory,
      dataDir: directory,
      workspaceId: randomUUID(),
      instanceId: randomUUID(),
    });
    operations = new WorkspaceOperations(store, async () => {});
  });
  afterEach(() => {
    store.close();
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it.each(["board", "presentation"])(
    "saves and patches text styles in a %s",
    (kind) => {
      const document = textDocument();
      const input =
        kind === "presentation"
          ? {
              ...document,
              kind,
              slides: [
                { id: "slide", title: "Слайд 1", background: "#ffffff" },
              ],
              nodes: document.nodes.map((node) => ({
                ...node,
                slideId: "slide",
              })),
            }
          : document;
      const created = operations.createBoard({
        name: "Текст",
        document: input,
      });
      expect(operations.board(created.id).document).toEqual(input);
      const saved = operations.patchBoard(created.id, {
        baseRevision: created.revision,
        mutationId: randomUUID(),
        operations: [
          {
            type: "update_node",
            id: "text",
            patch: {
              data: {
                text: "Изменённый текст",
                textStyle: { fontFamily: "mono", bold: false },
              },
            },
          },
        ],
      });
      expect(operations.board(saved.id).document.nodes[0].data).toEqual({
        title: "Текст",
        kind: "text",
        text: "Изменённый текст",
        textStyle: { fontFamily: "mono", bold: false },
      });
    },
  );

  it.each([
    "humanist", "display", "caveat", "marck", "pressStart", "rubikPixels",
    "onest", "arial", "arialBlack", "helveticaNeue", "local:Новый Шрифт",
  ])(
    "persists the selected font %s",
    (fontFamily) => {
      const created = operations.createBoard({
        name: "Текст",
        document: textDocument({ fontFamily }),
      });
      expect(
        operations.board(created.id).document.nodes[0].data.textStyle,
      ).toEqual({
        fontFamily,
      });
    },
  );

  it("patches text runs and shifts them when a later operation edits only plain text", () => {
    const created = operations.createBoard({
      name: "Текст",
      document: textDocument(),
    });
    const saved = operations.patchBoard(created.id, {
      baseRevision: created.revision,
      mutationId: randomUUID(),
      operations: [
        {
          type: "update_node",
          id: "text",
          patch: { data: { textRuns: [textRun] } },
        },
        {
          type: "update_node",
          id: "text",
          patch: { data: { text: "→ Заголовок\nВторая строка" } },
        },
      ],
    });
    expect(operations.board(saved.id).document.nodes[0].data.textRuns).toEqual([
      { ...textRun, start: 2, end: 11 },
    ]);
    const cleared = operations.patchBoard(saved.id, {
      baseRevision: saved.revision,
      mutationId: randomUUID(),
      operations: [
        { type: "update_node", id: "text", patch: { data: { textRuns: [] } } },
      ],
    });
    expect(
      operations.board(cleared.id).document.nodes[0].data.textRuns,
    ).toEqual([]);
  });

  it("rejects invalid font updates atomically", () => {
    const created = operations.createBoard({
      name: "Текст",
      document: textDocument(),
    });
    expect(() =>
      operations.patchBoard(created.id, {
        baseRevision: created.revision,
        mutationId: randomUUID(),
        operations: [
          {
            type: "update_node",
            id: "text",
            patch: {
              data: { text: "Must not persist", textStyle: { fontSize: -1 } },
            },
          },
        ],
      }),
    ).toThrow();
    expect(operations.board(created.id)).toEqual(created);
  });

  it("copies text from a board to a slide with new identity and unchanged typography", () => {
    const source = operations.createBoard({
      name: "Текст",
      document: textRunDocument(textRun),
    });
    const target = operations.createBoard({
      name: "Слайды",
      kind: "presentation",
    });
    const fragment = createBoardFragment(
      source,
      "workspace",
      new Set(["text"]),
    );
    const data = new Map<string, string>();
    const clipboard = {
      getData: (type: string) => data.get(type) ?? "",
      setData: (type: string, value: string) => {
        data.set(type, value);
      },
    };
    writeBoardClipboard(clipboard, fragment!);
    const copied = readBoardClipboard(clipboard);
    expect(copied).not.toBeNull();
    const slideId = target.document.slides![0].id;
    const pasted = pasteBoardFragment(copied!, target, { x: 800, y: 450 }, 0, {
      slideId,
    });
    const saved = operations.updateBoard(target.id, {
      baseRevision: target.revision,
      mutationId: randomUUID(),
      document: pasted.document,
    });
    const node = operations.board(saved.id).document.nodes[0];
    expect(node.id).not.toBe("text");
    expect(node.slideId).toBe(slideId);
    expect(node.data).toEqual(source.document.nodes[0].data);
    expect(node.data.textRuns).toEqual([textRun]);
    expect(operations.board(source.id)).toEqual(source);
  });
});
