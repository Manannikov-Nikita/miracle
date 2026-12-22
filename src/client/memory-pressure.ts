import { useSyncExternalStore } from "react";

// All panels share the existing project event stream. No per-tab polling.
let low = false;
const listeners = new Set<() => void>();

export function memoryPressure() {
  return low;
}

export function subscribeMemoryPressure(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function setMemoryPressure(next: boolean) {
  if (low === next) return;
  low = next;
  for (const listener of listeners) listener();
}

export function useMemoryPressure() {
  return useSyncExternalStore(subscribeMemoryPressure, memoryPressure, memoryPressure);
}
