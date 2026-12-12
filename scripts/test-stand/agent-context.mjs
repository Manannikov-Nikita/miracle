// Run offline with node --import tsx scripts/test-stand/agent-context.mjs.
// Compare the serialized Miracle descriptors, not provider-specific framing.
import { miracleTools } from "../../src/server/agents/tools.ts";
import {
  exposedTools,
  searchTools,
} from "../../src/server/agents/tool-search.ts";
import { estimateContextText } from "../../src/server/agents/context-tokenizer.ts";
import { sessionInstructions } from "../../src/server/agents/prompt.ts";
import { boardAgentInstructions } from "../../src/server/agents/board-context.ts";

function size(value) {
  const serialized = typeof value === "string" ? value : JSON.stringify(value);
  return {
    bytes: Buffer.byteLength(serialized),
    tokens: estimateContextText(serialized),
    ...(Array.isArray(value) && { entries: value.length }),
  };
}
const board = searchTools(miracleTools, { query: "board" });
console.log(
  JSON.stringify(
    {
      encoding: "o200k_base",
      fullRegistry: size(miracleTools),
      codex: size(exposedTools(miracleTools, false)),
      claude: size(exposedTools(miracleTools, true)),
      instructions: size(sessionInstructions),
      boardInstructions: size(boardAgentInstructions),
      boardTopic: size(board),
      boardActions: board.items.map(({ name }) => name),
    },
    null,
    2,
  ),
);
