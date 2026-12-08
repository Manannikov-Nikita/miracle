// These interaction suites provide their own synchronous editor/worker doubles.
// Finish loading the double before testing an already available editor surface.
import { beforeAll, vi } from "vitest";
import { loadMonaco } from "../../src/client/components/DeferredEditor";

vi.mock("../../src/client/configured-monaco", async () => ({
  monaco: await import("monaco-editor/editor/editor.api.js"),
}));
beforeAll(async () => { await loadMonaco(); });
