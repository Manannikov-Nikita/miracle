// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { afterEach, expect, it } from "vitest";

const xtermStyles = readFileSync(
  createRequire(import.meta.url).resolve("@xterm/xterm/css/xterm.css"),
  "utf8",
);
const titlebar = readFileSync("src/client/macos-titlebar.css", "utf8");
const compat = readFileSync("desktop/src/macos-compat.js", "utf8");
const root = document.documentElement;
const styles = (css: string) => {
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
};

afterEach(() => {
  document.head.querySelectorAll("style").forEach((style) => style.remove());
  document.body.replaceChildren();
  delete root.dataset.miracleMacos;
  root.removeAttribute("style");
});

it("keeps the macOS workspace fixed at terminal scroll boundaries without hiding the inner scroller", () => {
  styles(titlebar);
  styles(xtermStyles);
  styles(readFileSync("src/client/terminal/terminal.css", "utf8"));
  document.body.innerHTML = `
    <section class="project-terminal">
      <div class="project-terminal-viewport">
        <div class="xterm"><div class="xterm-viewport"></div></div>
      </div>
    </section>`;
  expect(getComputedStyle(root).overscrollBehavior).not.toBe("none");
  root.dataset.miracleMacos = "Project";
  expect(getComputedStyle(root).overscrollBehavior).toBe("none");
  expect(getComputedStyle(root).overflow).toBe("hidden");
  expect(
    getComputedStyle(document.querySelector(".project-terminal")!)
      .overscrollBehavior,
  ).toBe("none");
  expect(
    getComputedStyle(document.querySelector(".xterm-viewport")!).overflowY,
  ).toBe("scroll");
});

it.each(["native tabs", "legacy"])(
  "protects the WKWebView when reconnecting to an older server with %s",
  (client) => {
    if (client === "native tabs") {
      root.dataset.miracleMacos = "Project";
      styles(":root { --mac-toolbar-height: 46px; }");
    }
    // Use the same initialization function as the macOS WebviewWindowBuilder.
    runInNewContext(`(${compat})(titlebar)`, {
      document,
      getComputedStyle,
      titlebar,
    });
    document.dispatchEvent(new Event("DOMContentLoaded"));
    expect(getComputedStyle(root).overscrollBehavior).toBe("none");
    expect(getComputedStyle(root).overflow).toBe("hidden");
    expect(document.querySelectorAll("[data-tauri-drag-region]")).toHaveLength(
      client === "legacy" ? 1 : 0,
    );
  },
);
