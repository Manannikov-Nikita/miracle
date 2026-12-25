import { useMemo } from "react";
import { resolveColorRoles } from "../../shared/color-roles";
import { useAppearance, useBoardBackground } from "../appearance";
import { useProjectSettings } from "../project-settings";

/** Project roles affect authored content, not the surrounding application chrome. */
export function useRoleColors() {
  const theme = useAppearance();
  const background = useBoardBackground();
  const overrides = useProjectSettings().settings?.colorRoles;
  return useMemo(
    () => resolveColorRoles(theme, overrides, background),
    [theme, overrides, background],
  );
}
