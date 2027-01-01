import { z } from "zod";
import {
  boardDocumentSchema,
  presentationSlideSchema,
} from "../shared/board-schema.js";
import { PRESENTATION_MAX_SLIDES } from "../shared/presentation.js";
import { PRESENTATION_LAYOUTS } from "../shared/presentation-layouts.js";
import { surfacePaddingSchema } from "../shared/board-padding.js";

const node = boardDocumentSchema.shape.nodes.element.shape;
const edge = boardDocumentSchema.shape.edges.element.shape;
const slide = presentationSlideSchema.shape;
const pointPatch = edge.sourcePoint.nullable();

export const nodePatchSchema = z.strictObject({
  position: z.object({ x: z.number(), y: z.number() }).optional(),
  width: z.number().optional(),
  height: z.number().optional(),
  data: z.record(z.string(), z.unknown()).optional(),
});

export const edgePatchSchema = z.strictObject({
  label: edge.label,
  labelPosition: edge.labelPosition.nullable(),
  labelOffset: pointPatch,
  appearance: edge.appearance,
  source: edge.source.nullable(),
  target: edge.target.nullable(),
  sourcePoint: pointPatch,
  targetPoint: pointPatch,
  sourceHandle: edge.sourceHandle.nullable(),
  targetHandle: edge.targetHandle.nullable(),
  bend: pointPatch,
});

export const slidePatchSchema = presentationSlideSchema
  .omit({ id: true })
  .partial();

// Keep the required node envelope and scalar constraints in the tool catalog.
// Detailed chart, frame and presentation settings are discovered through their guides.
const artifact = node.data.options[0];
const settings = z.object({});
const uuid = z.string();
const grid = z.object({});
const slideInput = presentationSlideSchema.extend({ grid: grid.optional() }).partial();
const newSlide = slideInput.clone();
const updatedSlide = slideInput.clone();
const nodeData = artifact.extend({
  kind: z.enum([...artifact.shape.kind.options, "frame", "notebook-output", "function-plot", "drawing"]),
  drawing: settings.optional(),
  functionPlot: settings.optional(),
  frame: z.unknown().optional(),
  chart: settings.optional(),
  customChart: settings.optional(),
  image: settings.optional(),
  shape: settings.optional(),
  table: settings.optional(),
  linkedView: settings.optional(),
  slideTable: settings.optional(),
  visualTable: settings.optional(),
  source: settings.optional(),
  resultSetId: uuid.optional(),
});
const editableData = nodeData.partial().extend({ color: nodeData.shape.color.nullable() });
const newNodeData = z.unknown();
// Advertise the same { x, y } value for node positions and edge points.
const position = edge.sourcePoint.unwrap();
const nodeInput = z.object({ ...node, position, data: newNodeData });
const nodeUpdate = nodePatchSchema.extend({
  position: position.optional(),
  width: node.width,
  height: node.height,
  data: editableData.optional(),
});
const edgeInput = z.object(edge);
const operation = <T extends string, S extends z.ZodRawShape>(
  type: T,
  fields: S,
) => z.strictObject({ type: z.literal(type), ...fields });

const operations = z.discriminatedUnion("type", [
  operation("add_node", { node: nodeInput }),
  operation("update_node", { id: node.id, patch: nodeUpdate }),
  operation("add_edge", { edge: edgeInput }),
  operation("update_edge", { id: edge.id, patch: edgePatchSchema }),
  operation("add_slide", {
    slide: newSlide,
    layout: z.enum(PRESENTATION_LAYOUTS).optional(),
  }),
  operation("update_slide", {
    id: slide.id,
    patch: updatedSlide,
  }),
  z.strictObject({
    type: z.literal(["remove_node", "remove_edge", "remove_slide"]),
    id: node.id,
  }),
  operation("reorder_slides", {
    slideIds: slide.id.array().max(PRESENTATION_MAX_SLIDES),
  }),
]);

export const boardPatchOperationType = z.enum(
  operations.options.flatMap((op) => [...op.shape.type.values]),
);

// A later operation can complete an added item before the board is validated.
const stagedItem = z.object({ id: node.id });
const stagedNode = stagedItem.extend({ type: node.type });
const operationList = z
  .array(
    z.union([
      operations,
      operation("add_node", { node: stagedNode }),
      operation("add_edge", { edge: stagedItem }),
    ]),
  )
  .max(200);

const fields = z
  .registry<z.core.JSONSchemaMeta>()
  .add(uuid, { id: "uuid", format: "uuid" })
  .add(node.id, { id: "id" })
  .add(node.width.unwrap(), { id: "size" })
  .add(surfacePaddingSchema, { id: "pad" })
  .add(surfacePaddingSchema.options[0], { id: "px" })
  .add(nodeData.shape.titleColor.unwrap(), { id: "rgb" })
  .add(nodeData.shape.titleFontSize.unwrap(), { id: "fontPx" })
  .add(pointPatch, { id: "at" })
  .add(position, { id: "pos" })
  .add(edge.appearance.unwrap(), { id: "line" })
  .add(edge.sourceHandle.unwrap(), { id: "port" })
  .add(slideInput, { id: "slide" })
  .add(newSlide, { required: ["id", "title", "background"] })
  .add(updatedSlide, { not: { required: ["id"] } })
  .add(position.shape.x, { id: "xy" })
  .add(nodeData.shape.textStyle.unwrap().shape.fontFamily.unwrap(), {
    id: "font",
  })
  .add(nodeData.shape.textRuns.unwrap().element, { minProperties: 3 })
  .add(editableData, { id: "nodeData" })
  .add(newNodeData, {
    $ref: "#/$defs/nodeData",
    required: ["kind", "title"],
    properties: { color: { type: "string" } },
  })
  .add(operations, { id: "operation" })
  .add(operationList, {
    if: { maxItems: 1 },
    then: { items: { $ref: "#/$defs/operation" } },
  })
  .add(edgeInput, {
    allOf: ["source", "target"].map((end) => ({
      oneOf: [{ required: [end] }, { required: [end + "Point"] }],
    })),
  })
  .add(nodeData.shape.chart, {
    description: "chart_guide.schema",
  });

export const boardPatchResponse = z.enum(["compact", "document", "items"]);
export const boardPatchInputSchema = z.toJSONSchema(
  z.strictObject({
    id: uuid,
    baseRevision: z.number().int().nonnegative(),
    mutationId: uuid,
    name: z.string().trim().min(1).max(200).optional(),
    response: boardPatchResponse.optional(),
    operations: operationList,
  }),
  {
    io: "input",
    metadata: fields,
    override: ({ zodSchema, jsonSchema: schema }) => {
      // Keep field constraints while omitting redundant JSON Schema keywords.
      if (zodSchema === operations && schema.oneOf) {
        // Only the matching oneOf branch evaluates its properties. Draft
        // 2020-12 can close the union once instead of closing every branch.
        schema.type = "object";
        schema.required = ["type"];
        schema.unevaluatedProperties = false;
        for (const variant of schema.oneOf) {
          delete variant.type;
          delete variant.additionalProperties;
          variant.required = variant.required?.filter(key => key !== "type");
        }
      }
      if (
        (schema.type === "string" || schema.type === "number") &&
        (typeof schema.const === schema.type ||
          (Array.isArray(schema.enum) &&
            schema.enum.every((value) => typeof value === schema.type)))
      )
        delete schema.type;
      if (schema.properties && !Object.keys(schema.properties).length)
        delete schema.properties;
      if (schema.additionalProperties && typeof schema.additionalProperties === "object" &&
          !Object.keys(schema.additionalProperties).length)
        delete schema.additionalProperties;
    },
  },
);

export class BoardPatchTargetError extends Error {
  readonly code = "BOARD_PATCH_TARGET_NOT_FOUND";
  readonly statusCode = 404;

  constructor(index: number, kind: "node" | "edge" | "slide") {
    const reason = {
      node: "блок не найден",
      edge: "связь не найдена",
      slide: "слайд не найден",
    };
    super(
      `operations[${index}].id — ${reason[kind]}. Проверьте ID через read_board_scene.`,
    );
  }
}

/** Keep the request location when validating an individual operation field. */
export function parseBoardPatchField<T>(
  schema: z.ZodType<T>,
  input: unknown,
  path: PropertyKey[],
): T {
  const value = schema.safeParse(input);
  if (value.success) return value.data;
  throw new z.ZodError(
    value.error.issues.map((issue) => {
      if (
        issue.code === "unrecognized_keys" &&
        !issue.path.length &&
        schema instanceof z.ZodObject
      ) {
        const fields = Object.keys(schema.shape).join(", ");
        return {
          code: "custom" as const,
          params: { publicBoardRule: true },
          path,
          message:
            `Допустимые поля — ${fields}.` +
            (schema === nodePatchSchema
              ? " Название блока задайте в patch.data.title."
              : ""),
        };
      }
      return { ...issue, path: [...path, ...issue.path] };
    }),
  );
}
