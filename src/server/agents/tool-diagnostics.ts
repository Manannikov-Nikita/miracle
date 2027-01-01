import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ConnectionDiagnosticError } from "../connectionErrors.js";
import { textStyleSchema, textStyleRunSchema } from "../../shared/text-style.js";
import { BoardPatchTargetError } from "../board-patch-schema.js";
import { problem } from "../project-store.js";
import type { QueryRun } from "../../shared/types.js";
import type { ActiveAgent } from "./manager.js";
import { EntityLockedError } from "./entity-work.js";
import type { AgentEntityWork } from "../../shared/agent-work.js";

const ownerDetails = new WeakMap<ActiveAgent, Map<string, string>>();
const briefLength = 400;
const retainedLength = 64 * 1024;
const pageInput = z.object({
  diagnosticId: z.uuid(),
  offset: z.number().int().nonnegative().default(0),
  limit: z.number().int().min(2).max(2048).default(1024),
});

export function sanitizedAgentDiagnostic(message: string, owner: ActiveAgent) {
  const safe = owner.token
    ? message.replaceAll(owner.token, "[redacted]")
    : message;
  return safe
    .replace(
      /-----BEGIN [^-]+-----[\s\S]*?(?:-----END [^-]+-----|$)/gi,
      "[redacted]",
    )
    .replace(
      /^(\s*(?:proxy-authorization|authorization|cookie|set-cookie|x-api-key|x-clickhouse-key)\s*:\s*)[^\r\n]+/gim,
      "$1[redacted]",
    )
    .replace(/(\b[a-z][\w+.-]*:\/\/)[^\s/@]+@/gi, "$1[redacted]@")
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9+./_~=-]+/gi, "$1 [redacted]")
    .replace(
      /(["']?(?:authorization|password|passwd|secret|(?:access|refresh)[_-]?token|token|api[_-]?key|x-clickhouse-key|cookie|set-cookie)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;&]+)/gi,
      "$1[redacted]",
    )
    .replace(
      /\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]+|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\b/g,
      "[redacted]",
    );
}

// Expose the identity of a conflicting chat, never the work actor, its
// capability or a worker's assignment. Names and object IDs are user data.
export function workDetails(
  owner: ActiveAgent,
  { target, chatId, chatTitle, worker }: Pick<AgentEntityWork, "target" | "chatId" | "chatTitle" | "worker">,
) {
  const clean = (text: string) => sanitizedAgentDiagnostic(text, owner).slice(0, 512);
  return {
    target: { ...target, id: clean(target.id), ...(target.kind === "notebook-cell" && { path: clean(target.path) }) },
    chatId,
    ...(chatTitle && { chatTitle: clean(chatTitle) }),
    ...(worker && { worker: { id: worker.id, name: clean(worker.name) } }),
  };
}

function remember(owner: ActiveAgent, text: string) {
  let entries = ownerDetails.get(owner);
  if (!entries) ownerDetails.set(owner, (entries = new Map()));

  for (const [id, existing] of entries) if (existing === text) return id;
  if (entries.size >= 8) entries.delete(entries.keys().next().value!);
  const id = randomUUID();
  entries.set(id, text);
  return id;
}

// Keep both the initial diagnosis and the final cause or parser location.
// Diagnostic offsets refer to this displayed text, including the omission marker.
function retainDiagnostic(full: string) {
  if (full.length <= retainedLength) return full;
  const marker = "\n[... diagnostic middle omitted ...]\n";
  const headSize = Math.floor((retainedLength - marker.length) / 2);
  const tailSize = retainedLength - marker.length - headSize;
  const head = full.slice(0, headSize).replace(/[\uD800-\uDBFF]$/u, "");
  const tail = full.slice(-tailSize).replace(/^[\uDC00-\uDFFF]/u, "");
  return head + marker + tail;
}

function describe(
  owner: ActiveAgent,
  message: string,
  code?: string,
  details?: string,
) {
  const clean = sanitizedAgentDiagnostic(message, owner);
  const extra = details ? sanitizedAgentDiagnostic(details, owner) : "";
  const full =
    !extra || clean.includes(extra)
      ? clean
      : extra.includes(clean)
        ? extra
        : clean + "\n" + extra;
  const lineColumn =
    /\bline\s+(\d{1,10})(?:\s*[:,]\s*(?:column\s+|col\s+)?(\d{1,10}))?/i.exec(
      full,
    );
  const offset = /\bposition\s*[:=]?\s*(\d{1,10})/i.exec(full);
  const engineCode = /\bcode\s*:\s*(\d{1,10})\b/i.exec(full)?.[1];
  const retained =
    full.length > briefLength ? retainDiagnostic(full) : undefined;
  return {
    error: full.slice(0, briefLength),
    ...(typeof code === "string" && /^[a-z0-9_.-]{1,80}$/i.test(code)
      ? { code }
      : {}),
    ...(engineCode ? { engineCode } : {}),
    ...(lineColumn || offset
      ? {
          position: {
            ...(lineColumn ? { line: Number(lineColumn[1]) } : {}),
            ...(lineColumn?.[2] ? { column: Number(lineColumn[2]) } : {}),
            ...(offset ? { offset: Number(offset[1]) } : {}),
          },
        }
      : {}),
    ...(retained !== undefined
      ? {
          diagnosticId: remember(owner, retained),
          diagnosticLength: retained.length,
          diagnosticTruncated: full.length > retainedLength,
        }
      : {}),
  };
}

export function isBoardValidationTool(name: unknown) {
  return (
    typeof name === "string" &&
    [
      "create_board",
      "board_patch",
      "inspect_board_charts",
      "create_linked_charts",
      "board_spatial",
      "board_table_patch",
      "board_table_format",
      "presentation_template",
      "read_board",
      "read_board_scene",
      "read_board_items",
      "delegate_board_task",
      "begin_entity_work",
      "end_entity_work",
    ].includes(name)
  );
}

function boardIssueDescription(issue: z.core.$ZodIssue) {
  // Record property names are authored values (e.g. series and column names).
  // Object field names and array offsets describe the schema and are safe to log.
  const path =
    issue.path.reduce<string>((name, part, index, parts) => {
      if (typeof part === "number") return name + `[${part}]`;
      const parent = parts[index - 1];
      if (
        [
          "seriesColors",
          "seriesStyles",
          "metricStyles",
          "metricAxes",
          "metricNames",
          "values",
        ].includes(String(parent)) ||
        (parent === "columns" && parts[index - 2] === "table")
      )
        return name + "[*]";
      const field =
        typeof part === "string" && /^[a-zA-Z][\w-]{0,47}$/.test(part)
          ? part
          : "?";
      return name ? name + "." + field : field;
    }, "") || "Аргументы";
  let reason: string;
  switch (issue.code) {
    case "invalid_type": {
      const types: Record<string, string> = {
        array: "массив",
        boolean: "true или false",
        int: "целое число",
        number: "число",
        object: "объект",
        string: "строка",
      };
      reason = "ожидается " + (types[issue.expected] ?? issue.expected);
      break;
    }
    case "invalid_union":
    case "invalid_value": {
      const values =
        issue.code === "invalid_value"
          ? issue.values
          : "options" in issue
            ? issue.options
            : undefined;
      reason = values?.length
        ? "допустимые значения — " + values.map(String).join(", ")
        : "проверьте тип и обязательные поля";
      break;
    }
    case "too_small":
      reason =
        `минимум ${issue.minimum}` +
        (issue.inclusive === false ? " (строго больше)" : "");
      break;
    case "too_big":
      reason =
        `максимум ${issue.maximum}` +
        (issue.inclusive === false ? " (строго меньше)" : "");
      break;
    case "invalid_format":
      if (issue.format === "regex" && issue.pattern?.includes("role:"))
        reason = "ожидается #RRGGBB, например HEX сохранённого цвета из get_color_palette";
      else if (issue.format === "regex" && issue.pattern?.startsWith("/^#"))
        reason = "ожидается цвет в формате #RRGGBB";
      else reason = `проверьте формат (${issue.format})`;
      break;
    case "unrecognized_keys": {
      // Only list known schema fields. Unknown keys can contain user data.
      const fields =
        issue.path.at(-1) === "textStyle"
          ? textStyleSchema.shape
          : issue.path.at(-2) === "textRuns"
            ? textStyleRunSchema.shape
            : undefined;
      reason = fields
        ? `допустимые поля — ${Object.keys(fields).join(", ")}`
        : "удалите поля, которых нет в схеме этой операции";
      break;
    }
    case "custom":
      // Only explicitly public, schema-authored rules may enter durable activity.
      reason =
        issue.params?.publicBoardRule === true
          ? issue.message
          : "проверьте сочетание полей";
      break;
    default:
      reason = "проверьте значение по схеме";
  }
  return `${path} — ${reason}`;
}

export function boardValidationSummary(error: unknown): string | undefined {
  if (error instanceof BoardPatchTargetError) return error.message;
  if (!(error instanceof z.ZodError) || !error.issues.length) return undefined;
  return boardIssueDescription(error.issues[0]).slice(0, 320);
}

export function toolDiagnostic(
  owner: ActiveAgent,
  error: unknown,
  tool?: unknown,
) {
  if (error instanceof z.ZodError && isBoardValidationTool(tool)) {
    const issues = error.issues.slice(0, 20).map(boardIssueDescription);
    return describe(owner, issues.join("\n"), "VALIDATION_ERROR");
  }
  if (error instanceof z.ZodError) {
    // Received values and unexpected user-supplied keys have no place in validation feedback.
    const issues = error.issues.slice(0, 20).map((issue) => {
      const field = issue.path
        .map((part) =>
          /^[\w-]{1,48}$/.test(String(part)) ? String(part) : "?",
        )
        .join(".");
      let reason: string = issue.code;
      if (issue.code === "custom" && tool === "arrange_windows" && issue.params?.publicWindowRule === true)
        reason = issue.message;
      if (issue.code === "invalid_type") reason = "expected " + issue.expected;
      if (issue.code === "too_small")
        reason += " (minimum " + String(issue.minimum) + ")";
      if (issue.code === "too_big")
        reason += " (maximum " + String(issue.maximum) + ")";
      if (issue.code === "invalid_format") reason += " (" + issue.format + ")";
      return (field || "arguments") + ": " + reason;
    });
    return describe(owner, issues.join("\n"), "VALIDATION_ERROR");
  }
  if (error instanceof EntityLockedError) {
    const { target, ...lockedBy } = workDetails(owner, { target: error.target, ...error.lockedBy });
    return { ...describe(owner, error.message, error.code), target, lockedBy };
  }
  const value = error as Error & { code?: string };
  return describe(
    owner,
    value?.message || "Tool call failed",
    value?.code,
    error instanceof ConnectionDiagnosticError ? error.details : undefined,
  );
}

export function readDiagnostic(owner: ActiveAgent, input: unknown) {
  const { diagnosticId, offset, limit } = pageInput.parse(input);
  const entry = ownerDetails.get(owner)?.get(diagnosticId);
  if (entry === undefined)
    throw problem(
      404,
      "Diagnostic unavailable for this task",
      "DIAGNOSTIC_NOT_FOUND",
    );
  if (
    offset > entry.length ||
    (offset > 0 && /^[\uDC00-\uDFFF]/u.test(entry.slice(offset, offset + 1)))
  )
    throw problem(
      400,
      "Invalid diagnostic offset",
      "INVALID_DIAGNOSTIC_OFFSET",
    );
  let next = Math.min(entry.length, offset + limit);
  if (
    next < entry.length &&
    /[\uD800-\uDBFF]$/u.test(entry.slice(next - 1, next))
  )
    next--;
  return {
    diagnosticId,
    text: entry.slice(offset, next),
    offset,
    totalLength: entry.length,
    nextOffset: next < entry.length ? next : null,
  };
}

export function queryReceipt(owner: ActiveAgent, run: QueryRun) {
  const {
    id,
    status,
    resultSetId,
    rowCount,
    elapsedMs,
    startedAt,
    finishedAt,
    batch,
  } = run;
  const batchFailure = batch?.items.find(
    (item) => item.error && item.status === "failed",
  );
  const error = run.error || batchFailure?.error;
  return {
    compact: true,
    id,
    status,
    resultSetId,
    rowCount,
    elapsedMs,
    startedAt,
    finishedAt,
    ...(run.progress
      ? { progress: sanitizedAgentDiagnostic(run.progress, owner).slice(0, 160) }
      : {}),
    ...(batch
      ? {
          batch: {
            total: batch.total,
            completed: batch.completed,
            succeeded: batch.succeeded,
            failed: batch.failed,
            currentDate: batch.currentDate,
            attempt: batch.attempt,
            ...(batchFailure ? { failedDate: batchFailure.date } : {}),
          },
        }
      : {}),
    ...(error ? describe(owner, error) : {}),
  };
}
