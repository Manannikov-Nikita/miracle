import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { X } from "@phosphor-icons/react";
import { IconButton } from "../components/UI";

const WarningContext = createContext<
  [string | undefined, (message?: string) => void] | null
>(null);

// Keep the dismissal with the card when an offscreen plot is unloaded.
// Presentations and exports have no provider and retain a static warning.
export function ChartWarningScope({ children }: { children: ReactNode }) {
  const state = useState<string>();
  return (
    <WarningContext.Provider value={state}>{children}</WarningContext.Provider>
  );
}

export default function ChartDataWarning({ message }: { message?: string }) {
  const [dismissed, dismiss] = useContext(WarningContext) ?? [];
  useEffect(() => {
    if (dismissed && dismissed !== message) dismiss?.();
  }, [dismissed, dismiss, message]);

  if (!message || message === dismissed) return null;
  return (
    <div className="chart-data-warning" role="status">
      <span>{message}</span>
      {dismiss && (
        <IconButton
          label="Скрыть предупреждение"
          className="nodrag nopan nokey"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            dismiss(message);
          }}
        >
          <X size={14} aria-hidden="true" />
        </IconButton>
      )}
    </div>
  );
}
