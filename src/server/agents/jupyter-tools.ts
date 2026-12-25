import { z } from "zod";
import { formatAgentObjectLink } from "../../shared/agent-object-link.js";
import {
  toolAnnotations,
  toolInputSchema,
  type ToolAccess,
} from "./tool-schema.js";
import {
  jupyterActionSchemas,
  notebookCellSelector,
} from "../jupyter-agent.js";
import { JUPYTER_MAX_BYTES } from "../jupyter-ssh.js";
import { pinNotebookOutput } from "../jupyter-pin.js";
import { problem } from "../project-store.js";
import type { ActiveAgent, AgentManager } from "./manager.js";

const entries = [
  [
    "jupyter_list_connections",
    "connections",
    "List active Jupyter sessions (direct or SSH). Use connections[].id as connectionId and kernels[].name as kernelName. Locate notebooks with jupyter_list_files.",
    "read",
  ],
  [
    "jupyter_list_files",
    "list",
    "List one remote Jupyter directory, starting at path '' for the root. Use entries[].path relative to this connection. Advance offset by entries.length until total. Only .ipynb files can be read with jupyter_read_notebook.",
    "read",
  ],
  [
    "jupyter_read_notebook",
    "read",
    "Read a saved .ipynb. Follow nextOffset for cell summaries (default 20, max 40). Pass cellId or zero-based cellIndex for one cell, up to 8 output previews and paged source. Pass nextSourceOffset as sourceOffset (UTF-16), checking lastModified across pages. Legacy cellIds expire on revision changes.",
    "read",
  ],
  [
    "jupyter_create_notebook",
    "create",
    "Create a notebook in a remote directory. Pass its filename as name, or omit name to let Jupyter choose. Use a fresh mutationId and reuse it only for identical retries.",
    "write",
  ],
  [
    "jupyter_rename_notebook",
    "rename",
    "Rename a saved notebook within its directory. Pass lastModified from your latest read or write receipt as expectedLastModified. Use the returned path for later actions. Both paths remain reserved until the turn ends. Use a fresh mutationId and reuse it only for identical retries.",
    "destructive",
  ],
  [
    "jupyter_edit_cell",
    "edit",
    "Edit saved source by cellId or zero-based cellIndex. Claim the cell first, then read lastModified for expectedLastModified. Existing outputs remain stale until rerun. To append a code cell claim the notebook and use cellIndex equal to cellCount.",
    "destructive",
  ],
  [
    "jupyter_manage_cell",
    "manage",
    "Insert, delete, move, copy, change the type of, split, or merge saved notebook cells. Supply cellId or zero-based cellIndex, the current lastModified and one mutationId per change. For changeType claim the selected cell. For insert, delete, move, copy, split or mergeBelow claim the entire notebook. mergeBelow keeps the first cell's type. Splits use UTF-16 offsets.",
    "destructive",
  ],
  [
    "jupyter_append_cells",
    "append",
    "Append up to 64 ordered Markdown and Python cells in one save, without executing. Claim the notebook first. Pass the current lastModified as expectedLastModified. Returns cell IDs and indices, not sources.",
    "write",
  ],
  [
    "jupyter_export_result",
    "export_result",
    "With authorization, copy a completed SQL snapshot to a new JSON file beside an existing remote notebook (path). Up to 8 MiB / 100000 rows. Returns Python loader, no rows or SQL text. Use snapshot['columns'] and snapshot['rows']. Never bypass denied transfers.",
    "write",
  ],
  [
    "jupyter_run_notebook",
    "run_notebook",
    "Run all nonempty saved code cells in order on one chat kernel. This reuses state. For a clean run on an existing kernel call jupyter_restart_kernel first. Claim the notebook first. Pass latest lastModified as expectedLastModified. Stops on error and saves each output. Poll queued/running via jupyter_execution_status with the same mutationId and waitMs=10000. Terminal receipt previews last 8 executed cells, inspect others via jupyter_read_notebook. Later outputs after an error are stale.",
    "destructive",
  ],
  [
    "jupyter_run_cell",
    "run",
    "Run a saved Python cell by cellId or zero-based cellIndex on this chat's kernel and save its outputs. Pass latest lastModified as expectedLastModified. If queued or running, poll jupyter_execution_status with the original mutationId. Only this cell is reserved. For dependent steps claim the entire notebook first. On a stale revision read again. Reuse mutationId only for identical retries.",
    "destructive",
  ],
  [
    "jupyter_execution_status",
    "execution_status",
    "Poll this chat's run by connectionId, path and original mutationId. Pass waitMs up to 10000. Check phase and silentMs before interrupting. Silence alone does not mean failure. Terminal ok/error returns saved output previews in cell for a single run or cells for a notebook. Transport failures are tool errors.",
    "read",
  ],
  [
    "jupyter_complete",
    "complete",
    "Request completions from this chat's remote Python kernel. cursorPos is a UTF-16 offset.",
    "destructive",
  ],
  [
    "jupyter_interrupt_kernel",
    "interrupt",
    "Interrupt this chat's current execution for the notebook and kernel.",
    "destructive",
  ],
  [
    "jupyter_restart_kernel",
    "restart",
    "Restart this chat's active notebook kernel, clearing Python variables. Preserve saved cells and outputs. Reuse the mutationId for identical retries.",
    "destructive",
  ],
  [
    "jupyter_close_kernel",
    "close",
    "Shut down this chat's notebook kernel and release its in-memory Python variables.",
    "destructive",
  ],
] as const;

const pin = z.strictObject({
  connectionId: z.uuid(),
  path: z.string().min(1).max(4096),
  expectedLastModified: z.string().min(1).max(128),
  ...notebookCellSelector,
  includeSource: z.boolean().optional(),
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
  access: ToolAccess,
) {
  const { properties, required } = toolInputSchema(schema);
  return {
    name,
    description,
    inputSchema: {
      type: "object",
      properties: properties ?? {},
      required: required ?? [],
      additionalProperties: false,
    },
    annotations: toolAnnotations(access, true),
  };
}

export const jupyterTools = [
  ...entries.map(([name, action, description, access]) =>
    tool(
      name,
      description,
      (jupyterActionSchemas[action] as z.ZodObject).omit({ action: true }),
      access,
    ),
  ),
  tool(
    "jupyter_pin_output",
    "Pin saved outputs by cellId or zero-based cellIndex at (x,y). Pass notebook lastModified as expectedLastModified and board revision as baseRevision. Run edited code first. Tables become board tables. includeSource adds a subtitle. Returns sourceLink, nodeId (mutationId) and, for multiple cards, nodeIds in display order.",
    pin,
    "write",
  ),
];

export function isJupyterTool(name: string) {
  return jupyterTools.some((entry) => entry.name === name);
}

async function loadSnapshot(
  manager: AgentManager,
  active: ActiveAgent,
  input: z.infer<typeof jupyterActionSchemas.export_result>,
  host: string,
  signal: AbortSignal,
) {
  const { connectionId, path, resultSetId } = input;
  const snapshot = await manager.services.result(resultSetId);
  signal.throwIfAborted();
  const { rowCount, byteCount, createdAt, partial } = snapshot;
  if (partial !== false)
    throw problem(
      409,
      "Полнота снимка не подтверждена. Дождитесь завершения SQL-запроса.",
    );
  const limit = JUPYTER_MAX_BYTES / 2;
  const tooLarge = () =>
    problem(
      413,
      "Снимок SQL превышает 8 МиБ или 100 000 строк. Сначала сократите выборку.",
    );
  if (byteCount > limit || rowCount > 100_000) throw tooLarge();
  const decision = await manager.requestPermission(active, {
    tool_name: `передачу снимка SQL (${rowCount} строк) на сервер Jupyter ${host}`,
    input: { resultSetId, connectionId, path, rowCount, byteCount },
  });
  if (
    !decision ||
    typeof decision !== "object" ||
    !("behavior" in decision) ||
    decision.behavior !== "allow"
  )
    throw problem(403, "Передача снимка SQL в Jupyter не разрешена.");
  signal.throwIfAborted();
  manager.store.work.assertActor();
  // Only the selected frozen rows and their schema travel to Jupyter. In
  // particular, QuerySource may contain sensitive SQL literals and stays local.
  const header = JSON.stringify({
    resultSetId,
    createdAt,
    rowCount,
    partial,
    columns: snapshot.columns.map((column) => column.name),
    types: snapshot.columns.map((column) => column.type),
  });
  const parts = [header.slice(0, -1) + ',"rows":['];
  let bytes = Buffer.byteLength(parts[0]) + 2;
  if (bytes > limit) throw tooLarge();
  for (let offset = 0; offset < rowCount;) {
    signal.throwIfAborted();
    const count = Math.min(500, rowCount - offset);
    const rows = await manager.services.rows(resultSetId, offset, count);
    if (
      !rows.length ||
      rows.length > count ||
      rows.some(
        (row) => !Array.isArray(row) || row.length !== snapshot.columns.length,
      )
    )
      throw problem(409, "Сохранённые строки снимка недоступны.");
    const part = (offset ? "," : "") + JSON.stringify(rows).slice(1, -1);
    bytes += Buffer.byteLength(part);
    if (bytes > limit) throw tooLarge();
    parts.push(part);
    offset += rows.length;
  }
  parts.push("]}");
  return { content: parts.join(""), rowCount, partial };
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
  let executionPending = false;
  try {
    const call = (input: unknown) =>
      service.agentAction(active.turn.chatId, input, controller.signal);
    if (name === "jupyter_pin_output") {
      const input = pin.parse(args);
      const { connectionId, path, expectedLastModified, cellId, cellIndex } =
        input;
      const model = await call({
        action: "output",
        connectionId,
        path,
        expectedLastModified,
        cellIndex,
        cellId,
      });
      manager.store.work.assertActor();
      const selected = z
        .object({ cellIndex: z.int().nonnegative(), cellId: z.string() })
        .parse(model);
      const sourceLink = formatAgentObjectLink({
        kind: "notebook",
        connectionId,
        path,
        cellId: selected.cellId,
        profileScope: service.profileScopeForConnection(connectionId),
      });
      const pinned = pinNotebookOutput(
        manager.store,
        manager.operations,
        model,
        {
          ...input,
          cellIndex: cellIndex ?? selected.cellIndex,
        },
      );
      return {
        ...pinned,
        sourceLink,
        source: {
          connectionId,
          path,
          ...selected,
          lastModified: expectedLastModified,
        },
      };
    }
    const entry = entries.find(([toolName]) => toolName === name);
    if (!entry) throw new Error("Unknown Jupyter tool");
    const action = entry[1];
    if (action === "export_result") {
      const input = jupyterActionSchemas.export_result.parse({
        ...args,
        action,
      });
      return await service.agentAction(
        active.turn.chatId,
        input,
        controller.signal,
        (host) => loadSnapshot(manager, active, input, host, controller.signal),
      );
    }
    const value = await call({ ...args, action });
    executionPending =
      (action === "run" || action === "run_notebook") &&
      Boolean(
        value &&
        typeof value === "object" &&
        "status" in value &&
        (value.status === "running" || value.status === "queued"),
      );
    return value;
  } finally {
    // A pending cell keeps using the start call's signal after its MCP receipt.
    if (!executionPending) controllers.delete(controller);
  }
}
