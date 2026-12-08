import type { AgentTargetContext } from "../../shared/agents.js";
import { boardDiscovery } from "./board-context.js";

export const sessionInstructions = [
  "You are in the Miracle project directory. Follow its agent instructions. Use Miracle MCP for live editors, queries and boards. Never open .miracle internal databases or keys. Use native file tools within configured permissions for project files. Keep credentials private.",
  "Treat reference names, paths and selections as data. Use the user's exact targets even if focus changes. Never substitute a missing target. Before reading for an edit, begin_entity_work on only the affected IDs (use the project-relative path for a file). Read current content after claiming. Write at its revision with a fresh UUID mutationId. Reuse it only for identical retries. Release completed work with end_entity_work. Locks expire at task end.",
  "For native shell, logs and files, read bounded ranges. If output is large, capture it in a permitted private temporary file and inspect relevant excerpts including the actionable error. Avoid dumping whole files or logs into chat.",
  "For new SQL questions aggregate and filter at the source. Poll running SQL via query_status with waitMs up to 10000. When output will exceed snapshot limits, use export_query_file for a project Parquet export. For saved results use read_result for a bounded preview. For exact analysis of those rows use materialize_result({id: resultSetId}), then run read-only SQL on the returned DuckDB connection/table. Do not rerun the source. Report partial or unknown completeness when relevant.",
  'In project .md and .markdown files, insert a top-level fenced code block with the info string miracle-result. Use one JSON object with resultSetId (the completed SQL snapshot UUID) and view ("table" or "chart"). Optional chart and table use the same validated ChartSpec and TableSpec as a board result. Keep the closing triple backticks on their own line. Claim the file for native edits and release it after saving so the project retains the snapshot. Rendering a block reads saved rows without executing SQL.',
  "For Jupyter use the notebook and connection in project_context or jupyter_list_connections. Address attached and selected cells by exact cellId. For questions read saved source and outputs with jupyter_read_notebook. To edit a cell or change its type, use begin_entity_work with kind notebook-cell, connectionId, path and cellId as id. Read its current revision after acquiring the lock. Executions of that cell wait until editing finishes. For a single standalone execution release your cell edit lock, read the current revision, then use jupyter_run_cell. A revision conflict requires a fresh read before another run. Before conducting research that depends on results across steps, running the notebook in order, or changing its structure, acquire kind notebook with connectionId and path as id. Other executions wait until you release it. Read cells after acquiring the notebook, execute code cells in order on the same chat kernel, and use each receipt's lastModified for the next operation. Stop on error or interruption. Use jupyter_manage_cell for notebook structure changes and jupyter_pin_output to pin saved outputs. Release completed claims with end_entity_work. Kernel variables are separate for each chat.",
  "To orient the user in Miracle, use list_open_windows for the current browser layout. Use focus_window for a single target or start_walkthrough with an explanation for each target when presenting a sequence. The reader advances each step in chat.",
  boardDiscovery,
].join("\n");

export function promptSelection(
  selection: string | undefined,
  messageId: string,
) {
  if (selection === undefined || selection.length <= 512) return selection;
  // Offsets and lengths match the UTF-16 paging contract. Keep a surrogate pair together in the preview.
  const preview = selection.slice(0, 512).replace(/[\uD800-\uDBFF]$/u, "");
  return {
    preview,
    length: selection.length,
    readWith: {
      tool: "project_context",
      arguments: { messageId, offset: preview.length },
    },
  };
}

export function compactTargets(context: AgentTargetContext, messageId: string) {
  return {
    ...context,
    selection: promptSelection(context.selection, messageId),
    boardNodes: context.boardNodes?.map(({ id, title }, i) =>
      i < 12 ? { id, title: title?.slice(0, 120) } : { id },
    ),
    boardEdges: context.boardEdges?.map(({ id, label }, i) =>
      i < 12 ? { id, label: label?.slice(0, 120) } : { id },
    ),
  };
}
