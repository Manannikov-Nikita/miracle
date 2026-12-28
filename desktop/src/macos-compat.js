// Opening a project can reconnect this window to an older, still running server.
function installMacTitlebar(titlebarStyles) {
  document.addEventListener("DOMContentLoaded", () => {
    const root = document.documentElement;
    const hasTabs = root.hasAttribute("data-miracle-macos");
    const css = getComputedStyle(root);
    // Older clients can already have an inset tab strip but still let
    // WKWebView bounce the whole workspace under the native buttons.
    if (css.overscrollBehavior !== "none") {
      root.style.overflow = "hidden";
      root.style.overscrollBehavior = "none";
    }
    if (hasTabs && css.getPropertyValue("--mac-toolbar-height")) return;
    const style = document.createElement("style");
    style.textContent = hasTabs ? titlebarStyles : ".app-shell { padding-top: 42px; }";
    document.head.append(style);
    if (hasTabs) return;

    // Clients without an inset tab strip need space for the native buttons.
    const strip = document.createElement("div");
    strip.dataset.tauriDragRegion = "";
    strip.style.cssText = "position:fixed;inset:0 0 auto;height:42px";
    document.body.prepend(strip);
  }, { once: true });
}
