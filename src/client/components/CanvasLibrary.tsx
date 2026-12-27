import { useEffect, useEffectEvent, useState } from "react";
import type { BoardKind, BoardSummary } from "../../shared/types";
import { readBoardCollection } from "../board-collection";
import { useProjectSync } from "../agents/ProjectSync";
import { selectedCanvasKey } from "../canvas-tabs";
import { ErrorBox, Spinner } from "./UI";

/** Resolve the last open document for layouts saved before canvas tabs existed. */
export function CanvasLibrary({ workspaceId, kind, onLoad, onError }: {
  workspaceId: string;
  kind: BoardKind;
  onLoad: (items: BoardSummary[], selected?: BoardSummary) => void;
  onError: (message: string) => void;
}) {
  const [failure, setFailure] = useState<Error>();
  const sync = useProjectSync();
  const [attempt, setAttempt] = useState(0);
  const loaded = useEffectEvent(onLoad);
  const failed = useEffectEvent(onError);
  useEffect(() => {
    const controller = new AbortController();
    void readBoardCollection(workspaceId, kind, controller.signal, sync).then((items) => {
      if (controller.signal.aborted) return;
      let preferred: string | null = null;
      try { preferred = localStorage.getItem(selectedCanvasKey(workspaceId, kind)); } catch {}
      const documents = items.filter(item => !item.isTemplate);
      loaded(documents, documents.find(item => item.id === preferred) ?? documents[0]);
    }).catch((error: Error) => {
      if (controller.signal.aborted) return;
      setFailure(error);
      failed(error.message);
    });
    return () => controller.abort();
  }, [workspaceId, kind, attempt, sync]);
  if (failure) return <ErrorBox error={failure} actions={
    <button onClick={() => { setFailure(undefined); setAttempt(n => n + 1); }}>Повторить</button>
  } />;
  return <Spinner />;
}
