import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Ajv2020 from "ajv/dist/2020";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AgentManager, type AgentToolServices } from "../src/server/agents/manager";
import { resolveMcpCall } from "../src/server/agents/tool-search";
import { callMiracleTool, miracleTools } from "../src/server/agents/tools";
import { Database, migrate } from "../src/server/db";
import type { presentationGuide } from "../src/server/presentation-guide";
import { ProjectStore } from "../src/server/project-store";
import { SecretBox } from "../src/server/secrets";
import { WorkspaceOperations } from "../src/server/workspace-operations";
import { defaultTextStyles, type TextStylePreset } from "../src/shared/font-preferences";
import type { BoardNode } from "../src/shared/types";

vi.mock("../src/server/agents/adapter", () => ({
  startAgentTurn: () => {
    let finish!: () => void;
    return {
      completion: new Promise((resolve) => { finish = () => resolve({}); }),
      cancel: async () => finish(),
      respond: () => {},
    };
  },
}));

let root: string, db: Database, store: ProjectStore, manager: AgentManager;
const presets = (fontSize: number, textColor: string): TextStylePreset[] =>
  defaultTextStyles.map((style, index) =>
    index === 1 ? { name: "Подпись", fontSize, fontFamily: "humanist", textColor } : style);
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "miracle-text-mcp-")));
  vi.stubEnv("MIRACLE_INSTALL_ROOT", join(root, "install"));
  const dataDir = join(root, ".miracle");
  db = new Database(dataDir);
  migrate(db, () => {});
  store = new ProjectStore(db, new SecretBox(Buffer.alloc(32, 1)), {
    projectRoot: root, dataDir, workspaceId: randomUUID(), instanceId: randomUUID(),
  });
  manager = new AgentManager(
    store, new WorkspaceOperations(store, async () => {}),
    {} as AgentToolServices, () => "http://127.0.0.1",
  );
  const profile = store.saveProfile({ name: "Fixture", provider: "codex", command: "codex" });
  const chat = store.createChat({ profileId: profile.id });
  manager.start(chat.id, {
    content: "Format labels", clientRequestId: randomUUID(),
    colorContext: {
      theme: "material-dark",
      fonts: { textStyles: { board: presets(18, "role:accent"), presentation: presets(26, "#123aBc") } },
    },
  });
});
afterEach(async () => {
  await manager.close();
  store.close();
  db.close();
  rmSync(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

function call(via: "read_tool" | "call_tool", name: string, args: object) {
  const active = manager.active!;
  const action = resolveMcpCall(manager.availableTools(active), via, { name, arguments: args });
  return callMiracleTool(manager, active, action.name, action.input);
}

async function guide<K extends "text" | "sticky" | "shapes">(section: K) {
  const page = await call("read_tool", "presentation_guide", { section });
  return (page as Pick<typeof presentationGuide, K>)[section];
}

const validate = new Ajv2020({ strict: false, validateFormats: false }).compile(
  miracleTools.find(t => t.name === "board_patch")!.inputSchema,
);

it("keeps every presentation_guide section discoverable and readable in one response", async () => {
  const index = await call("read_tool", "presentation_guide", {}) as { sections: string[] };
  expect(index.sections).toEqual(expect.arrayContaining(["text", "sticky", "shapes", "typography", "frame"]));
  expect(Buffer.byteLength(JSON.stringify(index))).toBeLessThan(1500);
  for (const section of index.sections) {
    const page = await call("read_tool", "presentation_guide", { section });
    expect(page).toHaveProperty(section);
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(8192);
  }
  const { textRun } = await guide("text");
  const accepts = new Ajv2020({ strict: false }).compile(textRun);
  expect(accepts({ start: 0, end: 1 })).toBe(false);
  expect(accepts({ start: 0, end: 1, bold: false })).toBe(true);
});

it("reads project preset colors ahead of personal settings and leaves automatic colors unset", async () => {
  const styles = presets(20, "#627a91");
  writeFileSync(join(root, ".mir"), JSON.stringify({
    version: 1, fonts: { textStyles: { board: styles } },
  }));
  const result = await call("read_tool", "get_text_styles", { kind: "board" });
  expect(result).toMatchObject({ source: ".mir", styles, usage: expect.stringContaining("textColor") });
  expect(result).not.toHaveProperty("styles.0.textColor");
});

it.each(["board", "presentation"])("applies the published text recipes through MCP on a %s", async kind => {
  const text = await guide("text");
  const sticky = await guide("sticky");
  const shapes = await guide("shapes");
  const operations = [text.operation, sticky.operation, shapes.operation];
  const board = await call("call_tool", "create_board", {
    name: "Типографика", kind, mutationId: randomUUID(), response: "document",
  }) as { id: string; revision: number; document: { slides?: { id: string }[] } };
  const { id } = board;
  const slideId = board.document.slides?.[0].id;
  if (kind === "presentation") expect(slideId).toBeTruthy();
  const nodeIds = operations.map(op => op.node.id);
  const patch = async (baseRevision: number, edits: object[]) => {
    const request = { id, baseRevision, operations: edits, mutationId: randomUUID() };
    for (const edit of edits)
      expect(validate({ ...request, operations: [edit] })).toBe(true);
    return await call("call_tool", "board_patch", request) as { revision: number };
  };
  const read = async (revision: number) => {
    const result = await call("read_tool", "read_board_items", {
      id, revision, nodeIds, dataFields: ["kind", "text", "textStyle", "textRuns", "shape", "color"],
    }) as { jsonChunk: string; nextOffset: number | null };
    expect(result.nextOffset).toBeNull();
    return (JSON.parse(result.jsonChunk).nodes as BoardNode[]).map(node => node.data);
  };
  const created = await patch(board.revision, operations.map(({ type, node }) => ({
    type, node: slideId ? { ...node, slideId } : node,
  })));
  const entities = nodeIds.map(id => ({ kind: "board-node", boardId: board.id, id }));
  await call("call_tool", "begin_entity_work", { entities });
  const data = await read(created.revision);
  expect(data.map(({ text, textRuns }) => text!.slice(textRuns![0].start, textRuns![0].end)))
    .toEqual(["18%", "срок", "5"]);
  expect(data[0].textStyle).toEqual(text.operation.node.data.textStyle);
  expect(data[1].color).toBe(sticky.operation.node.data.color);
  expect(data[2].shape).toEqual(shapes.operation.node.data.shape);

  const { styles } = await call("read_tool", "get_text_styles", { kind }) as { styles: TextStylePreset[] };
  const { fontSize, fontFamily, textColor } = styles.find(style => style.name === "Подпись")!;
  expect(fontSize).toBe(kind === "board" ? 18 : 26);
  expect(fontFamily).toBe("humanist");
  expect(textColor).toBe(kind === "board" ? "role:accent" : "#123aBc");
  const textStyle = { ...data[0].textStyle, fontFamily, fontSize, textColor };
  const edited = await patch(created.revision, [
    sticky.reset,
    { type: "update_node", id: nodeIds[0], patch: { data: { text: "Итог " + data[0].text, textStyle } } },
    { type: "update_node", id: nodeIds[2], patch: {
      data: { shape: { ...data[2].shape, fontFamily, fontSize, textColor } },
    } },
  ]);
  const [heading, note, shape] = await read(edited.revision);
  expect(heading.textStyle).toEqual(textStyle);
  expect(heading.textRuns).toEqual([{ start: 13, end: 16, bold: true, fontSize: 48 }]);
  expect(note).not.toHaveProperty("color");
  expect(note.textStyle).toEqual({ italic: true });
  expect(note.textRuns).toEqual(data[1].textRuns);
  expect(shape.shape).toEqual({ ...data[2].shape, fontFamily, fontSize, textColor });
  expect(shape.textRuns).toEqual(data[2].textRuns);
  // The emoji starts at UTF-16 offset 5. Splitting it must reject the entire batch.
  await expect(patch(edited.revision, [
    { type: "update_node", id: nodeIds[1], patch: { data: { textRuns: [] } } },
    { type: "update_node", id: nodeIds[0], patch: {
      data: { textRuns: [{ start: 5, end: 6, bold: true }] },
    } },
  ])).rejects.toThrow(/диапазон/);
  expect(await read(edited.revision)).toEqual([heading, note, shape]);
  await call("call_tool", "end_entity_work", { entities });
});
