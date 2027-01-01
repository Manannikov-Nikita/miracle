import { expect, it } from "vitest";
import { createToolNode } from "../src/client/board/canvas-tools";
import { toArtifactFlowNode } from "../src/client/board/flow-nodes";
import { boardDocumentSchema } from "../src/shared/board-schema";
import { createFunctionPlot, functionPlotSchema } from "../src/shared/function-plot";

it("places a draggable plot at the requested point and round-trips both directions", () => {
  const node = createToolNode({ kind: "function-plot" }, { x: 400, y: 300 }, { id: "plot" });
  expect(node.position).toEqual({ x: 400 - node.width / 2, y: 300 - node.height / 2 });
  expect(toArtifactFlowNode(node, null).dragHandle).toBe(".board-artifact-function-plot");
  if (node.data.kind !== "function-plot") throw Error("not a plot");
  const spec = node.data.functionPlot;
  spec.functions.push({ id: "second", variable: "y", expression: "y^2 / 3", color: "#bc7254", visible: true });
  spec.xMax = 15;
  spec.showGrid = false;
  const doc = { schemaVersion: 1, nodes: [node], edges: [] };
  expect(boardDocumentSchema.parse(JSON.parse(JSON.stringify(doc)))).toEqual(doc);
  expect(createFunctionPlot().functions).toHaveLength(1);
});

it("accepts empty axes and rejects invalid ranges, duplicate curves and incomplete drafts", () => {
  const spec = createFunctionPlot();
  const curve = spec.functions[0];
  expect(functionPlotSchema.safeParse({ ...spec, functions: [] }).success).toBe(true);
  for (const patch of [
    { xMin: spec.xMax }, { yMax: NaN }, { xMin: -1e10 },
    { functions: [curve, curve] },
    { functions: [{ ...curve, expression: "sin(" }] },
    { functions: [{ ...curve, expression: "x", variable: "y" }] },
  ]) expect(functionPlotSchema.safeParse({ ...spec, ...patch }).success).toBe(false);
});
