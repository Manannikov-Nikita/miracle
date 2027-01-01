// Run offline with node --import tsx scripts/test-stand/agent-context.mjs.
// Compare the serialized Miracle descriptors, not provider-specific framing.
import { miracleTools } from "../../src/server/agents/tools.ts";
import {
  exposedTools,
  searchTools,
} from "../../src/server/agents/tool-search.ts";
import { estimateContextText } from "../../src/server/agents/context-tokenizer.ts";
import { promptComments, sessionInstructions } from "../../src/server/agents/prompt.ts";
import { boardAgentInstructions } from "../../src/server/agents/board-context.ts";
import { AgentManager } from "../../src/server/agents/manager.ts";
import { commentBatch, experimentSearch, measureDiscovery } from "./agent-discovery.ts";

function size(value) {
  const serialized = typeof value === "string" ? value : JSON.stringify(value);
  return {
    bytes: Buffer.byteLength(serialized),
    tokens: estimateContextText(serialized),
    ...(Array.isArray(value) && { entries: value.length }),
  };
}
const board = searchTools(miracleTools, { query: "board" });
const comments = commentBatch();
const actions = miracleTools.filter(tool => tool.name !== "permission_prompt");
const reads = actions.filter(tool => tool.annotations.readOnlyHint).length;
const economical = AgentManager.prototype.availableTools({ economical: true })
  .filter(tool => tool.name !== "permission_prompt");
console.log(
  JSON.stringify(
    {
      encoding: "o200k_base",
      fullRegistry: size(miracleTools),
      actions: { total: actions.length, read: reads, write: actions.length - reads, economical: economical.length },
      codex: size(exposedTools(miracleTools, false)),
      claude: size(exposedTools(miracleTools, true)),
      instructions: size(sessionInstructions()),
      boardInstructions: size(boardAgentInstructions),
      comments: { full: size(comments), prompt: size(promptComments(comments)) },
      discovery: measureDiscovery(miracleTools),
      economicalDiscovery: measureDiscovery(economical),
      experimentDiscovery: measureDiscovery(miracleTools, experimentSearch),
      economicalExperimentDiscovery: measureDiscovery(economical, experimentSearch),
      boardTopic: size(board),
      topicsWithAttachedDocument: Object.fromEntries(
        Object.entries({
          sql: { editorDocumentId: "editor" },
          board: { boardId: "board" },
          jupyter: { jupyterNotebook: { connectionId: "connection", path: "analysis.ipynb" } },
        }).map(([query, context]) => [
          query, size(searchTools(miracleTools, { query }, false, context)),
        ]),
      ),
      otherTopics: Object.fromEntries(
        ["sql", "jupyter", "text", "table", "layout", "presentation"].map(query =>
          [query, size(searchTools(miracleTools, { query }))]),
      ),
      boardActions: board.items.map(({ name }) => name),
    },
    null,
    2,
  ),
);
