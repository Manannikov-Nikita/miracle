import type { AgentFocusTarget } from "./agent-windows.js";

export interface AgentWalkthroughStep {
  target: AgentFocusTarget;
  text: string;
}

export interface AgentWalkthrough {
  steps: AgentWalkthroughStep[];
  index: number;
  revision: number;
  viewId: string;
  status: "active" | "completed" | "stopped";
}

export type WalkthroughAction = "next" | "stop" | "resume";
