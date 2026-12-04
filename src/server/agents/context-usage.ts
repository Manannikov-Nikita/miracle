import type {
  AgentContextEstimates,
  AgentContextSnapshot,
  AgentContextUsage,
} from "../../shared/agent-context.js";
import { estimateContextText } from "./context-tokenizer.js";

export interface PromptParts {
  instructions: string;
  project: string;
  conversation: string;
}

type Counts = Required<Omit<AgentContextEstimates, "codexInstructions">>;
const count = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

function toolInput(value: unknown): string {
  return typeof value === "string"
    ? value
    : (JSON.stringify(value, (key, part) => {
        if (
          typeof part === "string" &&
          (/^data:[^,]+;base64,/i.test(part) || key === "base64")
        )
          return undefined;
        if (record(part)?.type === "base64") return undefined;
        return part;
      }) ?? "");
}

function textBlocks(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((block) =>
      block?.type === "text" && typeof block.text === "string"
        ? [block.text]
        : [],
    )
    .join("\n");
}

/** Provider records have different shapes. Read model-visible fields only;
 * activity summaries, encoded images and the MCP JSON envelope are not input text. */
function nativeAction(name: string, details: Record<string, unknown>) {
  let input: unknown, output: unknown;
  let tool = name;
  switch (details.type) {
    case "toolUse":
      input = details.input;
      output = details.result;
      break;
    case "commandExecution":
      tool = "shell";
      input = details.command;
      output = details.aggregatedOutput;
      break;
    case "mcpToolCall":
      tool = [details.server, details.tool].filter(Boolean).join(".");
      input = details.arguments;
      output =
        textBlocks(record(details.result)?.content) ||
        record(details.error)?.message;
      break;
    case "dynamicToolCall":
      input = details.arguments;
      output = textBlocks(details.contentItems);
      break;
    case "fileChange":
      tool = "apply_patch";
      input = Array.isArray(details.changes)
        ? details.changes.map((change) => ({
            path: change?.path,
            diff: change?.diff,
          }))
        : undefined;
      break;
    case "webSearch":
      tool = "web_search";
      input = details.query;
      break;
    default:
      return;
  }
  return {
    input:
      input === undefined || input === null
        ? undefined
        : estimateContextText(tool + "\n" + toolInput(input)),
    output: count(details.contextResultTokens)
      ? details.contextResultTokens
      : typeof output === "string" && output
        ? estimateContextText(output)
        : undefined,
  };
}

export class ContextAccounting {
  private totals: Counts;
  private assistant = "";
  private actions = new Map<string, { input?: number; output?: number }>();

  constructor(tools: number, checkpoint?: unknown) {
    this.totals = {
      tools,
      instructions: 0,
      project: 0,
      conversation: 0,
      toolCalls: 0,
      toolResults: 0,
    };
    const prior = record(checkpoint);
    if (prior?.method === "o200k_base") {
      const estimates = record(prior.estimates);
      for (const key of [
        "instructions",
        "project",
        "conversation",
        "toolCalls",
        "toolResults",
      ] as const)
        if (count(estimates?.[key])) this.totals[key] = estimates[key];
    }
  }

  addPrompt(parts: PromptParts) {
    this.finishAssistant();
    this.totals.instructions += estimateContextText(parts.instructions);
    this.totals.project += estimateContextText(parts.project);
    this.totals.conversation += estimateContextText(parts.conversation);
  }

  addMessage(text: string) {
    this.assistant += text;
  }

  private finishAssistant() {
    this.totals.conversation += estimateContextText(this.assistant);
    this.assistant = "";
  }

  action(name: string, details?: Record<string, unknown>, historyId?: string) {
    if (!details || typeof details.id !== "string") return;
    const tokens = nativeAction(name, details);
    if (!tokens) return;
    this.finishAssistant();
    const id = historyId ?? details.id;
    const previous = this.actions.get(id) || {};
    const input = tokens.input ?? previous.input;
    const output = tokens.output ?? previous.output;
    this.totals.toolCalls += (input ?? 0) - (previous.input ?? 0);
    this.totals.toolResults += (output ?? 0) - (previous.output ?? 0);
    this.actions.set(id, { input, output });
  }

  estimates(): Counts {
    return {
      ...this.totals,
      conversation:
        this.totals.conversation + estimateContextText(this.assistant),
    };
  }
}

export function contextSnapshot(
  usage: AgentContextUsage,
  estimates: AgentContextEstimates,
  measuredAt: string,
): AgentContextSnapshot | undefined {
  if (!count(usage.usedTokens)) return;
  return {
    provider: usage.provider,
    usedTokens: usage.usedTokens,
    ...(count(usage.contextWindow) && usage.contextWindow > 0
      ? { contextWindow: usage.contextWindow }
      : {}),
    ...(usage.model ? { model: usage.model } : {}),
    ...(usage.categories ? { categories: usage.categories } : {}),
    ...(usage.tokenDetails ? { tokenDetails: usage.tokenDetails } : {}),
    estimateMethod: "o200k_base",
    measuredAt,
    estimates,
  };
}
