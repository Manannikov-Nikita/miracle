import {
  CheckCircle,
  CircleNotch,
  Clock,
  Hourglass,
  PauseCircle,
  Robot,
  StopCircle,
  WarningCircle,
  XCircle,
} from "@phosphor-icons/react";
import { useEffect, useRef } from "react";

const icons = {
  preparing: CircleNotch,
  running: CircleNotch,
  queued: Clock,
  waiting: Clock,
  paused: PauseCircle,
  cancelling: Hourglass,
  cancelled: StopCircle,
  interrupted: XCircle,
  success: CheckCircle,
  error: WarningCircle,
  agent: Robot,
};

export type TabStatus = {
  state: keyof typeof icons;
  label: string;
  /** Only a final result can be acknowledged. Bound to that particular run. */
  dismiss?: () => void;
};

export function TabStatusIcon({ state, size = 15 }: { state: TabStatus["state"]; size?: number }) {
  const Icon = icons[state];
  const spin = state === "running" || state === "preparing";
  return (
    <Icon
      className={spin ? "tab-status-icon spin" : "tab-status-icon"}
      size={size}
      weight={["success", "error", "interrupted", "cancelled"].includes(state) ? "fill" : "bold"}
      aria-hidden="true"
    />
  );
}

// Each visible pane acknowledges its own result, even in a split layout.
// Switching to a background result acknowledges it immediately.
export function useTabCompletion(visibleId: string | undefined, dismiss?: () => void) {
  const previous = useRef<string | undefined>(undefined);
  useEffect(() => {
    const alreadyVisible = visibleId === previous.current;
    previous.current = visibleId;
    if (!visibleId || !dismiss) return;
    if (!alreadyVisible && !document.hidden) {
      dismiss();
      return;
    }
    let timer: number | undefined;
    const update = () => {
      window.clearTimeout(timer);
      timer = document.hidden ? undefined : window.setTimeout(() => {
        timer = undefined;
        dismiss();
      }, 3000);
    };
    update();
    document.addEventListener("visibilitychange", update);
    return () => {
      document.removeEventListener("visibilitychange", update);
      if (timer !== undefined) {
        window.clearTimeout(timer);
        dismiss();
      }
    };
  }, [visibleId, dismiss]);
}
