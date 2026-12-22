import { useCallback, useEffect, useRef, useState } from "react";
import type { GitStatus, GitSummary } from "../../shared/project-git";
import { api, json } from "../api";

export type GitAction = "commit" | "branches" | "switch";
const changedEvent = "miracle:git-status-changed";
const errorText = (error: unknown) =>
  error instanceof Error ? error.message : "Не удалось получить состояние Git";

function checkedStatus(value: GitStatus): GitStatus {
  if (
    !value ||
    !["ready", "not_repository", "unavailable"].includes(value.state) ||
    !Array.isArray(value.files) ||
    !Array.isArray(value.branches) ||
    !value.counts ||
    typeof value.revision !== "string"
  )
    throw new Error(
      "Сервер вернул неизвестное состояние Git. Обновите страницу.",
    );
  return value;
}
type GitRead = GitStatus | GitSummary;
function checkedSummary(value: GitRead): GitSummary {
  if (value && "files" in value) {
    const { state, root, head, branch, message, files } = checkedStatus(value);
    return { state, root, head, branch, message, fileCount: files.length, grouped: false };
  }
  if (!value || !["ready", "not_repository", "unavailable"].includes(value.state) ||
      !Number.isSafeInteger(value.fileCount) || value.fileCount < 0 ||
      typeof value.grouped !== "boolean" ||
      (value.head !== null && typeof value.head !== "string") ||
      (value.branch !== null && typeof value.branch !== "string"))
    throw new Error("Сервер вернул неизвестное состояние Git. Обновите страницу.");
  return value;
}

export function useProjectGit(
  workspaceId: string,
  onCheckoutChanged: () => Promise<void>,
  dialogOpen: boolean,
) {
  const [view, setView] = useState<GitRead | null>(null);
  const status = view && "files" in view ? view : null;
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const current = useRef<GitRead | null>(null);
  const showDetails = useRef(dialogOpen);
  showDetails.current = dialogOpen;
  const interval = useRef(10_000);
  const pending = useRef(false);
  const activeRead = useRef<number | null>(null);
  const sequence = useRef(0);
  const mounted = useRef(true);
  const checkoutChanged = useRef(onCheckoutChanged);
  checkoutChanged.current = onCheckoutChanged;
  const apply = useCallback((next: GitRead) => {
    current.current = next;
    setView(next);
    interval.current = 10_000;
  }, []);

  const refresh = useCallback(
    async (background = false) => {
      if (
        pending.current ||
        (background && activeRead.current === sequence.current)
      )
        return;
      const request = ++sequence.current;
      activeRead.current = request;
      if (!background || !current.current) setLoading(true);
      try {
        const next = background && !showDetails.current
          ? checkedSummary(await api<GitSummary>("/api/project/git/summary"))
          : checkedStatus(await api<GitStatus>("/api/project/git"));
        if (!mounted.current || sequence.current !== request) return;
        const previous = current.current;
        const checkoutMoved =
          previous?.state === "ready" &&
          next.state === "ready" &&
          (previous.root !== next.root ||
            previous.branch !== next.branch ||
            previous.head !== next.head);
        const changed = !previous || previous.state !== next.state ||
          previous.message !== next.message || checkoutMoved ||
          ("files" in next
            ? !("files" in previous) ||
              previous.revision !== next.revision ||
              previous.canMutate !== next.canMutate ||
              previous.mutationBlockedReason !== next.mutationBlockedReason
            : !("fileCount" in previous) ||
              previous.fileCount !== next.fileCount || previous.grouped !== next.grouped);
        if (!background || changed)
          apply(next);
        else if (!showDetails.current)
          interval.current = Math.min(60_000, interval.current * 2);
        setError("");
        if (checkoutMoved) await checkoutChanged.current();
      } catch (cause) {
        if (mounted.current && sequence.current === request)
          setError(errorText(cause));
      } finally {
        if (activeRead.current === request) activeRead.current = null;
        if (mounted.current && sequence.current === request) setLoading(false);
      }
    },
    [apply],
  );

  useEffect(() => {
    mounted.current = true;
    let timer: number | undefined;
    let stopped = false;
    const visibleRefresh = () => {
      window.clearTimeout(timer);
      if (document.visibilityState !== "visible") return;
      void refresh(true).finally(() => {
        window.clearTimeout(timer);
        if (!stopped && document.visibilityState === "visible")
          timer = window.setTimeout(visibleRefresh, showDetails.current ? 10_000 : interval.current);
      });
    };
    const fromOtherControl = (event: Event) => {
      const detail = (event as CustomEvent<{ workspaceId: string }>).detail;
      if (
        detail?.workspaceId === workspaceId &&
        document.visibilityState === "visible"
      )
        visibleRefresh();
    };
    visibleRefresh();
    window.addEventListener("focus", visibleRefresh);
    document.addEventListener("visibilitychange", visibleRefresh);
    window.addEventListener(changedEvent, fromOtherControl);
    return () => {
      mounted.current = false;
      stopped = true;
      sequence.current++;
      window.clearTimeout(timer);
      window.removeEventListener("focus", visibleRefresh);
      document.removeEventListener("visibilitychange", visibleRefresh);
      window.removeEventListener(changedEvent, fromOtherControl);
    };
  }, [refresh, workspaceId]);

  const mutate = async (
    action: GitAction,
    body: Record<string, unknown>,
    before: () => Promise<void>,
    after?: () => Promise<void>,
  ) => {
    const previous = current.current;
    if (pending.current || !previous || !("files" in previous) || previous.state !== "ready")
      return false;
    if (!previous.canMutate) {
      setError(
        previous.mutationBlockedReason || "Изменения Git сейчас недоступны",
      );
      return false;
    }
    pending.current = true;
    const request = ++sequence.current;
    setBusy(true);
    setLoading(false);
    setError("");
    try {
      await before();
      if (!mounted.current || sequence.current !== request) return false;
      const next = checkedStatus(
        await api<GitStatus>(`/api/project/git/${action}`, {
          method: "POST",
          body: json({ ...body, revision: previous.revision }),
        }),
      );
      if (!mounted.current || sequence.current !== request) return false;
      apply(next);
      window.dispatchEvent(
        new CustomEvent(changedEvent, { detail: { workspaceId } }),
      );
      await after?.();
      return true;
    } catch (cause) {
      if (mounted.current && sequence.current === request)
        setError(errorText(cause));
      return false;
    } finally {
      pending.current = false;
      if (mounted.current && sequence.current === request) setBusy(false);
    }
  };
  return { status, view, error, loading, busy, refresh, mutate };
}

export type ProjectGitState = ReturnType<typeof useProjectGit>;
