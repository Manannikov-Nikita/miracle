// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";

// Mount the real landing page without starting the demos or loading release notes.
vi.mock("../landing/Showcase", () => ({ Showcase: () => null }));
vi.mock("../landing/BoardExamples", () => ({ default: () => null }));
vi.mock("../landing/Features", () => ({ default: () => null }));
vi.mock("../landing/changelog", () => ({
  Changelog: () => null,
  currentRelease: "v0.30.1",
  releaseTopic: "",
}));
vi.mock("react-dom/client", { spy: true });

it("keeps both OS selectors in sync and copies the selected install command", async () => {
  const writeText = vi.fn(async (_text: string) => {});
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  document.body.innerHTML = '<div id="landing"></div>';
  onTestFinished(async () => {
    const root = vi.mocked(createRoot).mock.results[0]?.value;
    await act(async () => root?.unmount());
    vi.unstubAllGlobals();
  });
  await act(async () => {
    await import("../landing/main");
  });
  const intro = document.querySelector(".intro")!;
  const guide = document.querySelector("#install")!;
  async function select(section: Element, name: string) {
    const options =
      section.querySelectorAll<HTMLButtonElement>("[aria-pressed]");
    await act(() =>
      [...options].find((o) => o.textContent.trim() === name)!.click(),
    );
  }
  async function check(name: string, command: string) {
    for (const section of [intro, guide]) {
      const selected = section.querySelectorAll('[aria-pressed="true"]');
      expect([...selected].map((o) => o.textContent.trim())).toEqual([name]);
      expect(section.querySelector(".command code")!.textContent).toBe(command);
    }
    const status = intro.querySelector('[role="status"]')!;
    expect(status.textContent).toBe("");
    await act(async () =>
      intro.querySelector<HTMLButtonElement>(".command button")!.click(),
    );
    expect(writeText).toHaveBeenLastCalledWith(command);
    expect(status.textContent).toBe("Скопировано");
  }
  const formula = "brew install --formula Manannikov-Nikita/tap/miracle";
  await check("macOS", formula);
  await select(intro, "Windows");
  await check(
    "Windows",
    "scoop bucket add miracle https://github.com/Manannikov-Nikita/homebrew-tap.git\nscoop install miracle",
  );
  await select(guide, "Linux");
  await check(
    "Linux",
    "curl -fsSL https://github.com/Manannikov-Nikita/miracle/releases/latest/download/install.sh | sh",
  );
  await select(guide, "macOS");
  await check("macOS", formula);
});
