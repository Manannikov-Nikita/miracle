// Offline MCP mutation benchmark. Run with node --import tsx scripts/test-stand/agent-table.mjs.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database, migrate } from "../../src/server/db.ts";
import { ProjectStore } from "../../src/server/project-store.ts";
import { SecretBox } from "../../src/server/secrets.ts";
import { WorkspaceOperations } from "../../src/server/workspace-operations.ts";
import { createResultVisualTable } from "../../src/shared/visual-table.ts";
import { patchBoardTable, previewBoardTable } from "../../src/server/board-agent.ts";

const root = mkdtempSync(join(tmpdir(), "miracle-agent-table-"));
const db = new Database(join(root, ".miracle"));
let store;
try {
  migrate(db, () => {});
  store = new ProjectStore(db, new SecretBox(Buffer.alloc(32)), {
    projectRoot: root, dataDir: db.dataDir, workspaceId: randomUUID(), instanceId: randomUUID(),
  });
  const ops = new WorkspaceOperations(store, async () => {});
  // 100 groups × 4 categories. A source just past a page boundary checks
  // that the final partial page contributes to the saved projection too.
  const rows = Array.from({ length: 20_001 }, (_, i) =>
    ["g" + (i % 100), "c" + (Math.floor(i / 100) % 4), 1]);
  const result = {
    id: randomUUID(), source: { connectionId: randomUUID(), sql: "SELECT * FROM fixture" },
    rowCount: rows.length, byteCount: Buffer.byteLength(JSON.stringify(rows)),
    columns: ["team", "category", "amount"].map((id, i) => ({ id, name: id, type: i === 2 ? "Int32" : "String" })),
    createdAt: new Date().toISOString(),
  };
  db.query("INSERT INTO result_sets(id,columns,row_count,byte_count,source) VALUES(?1,?2,?3,?4,?5)",
    [result.id, result.columns, result.rowCount, result.byteCount, result.source]);
  const visualTable = createResultVisualTable(result);
  visualTable.columns.push({ id: "metric", name: "Metric", type: "number", formula: "amount * 2" });
  const nodeId = "sales";
  const board = ops.createBoard({
    name: "Sales",
    document: { schemaVersion: 1, edges: [], nodes: [{
      id: nodeId, type: "artifact", position: { x: 0, y: 0 },
      data: { kind: "result", title: "", view: "table", resultSetId: result.id, source: result.source, visualTable },
    }] },
  });
  let metadataReads = 0, rowReads = 0;
  const services = {
    result: async id => { assert.equal(id, result.id); metadataReads++; return result; },
    rows: async (id, offset, limit) => {
      assert.equal(id, result.id);
      rowReads++;
      return rows.slice(offset, offset + limit);
    },
  };
  const times = [];
  const target = { id: board.id, nodeId };
  let baseRevision = board.revision;
  for (let iteration = 0; iteration <= 5; iteration++) {
    metadataReads = rowReads = 0;
    const start = performance.now();
    const saved = await patchBoardTable(ops, services, {
      ...target, baseRevision, mutationId: randomUUID(),
      pivot: { row: "team", column: "category", value: "metric", aggregate: "sum" },
      columns: [{ id: "metric", formula: "amount * " + (iteration % 2 + 2) }],
    });
    if (iteration) times.push(Math.round((performance.now() - start) * 10) / 10);
    assert.equal(saved.rowCount, 100);
    baseRevision = saved.revision;
  }
  const counters = { metadataReads, rowReads };
  const preview = await previewBoardTable(ops, services, { ...target, revision: baseRevision });
  const first = preview.rows.find(row => row[0] === "g0");
  assert.deepEqual(first.slice(1).map(Number).sort((a, b) => a - b), [150, 150, 150, 153]);
  console.log(JSON.stringify({
    rows: rows.length, groups: preview.total, timesMs: times,
    medianMs: [...times].sort((a, b) => a - b)[2], ...counters,
  }));
} finally {
  store?.close();
  db.close();
  rmSync(root, { recursive: true, force: true });
}
