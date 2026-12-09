import { createContext } from "react";

/** undefined: idle, null: the stationary end is free, string: its attached node. */
export const BoardEndpointDrag = createContext<{
  oppositeNode: string | null | undefined;
  setOppositeNode?: (id: string | null | undefined) => void;
}>({ oppositeNode: undefined });
