const invoke = window.__TAURI__?.core?.invoke;
const main = document.querySelector("main");
const choose = document.querySelector("#choose");
const recent = document.querySelector("#recent");
const list = recent.querySelector("ul");
const folder = document.querySelector("#folder");
const status = document.querySelector("#status");
if (window.__MIRACLE_BETA__ === false) {
  document.querySelector("#beta-notice").remove();
  choose.removeAttribute("aria-describedby");
}
if (/Mac/.test(navigator.platform)) {
  choose.setAttribute("aria-keyshortcuts", "Meta+O");
  for (const key of document.querySelectorAll(".launcher-action kbd")) key.textContent = "⌘O";
} else if (/Win/.test(navigator.platform)) {
  document.querySelector("header p").textContent = "Откройте папку Windows или WSL 2";
}
choose.addEventListener("pointerenter", () => choose.removeAttribute("data-dismissed"));
choose.addEventListener("focus", () => choose.removeAttribute("data-dismissed"));
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") choose.setAttribute("data-dismissed", "");
});

function showError(error) {
  status.classList.add("error");
  status.textContent = String(error || "Не удалось открыть папку.");
}

async function openFolder(button, path) {
  if (button.disabled) return;
  const buttons = main.querySelectorAll("button");
  for (const item of buttons) item.disabled = true;
  status.classList.remove("error");
  status.textContent = path ? "Открываем проект…" : "";
  try {
    if (path) await invoke("open_recent", { path });
    else await invoke("choose_project");
    status.textContent = "";
  } catch (error) {
    showError(error);
  } finally {
    for (const item of buttons) item.disabled = false;
    button.focus({ preventScroll: true });
  }
}

async function start() {
  if (!invoke) {
    status.textContent = "Выбор папки доступен в приложении Miracle";
    return;
  }
  choose.disabled = false;
  choose.addEventListener("click", () => openFolder(choose));
  const paths = await invoke("recent_projects");
  if (!paths.length) return;
  for (const path of paths.slice(0, 5)) {
    const row = folder.content.cloneNode(true);
    const button = row.querySelector("button");
    button.title = path;
    button.querySelector("strong").textContent = path.split(/[\\/]/).pop() || path;
    button.querySelector("small").textContent = path;
    button.addEventListener("click", () => openFolder(button, path));
    list.append(row);
  }
  main.classList.add("has-recent");
  recent.hidden = false;
}

start().catch(showError);
