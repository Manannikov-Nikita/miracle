import { useEffect, useEffectEvent } from "react";
import { useAutosaveInterval } from "./autosave-preferences";

export function useFileAutosave(dirty: boolean, save: () => void) {
  const interval = useAutosaveInterval("files");
  const saveLatest = useEffectEvent(save);
  useEffect(() => {
    if (!dirty || interval === null) return;
    const timer = window.setInterval(() => saveLatest(), interval);
    return () => window.clearInterval(timer);
  }, [dirty, interval]);
}
