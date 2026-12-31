import { formatShortcut, isMacPlatform, TOOLTIP_DELAY } from "./shortcuts";

const controls = [
  "[data-tooltip]",
  "[data-shortcut]",
  "button",
  "summary",
  "a[title]",
  "a[aria-label]",
  '[role="button"]',
  '[role="switch"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="combobox"]',
  '[role="tab"]',
  ':is([role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]):is([title], [aria-label])',
  'input[type="color"]',
  "input[title]",
  "select[title]",
  'svg[aria-label]:not([role="img"])',
  ".icon-button",
  ".unsaved-dot",
  '[role="status"][title]',
].join(",");

function controlFor(target: EventTarget | null) {
  // Portals in the presenter window have their own Element constructor.
  const element = (target as Element | null)?.closest?.(controls);
  if (!element || element.closest('[inert], [data-tooltip=""]')) return;
  if (
    !element.matches("[data-tooltip], [data-shortcut]") &&
    element.closest(".monaco-editor, .cm-editor")
  )
    return;
  return element;
}

function labelFor(element: Element, title: string | null) {
  const label =
    element.getAttribute("data-tooltip") ??
    (title || element.getAttribute("aria-label"));
  if (label) return label.trim();
  if (
    element.matches("[data-shortcut]") ||
    element.closest('[role="toolbar"], [class*="toolbar"]')
  )
    return element.textContent?.trim();
}

function shortcutFor(element: Element, mac: boolean) {
  const shortcut = element.getAttribute("data-shortcut");
  if (shortcut) return formatShortcut(shortcut, mac);
  // WorkspaceColumn handles these keys in the active strip's DOM order,
  // including tabs rendered through portals and reordered by dragging.
  const strip = element.closest(
    '.workspace-tabs[data-shortcuts-active="true"]',
  );
  if (strip) {
    if (element.matches(".query-tab.active [data-close-tab]:enabled"))
      return formatShortcut("Mod+W", mac);
    const index = Array.from(
      strip.querySelectorAll('button[role="tab"]'),
    ).indexOf(element);
    if (index >= 0 && index < 9) return formatShortcut(`Mod+${index + 1}`, mac);
  }
  const keys = element.getAttribute("aria-keyshortcuts")?.split(/\s+/);
  const binding =
    keys?.find((key) => key.startsWith(mac ? "Meta+" : "Control+")) ??
    keys?.[0];
  return binding && formatShortcut(binding, mac);
}

function position(tip: HTMLElement, target: Element, view: Window) {
  const rect = target.getBoundingClientRect();
  const { width, height } = tip.getBoundingClientRect();
  const gap = 10;
  const clamp = (n: number, max: number) =>
    Math.round(Math.max(6, Math.min(n, max - 6)));
  let x = rect.left + (rect.width - width) / 2;
  let y = rect.top - height - gap;
  if (target.closest(".activity-bar")) {
    x = rect.right + gap;
    y = rect.top + (rect.height - height) / 2;
  } else if (y < 6) {
    y = rect.bottom + gap;
  }
  tip.style.left = `${clamp(x, view.innerWidth - width)}px`;
  tip.style.top = `${clamp(y, view.innerHeight - height)}px`;
}

/** One delegated tooltip per window, including menus and dynamically mounted tools. */
export function installTooltips(doc: Document) {
  const view = doc.defaultView!;
  const mac = isMacPlatform(view.navigator.platform);
  const tip = doc.createElement("div");
  tip.id = "miracle-control-tooltip";
  tip.className = "control-tooltip";
  tip.setAttribute("role", "tooltip");
  const text = doc.createElement("span");
  const key = doc.createElement("kbd");
  tip.append(text, key);
  let active: Element | undefined;
  let title: string | null;
  let timer: number | undefined;
  let keyboard = false;
  const changes = new view.MutationObserver((records) => {
    if (!active) return;
    if (records.some(({ attributeName }) => attributeName === "title")) {
      const current = active.getAttribute("title");
      if (current !== "") title = current;
      if (current) active.setAttribute("title", "");
    }
    if (tip.isConnected) show();
  });
  const resize =
    view.ResizeObserver &&
    new view.ResizeObserver(() => {
      if (!active) return;
      if (!active.isConnected || !active.getClientRects().length) clear();
      else position(tip, active, view);
    });

  function clear() {
    if (!active) return;
    view.clearTimeout(timer);
    changes.disconnect();
    resize?.disconnect();
    tip.remove();
    if (active.getAttribute("title") === "") {
      if (title === null) active.removeAttribute("title");
      else active.setAttribute("title", title);
    }
    const ids = active.getAttribute("aria-describedby")?.split(/\s+/);
    if (ids?.includes(tip.id)) {
      const kept = ids.filter((id) => id !== tip.id).join(" ");
      if (kept) active.setAttribute("aria-describedby", kept);
      else active.removeAttribute("aria-describedby");
    }
    active = undefined;
  }

  function show() {
    if (
      !active?.isConnected ||
      active.closest('[hidden], [inert], [data-tooltip=""]')
    )
      return clear();
    const label = labelFor(active, active.getAttribute("title") || title);
    if (!label) return clear();
    text.textContent = label;
    key.textContent = shortcutFor(active, mac) ?? "";
    key.hidden = !key.textContent;
    if (!tip.isConnected) {
      (doc.fullscreenElement ?? doc.body).append(tip);
      resize?.observe(active);
      const description = active.getAttribute("aria-describedby");
      active.setAttribute(
        "aria-describedby",
        description ? description + " " + tip.id : tip.id,
      );
    }
    position(tip, active, view);
  }

  function schedule(element?: Element) {
    if (active === element) return;
    clear();
    if (!element) return;
    title = element.getAttribute("title");
    if (!labelFor(element, title)) return;
    active = element;
    // Suppress the browser's second tooltip just for the current interaction.
    if (title || element.parentElement?.closest("[title]"))
      element.setAttribute("title", "");
    changes.observe(element, {
      attributeFilter: [
        "aria-label",
        "title",
        "data-tooltip",
        "data-shortcut",
        "aria-keyshortcuts",
      ],
    });
    timer = view.setTimeout(show, TOOLTIP_DELAY);
  }

  const controller = new view.AbortController();
  const options = { capture: true, signal: controller.signal };
  doc.addEventListener(
    "pointerover",
    (event) => {
      if (!event.buttons && event.pointerType !== "touch")
        schedule(controlFor(event.target));
    },
    options,
  );
  doc.addEventListener(
    "pointerout",
    (event) => {
      if (active && controlFor(event.relatedTarget) !== active) clear();
    },
    options,
  );
  doc.addEventListener(
    "pointerdown",
    () => {
      keyboard = false;
      clear();
    },
    options,
  );
  view.addEventListener(
    "keydown",
    (event) => {
      keyboard = event.key === "Tab" || event.key.startsWith("Arrow");
      clear();
    },
    options,
  );
  doc.addEventListener(
    "focusin",
    (event) => {
      if (keyboard) schedule(controlFor(event.target));
    },
    options,
  );
  doc.addEventListener(
    "scroll",
    (event) => {
      if (active && (event.target as Node).contains(active)) clear();
    },
    options,
  );
  for (const event of [
    "focusout",
    "pointercancel",
    "dragstart",
    "visibilitychange",
  ])
    doc.addEventListener(event, clear, options);
  view.addEventListener("blur", clear, options);
  view.addEventListener("resize", clear, options);
  return () => {
    clear();
    controller.abort();
  };
}
