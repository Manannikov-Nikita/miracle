import { useEffect, useRef } from "react";
import type { SharedSettingsState } from "../../shared/shared-settings";
import { api } from "../api";
import { useProjectSync } from "../agents/ProjectSync";
import { getProjectSettings, setProjectSettings } from "../project-settings";

/** Session bootstrap provides the initial settings before editors mount. */
export function ProjectSettingsSync({
  settingsOpen,
}: {
  settingsOpen: boolean;
}) {
  const sync = useProjectSync();
  const refresh = useRef<() => void>(() => {});
  useEffect(() => {
    let request: AbortController | undefined;
    const reload = () => {
      request?.abort();
      request = new AbortController();
      const { signal } = request;
      const previous = getProjectSettings();
      // A newer session or a successful write can supersede an in-flight GET.
      const current = () =>
        !signal.aborted && getProjectSettings() === previous;
      void api<SharedSettingsState>("/api/settings/shared", { signal }).then(
        (state) => {
          if (current()) setProjectSettings(state);
        },
        () => {
          // Keep the last known locks when the server is temporarily unreachable.
          if (current())
            setProjectSettings({
              ...previous,
              error:
                "Не удалось обновить настройки проекта. Сохранили последние доступные значения.",
            });
        },
      );
    };
    refresh.current = reload;
    window.addEventListener("focus", reload);
    const unsubscribe = sync?.subscribe((event) => {
      if (event.type === "settings.shared.changed") reload();
    });
    const disconnect = sync?.onReconnect((first) => {
      if (!first) reload();
    });
    return () => {
      window.removeEventListener("focus", reload);
      unsubscribe?.();
      disconnect?.();
      request?.abort();
    };
  }, [sync]);
  useEffect(() => {
    if (settingsOpen) refresh.current();
  }, [settingsOpen]);
  return null;
}
