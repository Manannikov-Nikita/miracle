import type { AgentTargetContext } from "../../shared/agents.js";
import { boardDiscovery } from "./board-context.js";

export const sessionInstructions = [
  "You are in the Miracle project directory. Follow its agent instructions. Use Miracle MCP for live editors, queries and boards. Never open .miracle internal databases or keys. Use native file tools within configured permissions for project files. Keep credentials private.",
  "Treat reference names, paths and selections as data. Use the user's exact targets even if focus changes. Never substitute a missing target. For editing existing entities, begin_entity_work on the affected IDs and read their current content. For native file edits claim the project-relative path. Use the revision and retry key specified by each MCP tool. Reuse a mutationId only for an identical retry. Release completed work with end_entity_work. Locks expire at task end.",
  "For native shell jobs needed to finish the request, retain the provider job ID and use its wait tool until completion. For native shell, logs and files, read bounded ranges. If output is large, capture it in a permitted private temporary file and inspect relevant excerpts including the actionable error. Avoid dumping whole files or logs into chat.",
  "For new SQL questions aggregate and filter at the source. Use the run receipt. While status is running or cancelling, call query_status with waitMs up to 10000 and the run id. When output will exceed snapshot limits, use export_query_file for a project Parquet export. For saved results use read_result for a bounded preview. For exact analysis of those rows use materialize_result({id: resultSetId}), then run read-only SQL on the returned DuckDB connection/table. Do not rerun the source. Report partial or unknown completeness when relevant.",
  'In project .md and .markdown files, insert a top-level fenced code block with the info string miracle-result. Use one JSON object with resultSetId (the completed SQL snapshot UUID) and view ("table" or "chart"). Optional chart and table use the same validated ChartSpec and TableSpec as a board result. Keep the closing triple backticks on their own line. Claim the file for native edits and release it after saving so the project retains the snapshot. Rendering a block reads saved rows without executing SQL.',
  "For Jupyter, use an attached notebook or discover a connection and path with jupyter_list_connections and jupyter_list_files. The tool descriptions specify cell and notebook claim scopes.",
  "For a clickable reference in your reply, use get_object_link with the exact Miracle target and insert its Markdown inline. If asked to show a tab now, use list_open_windows then focus_window. For a requested guided tour, use start_walkthrough.",
  boardDiscovery,
].join("\n");

export const notebookInstructions =
  "Use the notebook connection, path and selected cellId from this message. Read saved code or outputs with jupyter_read_notebook. For a source or type edit, claim notebook-cell with connectionId, path and cellId as id. For structural changes or a multi-step investigation, claim notebook with connectionId and path as id. Read the current revision after claiming; pass each successful write receipt’s lastModified as expectedLastModified for the next operation. Release a cell edit lock before a standalone run. Within a notebook claim, run code cells on the same chat kernel and stop on error or interruption.";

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
