export const terminalProtocol = "miracle-terminal-v1";
export const terminalPasteLimit = 1024 * 1024;
export const terminalPromptOsc = 6973;

export interface TerminalCompletionRequest {
  type: "complete";
  id: number;
  kind: "command" | "directory";
  prefix: string;
}

export interface TerminalCompletionResult {
  type: "completions";
  id: number;
  candidates: string[];
}
