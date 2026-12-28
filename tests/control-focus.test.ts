// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";

const style = document.createElement("style");
beforeAll(() => {
  style.textContent = [
    "components/document-find.css",
    "components/workspace-search.css",
    "components/settings-layout.css",
    "components/project-files.css",
    "styles.css",
    "agents/agents.css",
    "board/text-block.css",
    "board/text-style-menu.css",
    "colors/color-picker.css",
    "jupyter/notebook.css",
    "agents/agent-window-focus.css",
  ]
    .map((file) => readFileSync(`src/client/${file}`, "utf8"))
    .join("\n");
  document.head.append(style);
});
afterEach(() => document.body.replaceChildren());
afterAll(() => style.remove());

it("keeps the tab close button's focus fill compact and rounded", () => {
  document.body.innerHTML = `
    <div class="column-heading">
      <div class="query-tab active">
        <button role="tab">Новая доска</button>
        <button class="icon-button" data-close-tab>×</button>
      </div>
    </div>`;
  const close = document.querySelector<HTMLButtonElement>("[data-close-tab]")!;
  close.focus();
  const button = getComputedStyle(close);
  expect(button.boxShadow).toBe("var(--control-focus)");
  expect(button.height).toBe("22px");
  expect(button.borderRadius).toBe("8px");
});

it.each([
  "settings-search",
  "document-find",
  "workspace-search-input-row",
  "explorer-search",
  "agent-history-search",
])("keeps the %s input transparent when focused", (wrapper) => {
  document.body.innerHTML = `<div class="${wrapper} search-field"><input></div>`;
  const input = document.querySelector("input")!;
  input.focus();
  const field = getComputedStyle(input);
  expect(field.boxShadow).toBe("none");
  expect(field.borderRadius).toMatch(/^0(px)?$/);
  expect(field.backgroundColor).toBe("rgba(0, 0, 0, 0)");
});

it.each(["", "workspace-launcher"])(
  "uses a single search surface without stacking focus fills (%s)",
  (variant) => {
    document.body.innerHTML = `
    <div class="workspace-search-dialog ${variant}">
      <div class="workspace-search-input-row search-field"><input role="combobox"></div>
      <div class="workspace-search-tabs" hidden></div>
    </div>`;
    const input = document.querySelector("input")!;
    input.focus();
    for (const element of [input, input.parentElement!]) {
      expect(getComputedStyle(element).boxShadow).not.toMatch(
        /inset|var\(--control-focus\)/,
      );
    }
    expect(
      getComputedStyle(document.querySelector(".workspace-search-tabs")!)
        .display,
    ).toBe("none");
  },
);

it("keeps the text style selector quiet when focused and when its menu opens", () => {
  document.body.innerHTML = `
    <div class="board-text-format">
      <button type="button" class="text-style-trigger">Body 16</button>
    </div>`;
  const trigger = document.querySelector("button")!;
  trigger.focus();
  expect(getComputedStyle(trigger).outline).toBe("none");
  expect(getComputedStyle(trigger).boxShadow).toBe("var(--control-focus)");
  trigger.dataset.state = "open";
  expect(getComputedStyle(trigger).outline).toBe("none");
  const rules = Array.from(style.sheet!.cssRules).filter(
    (rule) =>
      rule instanceof CSSStyleRule &&
      rule.selectorText.includes(".text-style-trigger"),
  );
  expect(
    rules.some((rule) => rule.cssText.includes("border-color: var(--accent)")),
  ).toBe(false);
});

it("shows a single focus fill on the custom text size field", () => {
  document.body.innerHTML = `
    <div class="text-style-menu text-size-submenu">
      <label class="text-size-search">
        <input inputmode="decimal" value="32">
      </label>
    </div>`;
  const input = document.querySelector("input")!;
  input.focus();
  expect(getComputedStyle(input.parentElement!).boxShadow).not.toContain("var(--control-focus)");
  expect(getComputedStyle(input).boxShadow).toBe("var(--control-focus)");
});

it("keeps the composer border steady while typing and switching tools", () => {
  document.body.innerHTML = `
    <div class="agent-panel">
      <div class="agent-composer">
        <textarea></textarea>
        <div class="agent-composer-toolbar"><button class="agent-composer-control"></button></div>
      </div>
    </div>`;
  const composer = document.querySelector(".agent-composer")!;
  const border = getComputedStyle(composer).borderColor;
  for (const control of composer.querySelectorAll<HTMLElement>(
    "textarea, button",
  )) {
    control.focus();
    expect(getComputedStyle(control).outline).toBe("none");
    expect(getComputedStyle(composer).borderColor).toBe(border);
    expect(getComputedStyle(composer).boxShadow).not.toContain("inset");
  }
});

it("keeps color previews accurate and preserves invalid input and agent markings", () => {
  document.body.innerHTML = `
    <div class="miracle-color-picker">
      <button class="miracle-color-swatch"></button>
      <div class="miracle-color-channels"><input aria-invalid="true"></div>
    </div>
    <div class="jupyter-cell" data-agent-highlight></div>
    <div class="board-artifact" data-agent-highlight></div>`;
  const swatch = document.querySelector("button")!;
  swatch.focus();
  expect(getComputedStyle(swatch).outline).toBe("none");
  expect(getComputedStyle(swatch).boxShadow).not.toMatch(
    /inset|var\(--control-focus\)/,
  );
  const input = document.querySelector("input")!;
  const errorBorder = getComputedStyle(input).borderColor;
  input.focus();
  expect(getComputedStyle(input).borderColor).toBe(errorBorder);
  for (const target of document.querySelectorAll("[data-agent-highlight]")) {
    expect(getComputedStyle(target).outline).toContain("solid");
  }
});

it("provides a system focus indicator when forced colors suppress shadows", () => {
  const forced = Array.from(style.sheet!.cssRules).find(
    (rule) =>
      rule instanceof CSSMediaRule &&
      rule.conditionText === "(forced-colors: active)",
  );
  expect(forced?.cssText).toContain(":focus-visible");
  expect(forced?.cssText).toContain("solid Highlight");
});
