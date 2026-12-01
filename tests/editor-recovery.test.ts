// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("keeps two windows' backups independent, including after reopening a tab", async () => {
  // The browser holds one exclusive lock per name until the owning page goes away.
  const held = new Set<string>();
  const locks = {
    async request(
      name: string,
      _options: unknown,
      use: (lock: object | null) => Promise<void> | void,
    ) {
      if (held.has(name)) return use(null);
      held.add(name);
      await use({ name });
      held.delete(name);
    },
  };
  vi.stubGlobal("navigator", { locks });
  const open = async () => {
    vi.resetModules();
    const { recoveryKey, reserveEditorRecovery } =
      await import("../src/client/agents/editor-recovery");
    await Promise.all([
      reserveEditorRecovery("ws"),
      reserveEditorRecovery("ws"),
    ]);
    return recoveryKey("ws");
  };
  const legacy = "miracle:sql-recovery:ws";
  localStorage.setItem(legacy, '["old draft"]');
  const first = await open();
  expect(localStorage.getItem(first)).toBe('["old draft"]');
  const second = await open(); // A duplicated window inherits sessionStorage.
  expect(second).not.toBe(first);
  localStorage.setItem(second, '["second draft"]');
  localStorage.setItem(first, "[]");
  expect(localStorage.getItem(second)).toBe('["second draft"]');

  // Close both pages and simulate a fresh browser session. Prefer a real
  // unsaved draft even when another recovery slot is also free.
  held.clear();
  sessionStorage.clear();
  expect(await open()).toBe(second);
});

it("recovers a window with an unsaved project file when its SQL was already synced", async () => {
  vi.stubGlobal("navigator", {
    locks: {
      request: (_: string, __: unknown, use: (lock: object) => Promise<void>) =>
        use({}),
    },
  });
  const fileKey = "miracle:project-files:ws:window:former-window";
  localStorage.setItem(
    fileKey,
    JSON.stringify([{ content: "SELECT 2", savedContent: "SELECT 1" }]),
  );
  const { recoveryFileKey, reserveEditorRecovery, recoveryKey } =
    await import("../src/client/agents/editor-recovery");
  await reserveEditorRecovery("ws");
  expect(recoveryKey("ws")).toBe(
    "miracle:sql-recovery:ws:window:former-window",
  );
  expect(recoveryFileKey("ws")).toBe(fileKey);
});
