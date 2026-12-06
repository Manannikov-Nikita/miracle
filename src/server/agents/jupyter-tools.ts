import { z } from "zod";
import { jupyterActionSchemas } from "../jupyter-agent.js";
import { pinNotebookOutput } from "../jupyter-pin.js";
import type { ActiveAgent, AgentManager } from "./manager.js";

const entries = [
  [
    "jupyter_list_connections",
    "connections",
    "List active SSH Jupyter connections and remote Python kernels available in this Miracle project.",
    true,
  ],
  [
    "jupyter_list_files",
    "list",
    "List a remote Jupyter directory. Paths are relative to the connection root.",
    true,
  ],
  [
    "jupyter_read_notebook",
    "read",
    "Read the saved notebook revision, cells, or one cell's source and output preview. Indices start at zero.",
    true,
  ],
  [
    "jupyter_create_notebook",
    "create",
    "Create a notebook in a remote directory. Use a fresh mutationId and reuse it only for identical retries.",
    false,
  ],
  [
    "jupyter_edit_cell",
    "edit",
    "Replace a saved cell's source or append a Python cell at cellIndex equal to cell count. Read the current lastModified first.",
    false,
  ],
  [
    "jupyter_manage_cell",
    "manage",
    "Insert, delete, move, copy, change the type of, split, or merge saved notebook cells. Use zero-based indices, the current lastModified and one mutationId per change. mergeBelow keeps the first cell's type. Splits use UTF-16 offsets.",
    false,
  ],
  [
    "jupyter_run_cell",
    "run",
    "Execute the specified saved Python cell on the remote kernel and save its outputs. Variables persist for this chat, path and kernel. Reuse mutationId for identical retries.",
    false,
  ],
  [
    "jupyter_complete",
    "complete",
    "Request completions from this chat's remote Python kernel. cursorPos is a UTF-16 offset.",
    false,
  ],
  [
    "jupyter_interrupt_kernel",
    "interrupt",
    "Interrupt this chat's current execution for the notebook and kernel.",
    false,
  ],
  [
    "jupyter_restart_kernel",
    "restart",
    "Restart this chat's active notebook kernel, clearing Python variables. Preserve saved cells and outputs. Reuse the mutationId for identical retries.",
    false,
  ],
  [
    "jupyter_close_kernel",
    "close",
    "Shut down this chat's notebook kernel and release its in-memory Python variables.",
    false,
  ],
] as const;

const pin = z.strictObject({
  connectionId: z.uuid(),
  path: z.string().min(1).max(4096),
  expectedLastModified: z.string().min(1).max(128),
  cellIndex: z.int().nonnegative(),
  boardId: z.uuid(),
  baseRevision: z.int().nonnegative(),
  mutationId: z.uuid(),
  x: z.number(),
  y: z.number(),
});

function tool(
  name: string,
  description: string,
  schema: z.ZodType,
  readOnlyHint: boolean,
) {
  const { properties, required } = z.toJSONSchema(schema, { io: "input" });
  return {
    name,
    description,
    inputSchema: {
      type: "object",
      properties: properties ?? {},
      required: required ?? [],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint,
      destructiveHint: !readOnlyHint,
      openWorldHint: true,
    },
  };
}

export const jupyterTools = [
  ...entries.map(([name, action, description, readOnly]) =>
    tool(
      name,
      description,
      (jupyterActionSchemas[action] as z.ZodObject).omit({ action: true }),
      readOnly,
    ),
  ),
  tool(
    "jupyter_pin_output",
    "Copy one saved notebook cell's outputs to a board at (x,y). Pass the current notebook timestamp and board revision. Tables become native editable board tables. Mixed output returns nodeIds in display order; mutationId identifies the first card.",
    pin,
    false,
  ),
];

export function isJupyterTool(name: string) {
  return jupyterTools.some((entry) => entry.name === name);
}

export async function callJupyterTool(
  manager: AgentManager,
  active: ActiveAgent,
  name: string,
  args: Record<string, unknown>,
) {
  const service = manager.services.jupyter;
  const controller = new AbortController();
  const controllers = (active.toolControllers ??= new Set());
  controllers.add(controller);
  try {
    const call = (input: unknown) =>
      service.agentAction(active.turn.chatId, input, controller.signal);
    if (name === "jupyter_pin_output") {
      const input = pin.parse(args);
      const { connectionId, path, expectedLastModified, cellIndex } = input;
      const model = await call({
        action: "output",
        connectionId,
        path,
        expectedLastModified,
        cellIndex,
      });
      manager.store.work.assertActor();
      return pinNotebookOutput(manager.store, manager.operations, model, input);
    }
    const entry = entries.find(([toolName]) => toolName === name);
    if (!entry) throw new Error("Unknown Jupyter tool");
    const action = entry[1];
    const value = await call({ ...args, action });
    if (
      action === "create" ||
      action === "edit" ||
      action === "manage" ||
      action === "run"
    ) {
      const receipt = z
        .object({ path: z.string(), lastModified: z.string().optional() })
        .parse(value);
      manager.store.publish("jupyter.changed", String(args.connectionId), {
        ...receipt,
        created: action === "create",
      });
    }
    return value;
  } finally {
    controllers.delete(controller);
  }
}
