import type { TableSpec } from "../shared/tableTypes";
import { sortKeys } from "../shared/table-sort";
import type { JupyterProfile } from "../shared/jupyter";
import type { SharedSettingsState } from "../shared/shared-settings";
import { setProjectSettings } from "./project-settings";
import { resultBlockType } from "../shared/result-block";
import { decodeResultBlock } from "./result-block";
import type { DateBatchItem, DateBatchProgress, QueryRun, ResultPage } from "../shared/types";
let csrf = "";
export function setCsrfToken(token: string) {
  csrf = token;
}
export type JupyterHostKeyAttempt = { attemptId: string; fingerprint: string | null };
export type JupyterTokenRetry = { revision: string; profile: JupyterProfile };
export function isSshFingerprint(value: unknown): value is string {
  return typeof value === "string" && /^SHA256:[A-Za-z0-9+/]{43}$/.test(value);
}
export class ApiRequestError extends Error {
  status: number;
  code?: string;
  details?: string;
  executablePaths?: string[];
  hostKey?: JupyterHostKeyAttempt;
  tokenRetry?: JupyterTokenRetry;
  constructor(
    message: string,
    status: number,
    code?: string,
    details?: string,
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
export interface LocalSession {
  onboardingPending?: boolean;
  sharedSettings?: SharedSettingsState;
  eventCursor: number;
  workspaceId: string;
  csrfToken: string;
  instanceId?: string;
  visualTableApi?: number;
  queryRunSummary?: boolean;
  workspaceBinding?: string;
}
export const localInstanceRestarted = "miracle:instance-restarted";
let sessionRefresh: Promise<LocalSession> | undefined;
let localSession: LocalSession | undefined;
let instanceVersion = 0;
let workspaceChanged: ApiRequestError | undefined;
function instanceRestarted() {
  return new ApiRequestError(
    "Miracle перезапустился. Проверьте результат действия и при необходимости повторите его.",
    503,
    "INSTANCE_RESTARTED",
  );
}
export function requiresSessionReload(
  error: unknown,
): error is ApiRequestError {
  return error === workspaceChanged && workspaceChanged !== undefined;
}
function changedWorkspace(
  code: "WORKSPACE_CHANGED" | "INSTANCE_CHANGED",
): ApiRequestError {
  if (!workspaceChanged) {
    csrf = "";
    workspaceChanged = new ApiRequestError(
      code === "INSTANCE_CHANGED"
        ? "По этому адресу работает новый экземпляр Miracle. Перезагрузите страницу, чтобы подключиться."
        : "Сервер открыл другую рабочую область. Перезагрузите страницу, чтобы открыть текущий проект.",
      409,
      code,
    );
    window.dispatchEvent(
      new CustomEvent("miracle:workspace-changed", {
        detail: workspaceChanged,
      }),
    );
  }
  return workspaceChanged;
}
function assertCurrentInstance(version: number) {
  if (workspaceChanged) throw workspaceChanged;
  if (version !== instanceVersion) throw instanceRestarted();
}
export function openLocalSession(): Promise<LocalSession> {
  if (workspaceChanged) return Promise.reject(workspaceChanged);
  if (!sessionRefresh) {
    sessionRefresh = request<LocalSession>("/api/session", {})
      .then((session) => {
        if (workspaceChanged) throw workspaceChanged;
        if (
          typeof session?.workspaceId !== "string" ||
          !session.workspaceId ||
          typeof session.csrfToken !== "string"
        )
          throw new ApiRequestError("Не удалось подтвердить сессию Miracle", 502);
        const previous = localSession;
        if (
          previous &&
          (session.workspaceId !== previous.workspaceId ||
            (previous.workspaceBinding && session.workspaceBinding &&
              previous.workspaceBinding !== session.workspaceBinding))
        )
          throw changedWorkspace("WORKSPACE_CHANGED");
        const restarted = previous && session.instanceId !== previous.instanceId;
        if (
          (previous?.workspaceBinding && !session.workspaceBinding) ||
          (restarted && (!previous.workspaceBinding || !session.instanceId))
        )
          throw changedWorkspace("INSTANCE_CHANGED");
        localSession = session;
        setProjectSettings(session.sharedSettings ?? {});
        setCsrfToken(session.csrfToken);
        if (restarted) {
          instanceVersion++;
          window.dispatchEvent(
            new CustomEvent(localInstanceRestarted, { detail: session.eventCursor }),
          );
        }
        return session;
      })
      .finally(() => {
        sessionRefresh = undefined;
      });
  }
  return sessionRefresh;
}
type ApiOptions = RequestInit & { onEventCursor?: (cursor: number) => void };
function fetchBound(path: string, options: RequestInit, headers: Headers) {
  const endpoint = path.split("?")[0];
  if (
    localSession &&
    !["/api/session", "/api/health", "/api/local/control"].includes(endpoint)
  ) {
    headers.set("X-Miracle-Workspace", localSession.workspaceId);
    if (localSession.workspaceBinding)
      headers.set("X-Miracle-Workspace-Binding", localSession.workspaceBinding);
  }
  if (localSession?.instanceId && endpoint !== "/api/session")
    headers.set("X-Miracle-Instance", localSession.instanceId);
  return fetch(path, {
    ...options,
    headers,
    credentials: "same-origin",
  });
}
function responseError(
  response: Response,
  data: {
    error?: string;
    code?: string;
    details?: unknown;
    executablePaths?: unknown;
    hostKey?: unknown;
    tokenRetry?: unknown;
  } | null | undefined,
  fallback: string,
): ApiRequestError {
  if (response.status === 409 && data?.code === "WORKSPACE_CHANGED")
    return changedWorkspace("WORKSPACE_CHANGED");
  const error = new ApiRequestError(
    data?.error || fallback,
    response.status,
    data?.code,
    typeof data?.details === "string" ? data.details : undefined,
  );
  if (
    response.status === 422 &&
    data?.code === "JUPYTER_API_ACCESS_DENIED" &&
    data.tokenRetry && typeof data.tokenRetry === "object"
  ) {
    const { revision, profile } = data.tokenRetry as Partial<JupyterTokenRetry>;
    if (
      typeof revision === "string" && /^[a-f0-9]{64}$/.test(revision) &&
      profile && typeof profile === "object" && !("token" in profile)
    )
      error.tokenRetry = { revision, profile };
  }
  if (
    response.status === 422 &&
    data?.hostKey &&
    typeof data.hostKey === "object"
  ) {
    const { attemptId, fingerprint } =
      data.hostKey as Partial<JupyterHostKeyAttempt>;
    if (
      typeof attemptId === "string" && attemptId.trim() &&
      ((data.code === "JUPYTER_SSH_HOST_KEY_UNKNOWN" && fingerprint === null) ||
        (data.code === "JUPYTER_SSH_HOST_KEY_CHANGED" && isSshFingerprint(fingerprint)))
    )
      error.hostKey = { attemptId, fingerprint };
  }
  if (
    data?.code === "AGENT_EXECUTABLE_NOT_FOUND" &&
    Array.isArray(data.executablePaths)
  )
    error.executablePaths = data.executablePaths.filter(
      (path): path is string => typeof path === "string" && path.startsWith("/"),
    );
  return error;
}
function isRead(method?: string) {
  return !method || ["GET", "HEAD"].includes(method.toUpperCase());
}
async function request<T>(
  path: string,
  { onEventCursor, ...options }: ApiOptions,
): Promise<T> {
  const version = instanceVersion;
  assertCurrentInstance(version);
  const headers = new Headers(options.headers);
  const resultRows = (!options.method || options.method === "GET") &&
    /^\/api\/result-sets\/[^/?]+\/(?:rows|table)(?:\?|$)/.test(path);
  if (resultRows && !headers.has("Accept"))
    headers.set("Accept", resultBlockType + ", application/json");
  if (options.body && !(options.body instanceof FormData) && !headers.has("Content-Type"))
    headers.set("Content-Type", "application/json");
  if (!isRead(options.method)) headers.set("X-CSRF-Token", csrf);
  const response = await fetchBound(path, options, headers);
  let data;
  if (
    resultRows && response.ok &&
    response.headers?.get?.("content-type")?.split(";", 1)[0] === resultBlockType
  ) {
    const body = await response.arrayBuffer();
    assertCurrentInstance(version);
    options.signal?.throwIfAborted();
    try {
      data = decodeResultBlock(body);
    } catch {
      throw new ApiRequestError("Сервер вернул некорректный блок таблицы", 502);
    }
  } else if (response.status !== 204) {
    data = await response
      .json()
      .catch(() => ({ error: "Сервер вернул некорректный ответ" }));
  }
  assertCurrentInstance(version);
  if (!response.ok)
    throw responseError(response, data, `Ошибка ${response.status}`);
  if (onEventCursor) {
    const header = response.headers.get("X-Miracle-Event-Cursor");
    if (header !== null && /^\d+$/.test(header)) onEventCursor(Number(header));
  }
  return data as T;
}
function staleInstance(error: unknown): error is ApiRequestError {
  return (
    error instanceof ApiRequestError &&
    ((error.status === 409 && error.code === "INSTANCE_CHANGED") ||
      error.code === "INSTANCE_RESTARTED")
  );
}
export async function api<T>(
  path: string,
  options: ApiOptions = {},
): Promise<T> {
  const version = instanceVersion;
  try {
    return await request<T>(path, options);
  } catch (error) {
    // A write can be replayed after an explicit session rejection on the
    // same instance. A new process must reconcile the write with fresh state.
    if (
      workspaceChanged ||
      !(error instanceof ApiRequestError) ||
      !(
        error.status === 401 ||
        (error.status === 403 && error.code === "LOCAL_SESSION_STALE") ||
        staleInstance(error)
      ) ||
      path === "/api/session"
    )
      throw error;
    if (version === instanceVersion) await openLocalSession();
    options.signal?.throwIfAborted();
    if (!isRead(options.method) && (version !== instanceVersion || staleInstance(error)))
      throw instanceRestarted();
    return request<T>(path, options);
  }
}
type TableRequest = {
  table: import("../shared/visual-table").VisualTableSpec;
  previewColumnId?: string;
  validateAll?: boolean;
  rangeColumns?: string[];
  offset?: number;
  limit?: number;
};
type TablePage = import("../shared/visual-table").VisualTableResult;
type TableSnapshot = { rows: import("../shared/types").Cell[][] };

export function evaluateVisualTable(
  input: TableRequest & { preferSnapshot: boolean },
  signal?: AbortSignal,
): Promise<TablePage | TableSnapshot>;
export function evaluateVisualTable(
  input: TableRequest,
  signal?: AbortSignal,
): Promise<TablePage>;
export async function evaluateVisualTable(
  {
    preferSnapshot,
    previewColumnId,
    validateAll,
    ...input
  }: TableRequest & {
    preferSnapshot?: boolean;
  },
  signal?: AbortSignal,
): Promise<TablePage | TableSnapshot> {
  // Presentation-only changes do not participate in SQL evaluation.
  if (input.table.formatting) {
    const { formatting, ...values } = input.table;
    input.table = values;
  }
  // An open workspace may still be connected to the previous server.
  const supportsPreview =
    !localSession || (localSession.visualTableApi ?? 1) >= 2;
  const request = <T>(body: unknown) =>
    api<T>("/api/visual-table/evaluate", {
      method: "POST",
      body: JSON.stringify(body),
      signal,
    });
  if (preferSnapshot && supportsPreview) {
    try {
      return await request<TableSnapshot>({
        table: input.table,
        snapshot: true,
      });
    } catch (error) {
      if (
        !(error instanceof ApiRequestError) ||
        error.code !== "VISUAL_TABLE_SNAPSHOT_TOO_LARGE"
      )
        throw error;
      signal?.throwIfAborted();
    }
  }
  return request<TablePage>(
    supportsPreview ? { ...input, previewColumnId, validateAll } : input,
  );
}
type ResultOrder = NonNullable<TableSpec["sort"]>;
export function resultSortQuery(sort: ResultOrder | ResultOrder[]) {
  const params = new URLSearchParams();
  const keys = Array.isArray(sort) ? sort.flatMap(item => sortKeys(item)) : sortKeys(sort);
  for (const { column, direction } of keys) {
    params.append("sort", column);
    params.append("direction", direction);
  }
  return params.toString();
}
const readingMetadata = new Map<string,Promise<ResultPage>>();
export function getResultRows(
  id: string,
  offset = 0,
  limit = 500,
  { sort, signal }: { sort?: ResultOrder | ResultOrder[]; signal?: AbortSignal } = {},
) {
  // A metadata-only reader (e.g. a chart) never needs the first page.
  if (!limit) {
    const pending = readingMetadata.get(id);
    if (!signal && pending) return pending;
    const request = api<ResultPage["result"]>("/api/result-sets/" + encodeURIComponent(id), {signal})
      .then(result => ({result, rows:[], offset:0, total:result.rowCount}));
    if (signal) return request;
    const shared = request.finally(() => readingMetadata.delete(id));
    readingMetadata.set(id,shared);
    return shared;
  }
  const order = sort ? "&" + resultSortQuery(sort) : "";
  return api<ResultPage>(
    `/api/result-sets/${encodeURIComponent(id)}/rows?offset=${offset}&limit=${limit}${order}`,
    { signal },
  );
}
type RunProgress = Omit<QueryRun, "source" | "batch"> & {
  batch?: Omit<DateBatchProgress, "items"> & {
    item?: DateBatchItem;
    averageElapsedMs?: number;
  };
};

/** Poll only the current date and counters. Keep diagnostics already shown in
 * the UI, resyncing the whole run on errors, pauses and completion. */
export async function readEditorRun(
  id: string, previous: QueryRun | undefined, signal: AbortSignal,
): Promise<QueryRun> {
  const url = `/api/query-runs/${encodeURIComponent(id)}`;
  const full = () => api<QueryRun>(url, { signal });
  if (!localSession?.queryRunSummary || previous?.id !== id) return full();
  const { batch, ...progress } = await api<RunProgress>(url + "?summary=1", { signal });
  if (!batch) return { ...progress, source: previous.source };
  if (!previous.batch || batch.failed !== previous.batch.failed ||
      !["running", "cancelling"].includes(progress.status)) return full();
  const { item, ...counters } = batch;
  const items = batch.failed
    ? previous.batch.items.filter(value => value.date !== item?.date &&
        (value.status === "failed" || value.status === "interrupted"))
    : [];
  if (item) items.push(item);
  return { ...progress, source: previous.source, batch: { ...counters, items } };
}
export async function waitForRun(
  id: string,
  onUpdate?: (run: QueryRun) => void,
  signal?: AbortSignal,
): Promise<QueryRun> {
  while (true) {
    signal?.throwIfAborted();
    const run = await api<QueryRun>(
      `/api/query-runs/${encodeURIComponent(id)}`,
      { signal },
    );
    onUpdate?.(run);
    if (!["running", "cancelling"].includes(run.status)) return run;
    await new Promise<void>((resolve, reject) => {
      const done = () => {
        signal?.removeEventListener("abort", abort);
        resolve();
      };
      const timeout = setTimeout(done, 600);
      const abort = () => {
        clearTimeout(timeout);
        reject(new DOMException("Aborted", "AbortError"));
      };
      signal?.addEventListener("abort", abort, { once: true });
    });
  }
}
export const json = (value: unknown) => JSON.stringify(value);

/** SSE uses fetch so local instance binding applies to the long-lived request too. */
export async function openEventStream(
  after: number,
  signal: AbortSignal,
): Promise<Response> {
  const read = async (cursor: number) => {
    const version = instanceVersion;
    assertCurrentInstance(version);
    signal.throwIfAborted();
    const response = await fetchBound(
      `/api/events?after=${cursor}`,
      { signal },
      new Headers({ Accept: "text/event-stream" }),
    );
    if (!response.ok) {
      const data = await response.json().catch(() => undefined);
      assertCurrentInstance(version);
      throw responseError(
        response,
        data,
        "Не удалось подключиться к событиям проекта",
      );
    }
    if (signal.aborted || workspaceChanged || version !== instanceVersion) {
      void response.body?.cancel().catch(() => {});
      signal.throwIfAborted();
      assertCurrentInstance(version);
    }
    return response;
  };
  const version = instanceVersion;
  try {
    return await read(after);
  } catch (error) {
    if (
      workspaceChanged ||
      !(error instanceof ApiRequestError) ||
      !(error.status === 401 || error.status === 403 || staleInstance(error))
    )
      throw error;
    signal.throwIfAborted();
    if (version === instanceVersion) await openLocalSession();
    signal.throwIfAborted();
    const retryVersion = instanceVersion;
    const cursor = retryVersion === version
      ? after
      : Math.min(after, localSession?.eventCursor ?? after);
    try {
      return await read(cursor);
    } catch (retryError) {
      if (
        !workspaceChanged &&
        retryVersion === instanceVersion &&
        staleInstance(retryError)
      )
        await openLocalSession();
      throw retryError;
    }
  }
}
