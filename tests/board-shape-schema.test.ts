import { readBoardScene } from "../src/server/board-agent";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { boardDocumentSchema } from "../src/shared/board-schema";
import {
  expandCornerRadii,
  rectangleCornerRadii,
  resolveShape,
  shapeSpecSchema,
} from "../src/shared/shapes";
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

const shapeDocument = (shape: unknown = { type: "rectangle" }) => ({
  schemaVersion: 1,
  nodes: [
    {
      id: "shape",
      type: "artifact",
      position: { x: 100, y: 80 },
      width: 240,
      height: 160,
      data: { title: "Фигура", kind: "shape", text: "Привет", shape },
    },
  ],
  edges: [],
});

const styledShape = {
  type: "rounded-rectangle" as const,
  fill: "transparent",
  stroke: "#AB34EF",
  strokeWidth: 3.5,
  strokeStyle: "dotted" as const,
  opacity: 0.65,
  cornerRadius: 22,
  textColor: "#123456",
  fontSize: 32,
  fontFamily: "serif" as const,
  bold: true,
  italic: true,
  underline: true,
  textAlign: "right" as const,
  verticalAlign: "bottom" as const,
};

describe("saved shapes", () => {
  it("persists spacing on text, notes and shapes and rejects unsupported line heights", () => {
    for (const kind of ["text", "note", "shape"]) {
      const block = shapeDocument();
      const document = (lineHeight: number) => ({
        ...block,
        nodes: block.nodes.map(node => ({
          ...node,
          data: { kind, title: "", text: "Один\nДва", ...(kind === "shape"
            ? { shape: { type: "rectangle", lineHeight } }
            : { textStyle: { lineHeight } }) },
        })),
      });
      for (const height of [1, 1.15, 1.5, 2])
        expect(boardDocumentSchema.parse(document(height))).toEqual(document(height));
      for (const height of [0, -1, 3])
        expect(boardDocumentSchema.safeParse(document(height)).success).toBe(false);
    }
  });

  it.each(["onest", "arialBlack", "local:Альфа (Book)"])(
    "keeps the shape font %s",
    (fontFamily) => {
      const input = shapeDocument({ ...styledShape, fontFamily });
      expect(boardDocumentSchema.parse(input)).toEqual(input);
    },
  );

  it("accepts a shape node and preserves its data on JSON roundtrip", () => {
    const input = shapeDocument();
    expect(boardDocumentSchema.safeParse(input).success).toBe(true);
    expect(
      boardDocumentSchema.parse(JSON.parse(JSON.stringify(input))),
    ).toEqual(input);
  });

  it("preserves four independent percentages and derives radii from the shorter side", () => {
    const cornerRadius = { topLeft: 0, topRight: 12.5, bottomLeft: 25, bottomRight: 50 };
    const shape = { ...styledShape, cornerRadius };
    const input = shapeDocument(shape);
    expect(boardDocumentSchema.parse(JSON.parse(JSON.stringify(input)))).toEqual(input);
    expect(resolveShape(shape).cornerRadius).toEqual(cornerRadius);
    expect(rectangleCornerRadii(240, 160, cornerRadius)).toEqual({
      topLeft: 0, topRight: 20, bottomLeft: 40, bottomRight: 80,
    });
    expect(rectangleCornerRadii(80, 120, 25)).toEqual(expandCornerRadii(20));
    expect(resolveShape(styledShape).cornerRadius).toBe(22);
  });

  it.each([
    "rectangle",
    "rounded-rectangle",
    "ellipse",
    "pill",
    "triangle",
    "diamond",
    "hexagon",
    "parallelogram",
    "cylinder",
    "horizontal-cylinder",
    "document",
    "cloud",
    "person",
    "arrow",
  ])("persists all style fields for %s", (type) => {
    const input = shapeDocument({ ...styledShape, type });
    expect(boardDocumentSchema.parse(input)).toEqual(input);
  });

  it("requires a valid specification for shape nodes", () => {
    for (const shape of [undefined, null, {}, { type: "star" }]) {
      const input = shapeDocument();
      input.nodes[0].data.shape = shape;
      expect(boardDocumentSchema.safeParse(input).success).toBe(false);
    }
  });

  it("keeps legacy note, markdown and result nodes accepted", () => {
    const input = {
      schemaVersion: 1,
      nodes: ["note", "markdown", "result"].map((kind) => ({
        id: kind,
        type: "artifact",
        position: { x: 0, y: 0 },
        data: {
          title: kind,
          kind,
          ...(kind === "result"
            ? {
                resultSetId: randomUUID(),
                source: { connectionId: randomUUID(), sql: "SELECT 1" },
              }
            : { text: "legacy text" }),
        },
      })),
      edges: [],
    };
    expect(boardDocumentSchema.parse(input)).toEqual(input);
  });

  it.each([
    { fill: "red" },
    { fill: "#abc" },
    { fill: "url(https://example.invalid/color)" },
    { stroke: "none" },
    { stroke: "#12345678" },
    { textColor: "currentColor" },
    { strokeWidth: -0.1 },
    { strokeWidth: 12.1 },
    { strokeWidth: Infinity },
    { opacity: -0.01 },
    { opacity: 1.01 },
    { opacity: NaN },
    { fillOpacity: -0.01 },
    { fillOpacity: 1.01 },
    { fillOpacity: "0.5" },
    { strokeOpacity: -0.01 },
    { strokeOpacity: 1.01 },
    { strokeOpacity: Infinity },
    { cornerRadius: -1 },
    { cornerRadius: 51 },
    { cornerRadius: { topLeft: 15, topRight: 10, bottomLeft: 5 } },
    { cornerRadius: { ...expandCornerRadii(16), bottomLeft: -1 } },
    { cornerRadius: { ...expandCornerRadii(16), bottomRight: 50.1 } },
    { cornerRadius: { ...expandCornerRadii(16), topLeft: "10" } },
    { cornerRadius: { ...expandCornerRadii(16), extra: 0 } },
    { fontSize: 7.9 },
    { fontSize: 145 },
    { fontSize: "24" },
    { strokeStyle: "dash" },
    { fontFamily: "Arial" },
    { fontFamily: "local:Name; color: red" },
    { textAlign: "justify" },
    { verticalAlign: "center" },
    { bold: 1 },
    { italic: "true" },
    { underline: null },
    { svg: "<svg onload='alert(1)'/>" },
  ])("rejects invalid shape settings %j", (patch) => {
    expect(
      boardDocumentSchema.safeParse(
        shapeDocument({ type: "rectangle", ...patch }),
      ).success,
    ).toBe(false);
  });

  it("accepts exact style boundaries and plain text without interpretation", () => {
    const input = shapeDocument({
      type: "rectangle",
      fill: "#aAbBcC",
      strokeWidth: 0,
      opacity: 0,
      fillOpacity: 0,
      strokeOpacity: 1,
      cornerRadius: 0,
      fontSize: 8,
    });
    input.nodes[0].data.text = "<b>plain</b> & <svg>text</svg>";
    expect(boardDocumentSchema.parse(input)).toEqual(input);
    expect(
      shapeSpecSchema.parse({
        type: "rectangle",
        strokeWidth: 12,
        opacity: 1,
        cornerRadius: 50,
        fontSize: 144,
      }),
    ).toEqual({
      type: "rectangle",
      strokeWidth: 12,
      opacity: 1,
      cornerRadius: 50,
      fontSize: 144,
    });
  });

  it("round-trips an absent stroke independently from the fill and line thickness", () => {
    const input = shapeDocument({
      type: "rectangle", stroke: "transparent", strokeWidth: 3, fill: "#fdfdfd",
    });
    expect(boardDocumentSchema.parse(input)).toEqual(input);
  });

  it("enforces the 200000-character text and 1000-node document limits", () => {
    const input = shapeDocument();
    input.nodes[0].data.text = "a".repeat(200000);
    expect(boardDocumentSchema.safeParse(input).success).toBe(true);
    input.nodes[0].data.text += "a";
    expect(boardDocumentSchema.safeParse(input).success).toBe(false);
    input.nodes[0].data.text = "";
    input.nodes = Array.from({ length: 1000 }, (_, index) => ({
      ...input.nodes[0],
      id: `shape-${index}`,
    }));
    expect(boardDocumentSchema.safeParse(input).success).toBe(true);
    input.nodes.push({ ...input.nodes[0], id: "overflow" });
    expect(boardDocumentSchema.safeParse(input).success).toBe(false);
  });
});

describe("shape presentation defaults", () => {
  it("resolves a usable rectangle without changing the saved specification", () => {
    const defaults = {
      type: "rectangle",
      rotation: 0,
      fill: "#dbeafe",
      stroke: "#3b82f6",
      strokeWidth: 2,
      strokeStyle: "solid",
      lineDirection: "horizontal",
      lineStart: "none",
      lineEnd: "none",
      fillOpacity: 1,
      strokeOpacity: 1,
      cornerRadius: 0,
      textColor: "#172033",
      fontSize: 24,
      fontFamily: "sans",
      bold: false,
      italic: false,
      underline: false,
      textAlign: "center",
      verticalAlign: "middle",
    };
    expect(resolveShape()).toEqual(defaults);
    const saved = shapeSpecSchema.parse({ type: "rectangle" });
    expect(resolveShape(saved)).toEqual(defaults);
    expect(saved).toEqual({ type: "rectangle" });
  });

  it("uses legacy opacity only for paints without an explicit value", () => {
    const shape = { type: "rectangle" as const, opacity: 0.65 };
    expect(resolveShape(shape)).toMatchObject({ fillOpacity: 0.65, strokeOpacity: 0.65 });
    expect(resolveShape({ ...shape, fillOpacity: 0 })).toMatchObject({ fillOpacity: 0, strokeOpacity: 0.65 });
    expect(resolveShape({ ...shape, strokeOpacity: 0 })).toMatchObject({ fillOpacity: 0.65, strokeOpacity: 0 });
    expect(resolveShape({ ...shape, fillOpacity: 0.3, strokeOpacity: 1 })).toMatchObject({
      fillOpacity: 0.3, strokeOpacity: 1,
    });
  });

  it("defaults rounded corners only for a rounded rectangle", () => {
    expect(resolveShape({ type: "rounded-rectangle" }).cornerRadius).toBe(16);
    expect(resolveShape({ type: "ellipse" }).cornerRadius).toBe(0);
    expect(
      resolveShape({ type: "rounded-rectangle", cornerRadius: 0 }).cornerRadius,
    ).toBe(0);
  });

  it("preserves explicit zero, false, transparency and other style overrides", () => {
    const settings = {
      ...styledShape,
      strokeWidth: 0,
      opacity: 0,
      bold: false,
      italic: false,
      underline: false,
    };
    const { opacity, ...appearance } = settings;
    expect(resolveShape(settings)).toEqual({
      ...appearance,
      fillOpacity: opacity,
      strokeOpacity: opacity,
      rotation: 0,
      lineDirection: "horizontal",
      lineStart: "none",
      lineEnd: "none",
    });
  });
});

describe("shape persistence and copy", () => {
  let directory: string;
  let db: Database;
  let store: ProjectStore;
  let operations: WorkspaceOperations;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "miracle-shapes-"));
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

  it("opens legacy artifact metadata and keeps it through scene reads, full saves and patches", () => {
    const oldDocument = shapeDocument(styledShape);
    const metadata = {
      width: 200,
      childIds: "old text",
      legacyFrame: ["unchanged"],
    };
    const input = {
      ...oldDocument,
      nodes: oldDocument.nodes.map((node) => ({
        ...node,
        data: { ...node.data, frame: metadata },
      })),
    };
    const created = operations.createBoard({
      name: "Legacy import",
      document: input,
    });
    expect(operations.board(created.id).document).toEqual(input);
    const scene = readBoardScene(operations, { id: created.id });
    expect(scene.items[0]).toMatchObject({
      kind: "shape",
      memberCount: undefined,
      layout: undefined,
    });
    const document = structuredClone(created.document);
    document.nodes[0].position.x += 20;
    const saved = operations.updateBoard(created.id, {
      baseRevision: created.revision,
      document,
    });
    const patched = operations.patchBoard(created.id, {
      baseRevision: saved.revision,
      mutationId: randomUUID(),
      operations: [
        {
          type: "update_node",
          id: "shape",
          patch: { data: { title: "Renamed" } },
        },
      ],
    });
    expect(operations.board(patched.id).document.nodes[0].data).toMatchObject({
      title: "Renamed",
      frame: metadata,
    });
  });

  it.each(["board", "presentation"])(
    "saves and reloads all shape styles in a %s",
    (kind) => {
      const document = shapeDocument(styledShape);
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
        name: "Фигуры",
        document: input,
      });
      expect(operations.board(created.id).document).toEqual(input);
      const changed = structuredClone(created.document);
      changed.nodes[0].data.shape = {
        ...styledShape,
        type: "triangle",
        fill: "#ff0000",
        fillOpacity: 0.25,
        strokeOpacity: 0.8,
      };
      changed.nodes[0].data.text = "Изменённый текст";
      const saved = operations.updateBoard(created.id, {
        baseRevision: created.revision,
        mutationId: randomUUID(),
        document: changed,
      });
      expect(operations.board(saved.id).document).toEqual(changed);
    },
  );

  it("applies agent shape updates as full replacements while keeping text", () => {
    const created = operations.createBoard({
      name: "Фигуры",
      document: shapeDocument(styledShape),
    });
    const saved = operations.patchBoard(created.id, {
      baseRevision: created.revision,
      mutationId: randomUUID(),
      operations: [
        {
          type: "update_node",
          id: "shape",
          patch: { data: { shape: { type: "hexagon", strokeWidth: 0 } } },
        },
      ],
    });
    expect(operations.board(saved.id).document.nodes[0].data).toEqual({
      title: "Фигура",
      kind: "shape",
      text: "Привет",
      shape: { type: "hexagon", strokeWidth: 0 },
    });
  });

  it("persists role references from agent patches and rejects an unknown role without partial changes", () => {
    const board = operations.createBoard({ name: "Фигуры", document: shapeDocument() });
    const shape = { type: "rectangle", fill: "role:card", stroke: "role:border", textColor: "role:text" };
    const saved = operations.patchBoard(board.id, {
      baseRevision: board.revision,
      mutationId: randomUUID(),
      operations: [{ type: "update_node", id: "shape", patch: { data: { shape } } }],
    });
    expect(operations.board(board.id).document.nodes[0].data.shape).toEqual(shape);
    expect(() => operations.patchBoard(board.id, {
      baseRevision: saved.revision,
      mutationId: randomUUID(),
      operations: [
        { type: "update_node", id: "shape", patch: { width: 400 } },
        { type: "update_node", id: "shape", patch: { data: { shape: { ...shape, fill: "role:typo" } } } },
      ],
    })).toThrow();
    expect(operations.board(board.id)).toEqual(saved);
  });

  it("rejects an invalid agent update atomically", () => {
    const created = operations.createBoard({
      name: "Фигуры",
      document: shapeDocument(styledShape),
    });
    expect(() =>
      operations.patchBoard(created.id, {
        baseRevision: created.revision,
        mutationId: randomUUID(),
        operations: [
          { type: "update_node", id: "shape", patch: { width: 140 } },
          {
            type: "update_node",
            id: "shape",
            patch: {
              data: {
                text: "Must not persist",
                shape: { type: "arrow", opacity: 2 },
              },
            },
          },
        ],
      }),
    ).toThrow(
      expect.objectContaining({
        issues: expect.arrayContaining([
          expect.objectContaining({
            path: ["operations", 1, "patch", "data", "shape", "opacity"],
            maximum: 1,
          }),
        ]),
      }),
    );
    expect(operations.board(created.id)).toEqual(created);
  });

  it.each(["node", "edge"])(
    "locates a duplicate %s ID and rolls back earlier operations",
    (kind) => {
      const edge = {
        id: "connector",
        source: "shape",
        targetPoint: { x: 25, y: 30 },
      };
      const document = { ...shapeDocument(styledShape), edges: [edge] };
      const created = operations.createBoard({ name: "Board", document });
      const duplicate =
        kind === "node"
          ? { type: "add_node", node: document.nodes[0] }
          : { type: "add_edge", edge };
      expect(() =>
        operations.patchBoard(created.id, {
          baseRevision: created.revision,
          mutationId: randomUUID(),
          operations: [
            { type: "update_node", id: "shape", patch: { width: 140 } },
            duplicate,
            duplicate,
          ],
        }),
      ).toThrow(
        expect.objectContaining({
          issues: [
            expect.objectContaining({ path: ["operations", 1, kind, "id"] }),
            expect.objectContaining({ path: ["operations", 2, kind, "id"] }),
          ],
        }),
      );
      expect(operations.board(created.id)).toEqual(created);
    },
  );

  it("allows a temporary duplicate edge when a later operation removes its old endpoint", () => {
    const shape = shapeDocument(styledShape).nodes[0];
    const old = {
      id: "connector",
      source: shape.id,
      targetPoint: { x: 25, y: 30 },
    };
    const replacement = { ...old, source: "kept" };
    const created = operations.createBoard({
      name: "Board",
      document: {
        schemaVersion: 1,
        nodes: [shape, { ...shape, id: "kept" }],
        edges: [old],
      },
    });
    const saved = operations.patchBoard(created.id, {
      baseRevision: created.revision,
      mutationId: randomUUID(),
      operations: [
        { type: "add_edge", edge: replacement },
        { type: "remove_node", id: shape.id },
      ],
    });
    expect(saved.document.edges).toEqual([replacement]);
  });

  it("reports the repeated slide ID at its index in a presentation document", () => {
    const slide = { id: "cover", title: "Cover", background: "#ffffff" };
    const result = boardDocumentSchema.safeParse({
      schemaVersion: 1,
      kind: "presentation",
      nodes: [],
      edges: [],
      slides: [slide, { ...slide, id: "detail" }, slide],
    });
    expect(result.error?.issues).toEqual([
      expect.objectContaining({ path: ["slides", 2, "id"] }),
    ]);
  });

  it("points at the submitted slide ID when adding an existing slide a second time", () => {
    const deck = operations.createBoard({ name: "Deck", kind: "presentation" });
    const slide = deck.document.slides![0];
    expect(() =>
      operations.patchBoard(deck.id, {
        baseRevision: deck.revision,
        mutationId: randomUUID(),
        operations: [
          { type: "update_slide", id: slide.id, patch: { title: "Discarded" } },
          { type: "add_slide", slide },
        ],
      }),
    ).toThrow(
      expect.objectContaining({
        issues: [
          expect.objectContaining({ path: ["operations", 1, "slide", "id"] }),
        ],
      }),
    );
    expect(operations.board(deck.id)).toEqual(deck);
  });

  it.each([
    [{ type: "remove_edge" }, ["operations", 0, "id"]],
    [{ type: "add_node" }, ["operations", 0, "node"]],
    [{ type: "add_edge", edge: {} }, ["operations", 0, "edge", "id"]],
    [
      { type: "update_node", id: "shape", patch: { width: "abc" } },
      ["operations", 0, "patch", "width"],
    ],
  ])(
    "rejects malformed operations before applying a later edit",
    (operation, path) => {
      const created = operations.createBoard({
        name: "Board",
        document: shapeDocument(styledShape),
      });
      expect(() =>
        operations.patchBoard(created.id, {
          baseRevision: created.revision,
          mutationId: randomUUID(),
          operations: [operation, { type: "remove_node", id: "shape" }],
        }),
      ).toThrow(
        expect.objectContaining({
          issues: expect.arrayContaining([expect.objectContaining({ path })]),
        }),
      );
      expect(operations.board(created.id)).toEqual(created);
    },
  );

  it.each(["node", "edge", "slide"])(
    "locates a missing %s in the patch without logging the submitted ID",
    (kind) => {
      const created = operations.createBoard({
        name: "Deck",
        kind: "presentation",
      });
      const mutation = {
        baseRevision: created.revision,
        mutationId: randomUUID(),
        operations: [
          { type: "update_" + kind, id: "PRIVATE_CONTENT", patch: {} },
        ],
      };
      expect(() => operations.patchBoard(created.id, mutation)).toThrow(
        expect.objectContaining({
          code: "BOARD_PATCH_TARGET_NOT_FOUND",
          statusCode: 404,
          message: expect.stringMatching(
            /^operations\[0\]\.id.*read_board_scene/,
          ),
        }),
      );
      expect(() => operations.patchBoard(created.id, mutation)).not.toThrow(
        /PRIVATE_CONTENT/,
      );
      expect(operations.board(created.id)).toEqual(created);
    },
  );

  it("guides a misplaced node title to patch.data.title without exposing arbitrary keys", () => {
    const created = operations.createBoard({
      name: "Board",
      document: shapeDocument(styledShape),
    });
    expect(() =>
      operations.patchBoard(created.id, {
        baseRevision: created.revision,
        mutationId: randomUUID(),
        operations: [
          {
            type: "update_node",
            id: "shape",
            patch: { title: "title", PRIVATE_KEY: true },
          },
        ],
      }),
    ).toThrow(
      expect.objectContaining({
        issues: [
          expect.objectContaining({
            path: ["operations", 0, "patch"],
            message: expect.stringContaining("patch.data.title"),
          }),
        ],
      }),
    );
  });

  it("locates a broken endpoint in the operation that introduced it", () => {
    const created = operations.createBoard({
      name: "Board",
      document: shapeDocument(styledShape),
    });
    expect(() =>
      operations.patchBoard(created.id, {
        baseRevision: created.revision,
        mutationId: randomUUID(),
        operations: [
          { type: "update_node", id: "shape", patch: { width: 140 } },
          {
            type: "add_edge",
            edge: { id: "edge", source: "shape", target: "wrong" },
          },
        ],
      }),
    ).toThrow(
      expect.objectContaining({
        issues: [
          expect.objectContaining({
            path: ["operations", 1, "edge", "target"],
            message: "Связь ссылается на отсутствующий блок",
          }),
        ],
      }),
    );
    expect(operations.board(created.id)).toEqual(created);
  });

  it("roundtrips clipboard shape data into a new node and saves its styles", () => {
    const created = operations.createBoard({
      name: "Фигуры",
      document: shapeDocument(styledShape),
    });
    const fragment = createBoardFragment(
      created,
      "workspace",
      new Set(["shape"]),
    );
    expect(fragment).not.toBeNull();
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
    const pasted = pasteBoardFragment(copied!, created, { x: 600, y: 400 }, 0);
    const saved = operations.updateBoard(created.id, {
      baseRevision: created.revision,
      mutationId: randomUUID(),
      document: pasted.document,
    });
    const nodes = operations.board(saved.id).document.nodes;
    expect(nodes).toHaveLength(2);
    expect(nodes[1].id).not.toBe(nodes[0].id);
    expect(nodes[1].position).not.toEqual(nodes[0].position);
    expect(nodes[1].data).toEqual({
      title: "Фигура",
      kind: "shape",
      text: "Привет",
      shape: styledShape,
    });
    expect(nodes[1].width).toBe(240);
    expect(nodes[1].height).toBe(160);
  });
});
