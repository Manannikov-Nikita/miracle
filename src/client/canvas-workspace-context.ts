import { createContext } from "react";
import type { CanvasWorkspace } from "./canvas-workspace";

// Canvas and tab modules can refresh independently on the development stand.
// Both must keep using the same context to save and close a document.
export const CanvasContext = createContext<CanvasWorkspace | null>(null);
