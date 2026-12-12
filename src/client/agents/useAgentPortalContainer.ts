import { createContext, useContext, useLayoutEffect, useState } from "react";

export const AgentPanelId = createContext("agent-panel");

export function useAgentPortalContainer(panelOpen = true, panelId?: string) {
  const ownerId = useContext(AgentPanelId);
  const id = panelId ?? ownerId;
  const [container, setContainer] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    // The panel is absent while its children render for the first time.
    // Resolve it after the DOM commit so menus stay in its stacking context.
    setContainer(panelOpen ? document.getElementById(id) : null);
  }, [panelOpen, id]);
  return container;
}
