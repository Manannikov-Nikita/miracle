import { createContext } from "react";

type Notify = (message: string, tone?: "info" | "success" | "error") => void;

/** Route messages from nested editors to the application's toast stack. */
export const NotifyContext = createContext<Notify>(() => {});
