import { useSyncExternalStore } from "react";
import type { SharedSettingsState } from "../shared/shared-settings";

// Project settings are an in-memory overlay. Switching projects must never
// copy their values to the personal preferences shared by browser tabs.
const empty: SharedSettingsState = {};
let current = empty;
const listeners = new Set<() => void>();

export function getProjectSettings(): SharedSettingsState {
  return current;
}

export function setProjectSettings(state: SharedSettingsState) {
  if (
    state.source === current.source &&
    state.error === current.error &&
    JSON.stringify(state.settings) === JSON.stringify(current.settings)
  )
    return;
  current = state;
  listeners.forEach((notify) => notify());
}

export function subscribeProjectSettings(notify: () => void) {
  listeners.add(notify);
  return () => listeners.delete(notify);
}

export function useProjectSettings(): SharedSettingsState {
  return useSyncExternalStore(
    subscribeProjectSettings,
    getProjectSettings,
    () => empty,
  );
}
