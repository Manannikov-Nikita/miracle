import type { JupyterConnectionInput } from "../../shared/jupyter";

export function jupyterConnectionLabel(input: JupyterConnectionInput) {
  const transport = input.transport ?? "ssh";
  let url: URL | undefined;
  try {
    const parsed = new URL(input.baseUrl);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      parsed.username = "";
      parsed.password = "";
      parsed.search = "";
      parsed.hash = "";
      url = parsed;
    }
  } catch {
    // Never use the original address as a display fallback.
  }
  return {
    transport,
    host: (transport === "direct" ? url?.host : input.sshHost) || "Jupyter",
    address: url?.href,
  };
}
