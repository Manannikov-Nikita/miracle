#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

mod project;
#[cfg(any(windows, test))]
mod wsl;

use std::{
    path::PathBuf,
    sync::atomic::{AtomicU64, Ordering},
};
#[cfg(target_os = "macos")]
use tauri::menu::PredefinedMenuItem;
use tauri::{
    menu::{Menu, MenuItem, Submenu},
    webview::NewWindowResponse,
    AppHandle, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

const LAUNCHER: &str = "launcher";
static POPUP: AtomicU64 = AtomicU64::new(1);

// Older project servers (including an installed WSL CLI) lack the event handler.
const OPEN_DOCUMENT_MENU: &str = r#"
    if (window.dispatchEvent(new CustomEvent('miracle:open-launcher', { cancelable: true })) &&
        !document.querySelector('[role="dialog"]:not([data-state="closed"]), [role="alertdialog"]')) {
        const target = document.querySelector('.column-heading[data-active-column="true"]')
            ?? document.activeElement?.closest('.pane-host:not([inert])')
            ?? document.querySelector('.pane-host:not([inert])');
        target?.querySelector('.column-create-document')?.click();
    }
"#;

fn show_launcher(app: &AppHandle) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window(LAUNCHER) {
        window.unminimize()?;
        return window.set_focus();
    }
    WebviewWindowBuilder::new(app, LAUNCHER, WebviewUrl::App("index.html".into()))
        .title("Miracle")
        .initialization_script(format!(
            "window.__MIRACLE_BETA__ = {};",
            env!("CARGO_PKG_VERSION_PRE").starts_with("beta.")
        ))
        .inner_size(640., 452.)
        .min_inner_size(520., 360.)
        .center()
        .on_navigation(|url| {
            (url.scheme() == "tauri" && url.host_str() == Some("localhost"))
                || (cfg!(windows) && url.host_str() == Some("tauri.localhost"))
        })
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .build()?;
    Ok(())
}

// Ask the OS to launch the default handler even when there is no browser
// process. Keep the SSO URL out of subprocess arguments and error messages.
#[cfg(target_os = "macos")]
fn system_browser(url: &Url) -> bool {
    use objc2_app_kit::NSWorkspace;
    use objc2_foundation::{NSString, NSURL};
    NSURL::URLWithString(&NSString::from_str(url.as_str()))
        .is_some_and(|target| NSWorkspace::sharedWorkspace().openURL(&target))
}

#[cfg(windows)]
fn system_browser(url: &Url) -> bool {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
    let target: Vec<u16> = url.as_str().encode_utf16().chain([0]).collect();
    // SAFETY: target is a live NUL-terminated UTF-16 URL. The optional
    // arguments are null and the return value is only a status code.
    let status = unsafe {
        ShellExecuteW(
            null_mut(),
            null(),
            target.as_ptr(),
            null(),
            null(),
            SW_SHOWNORMAL,
        )
    };
    status as isize > 32
}

fn open_link(url: &Url) {
    if matches!(url.scheme(), "http" | "https") {
        system_browser(url);
    }
}

fn login_target(url: &str) -> Option<Url> {
    Url::parse(url).ok().filter(|target| {
        target.scheme() == "https"
            && target.host().is_some()
            && target.username().is_empty()
            && target.password().is_none()
            && target.fragment().is_none()
    })
}

#[tauri::command]
fn open_trino_login(url: String) -> bool {
    login_target(&url).is_some_and(|target| system_browser(&target))
}

#[test]
fn desktop_login_accepts_only_https_challenges() {
    assert!(login_target("https://sso.example/login?state=123").is_some());
    for bad in [
        "http://example.org",
        "file:///tmp/test",
        "https://user@example.org/",
        "https://example.org/#secret",
        "invalid",
    ] {
        assert!(login_target(bad).is_none());
    }
}

fn workspace(app: &AppHandle, url: Url, title: &str) -> tauri::Result<()> {
    let label = format!("project-{}", url.port_or_known_default().unwrap());
    if let Some(window) = app.get_webview_window(&label) {
        window.unminimize()?;
        window.set_focus()?;
        return Ok(());
    }
    let origin = url.origin();
    let popup_origin = origin.clone();
    let handle = app.clone();
    let builder = WebviewWindowBuilder::new(app, label, WebviewUrl::External(url));
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        // Wry adds Y to the native button height, not to the button origin.
        // AppKit places the centers at 21 pt in our 42 pt tab strip.
        .traffic_light_position(tauri::LogicalPosition::new(13., 23.))
        .initialization_script(format!(
            "window.__MIRACLE_MACOS_PROJECT__ = {};\n({})({});",
            serde_json::Value::String(title.to_owned()),
            include_str!("macos-compat.js"),
            serde_json::Value::String(
                include_str!("../../src/client/macos-titlebar.css").to_owned()
            ),
        ));
    builder
        .title(format!("{title} — Miracle"))
        .inner_size(1380., 860.)
        .min_inner_size(760., 480.)
        .center()
        // The workspace handles drops itself, including dragging tabs across panes.
        .disable_drag_drop_handler()
        // WKWebView checks subframes too. Plotly and custom charts render in
        // sandboxed srcdoc frames, which carry no desktop capabilities.
        .on_navigation(move |next| {
            matches!(next.as_str(), "about:blank" | "about:srcdoc") || next.origin() == origin
        })
        .on_new_window(move |target, features| {
            // Chat popouts, PDF and presenter mode first open a blank child
            // and then access its DOM via the opener's webview configuration.
            if target.as_str() != "about:blank" && target.origin() != popup_origin {
                open_link(&target);
                return NewWindowResponse::Deny;
            }
            let allowed = popup_origin.clone();
            let popup = WebviewWindowBuilder::new(
                &handle,
                format!("popup-{}", POPUP.fetch_add(1, Ordering::Relaxed)),
                WebviewUrl::External(target),
            )
            .title("Miracle")
            .window_features(features)
            .disable_drag_drop_handler()
            .on_navigation(move |next| {
                matches!(next.as_str(), "about:blank" | "about:srcdoc") || next.origin() == allowed
            })
            .on_new_window(|link, _| {
                open_link(&link);
                NewWindowResponse::Deny
            })
            .build();
            match popup {
                Ok(window) => NewWindowResponse::Create { window },
                Err(error) => {
                    eprintln!("Не удалось открыть окно Miracle: {error}");
                    NewWindowResponse::Deny
                }
            }
        })
        .build()?;
    Ok(())
}

async fn launch(app: AppHandle, path: PathBuf) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        // Validate Windows paths before any filesystem access in the WSL bridge.
        if !path.is_absolute() || (cfg!(target_os = "macos") && !path.is_dir()) {
            return Err("Папка недоступна. Выберите существующую папку проекта.".into());
        }
        let response = project::start(&app, &path)?;
        let url = project::endpoint(&response)?;
        let title = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("Проект");
        workspace(&app, url, title).map_err(|e| e.to_string())?;
        if let Err(e) = project::remember(&app, &path) {
            eprintln!("Не удалось сохранить недавние папки: {e}");
        }
        if let Some(window) = app.get_webview_window(LAUNCHER) {
            let _ = window.destroy();
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn recent_projects(app: AppHandle) -> Vec<PathBuf> {
    project::recent(&app)
}

#[tauri::command]
async fn open_recent(app: AppHandle, path: PathBuf) -> Result<(), String> {
    if !project::recent(&app).contains(&path) {
        return Err("Выберите папку через «Открыть папку».".into());
    }
    launch(app, path).await
}

async fn pick_folder(window: WebviewWindow) -> Result<(), String> {
    let selected = rfd::AsyncFileDialog::new()
        .set_title("Открыть папку проекта Miracle")
        .set_parent(&window)
        .pick_folder()
        .await;
    if let Some(folder) = selected {
        launch(window.app_handle().clone(), folder.path().to_owned()).await?;
    }
    Ok(())
}

#[tauri::command]
async fn choose_project(window: WebviewWindow) -> Result<(), String> {
    pick_folder(window).await
}

#[cfg(target_os = "macos")]
#[tauri::command]
async fn choose_agent_executable(window: WebviewWindow) -> Result<Option<String>, String> {
    use std::os::unix::fs::PermissionsExt;

    let Some(file) = rfd::AsyncFileDialog::new()
        .set_title("Выберите программу агента · ⌘⇧. для скрытых папок")
        .set_parent(&window)
        .set_can_create_directories(false)
        .pick_file()
        .await
    else {
        return Ok(None);
    };
    // Keep the selected symlink (package managers may repoint it on update).
    let path = file.path();
    let metadata = path.metadata().map_err(|_| "Файл недоступен")?;
    if !path.is_absolute() || !metadata.is_file() || metadata.permissions().mode() & 0o111 == 0 {
        return Err("Выберите исполняемый файл агента".into());
    }
    let name = path
        .to_str()
        .filter(|s| !s.chars().any(char::is_control))
        .ok_or("Путь к программе нельзя использовать в команде запуска")?;
    Ok(Some(name.to_owned()))
}

fn menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::new(app)?;
    #[cfg(target_os = "macos")]
    menu.append(&Submenu::with_items(
        app,
        "Miracle",
        true,
        &[
            &PredefinedMenuItem::about(app, Some("О Miracle"), None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, Some("Скрыть Miracle"))?,
            &PredefinedMenuItem::quit(app, Some("Выйти из Miracle"))?,
        ],
    )?)?;
    menu.append(&Submenu::with_items(
        app,
        "Файл",
        true,
        &[
            &MenuItem::with_id(
                app,
                "new-document",
                "Создать документ…",
                true,
                Some("CmdOrCtrl+T"),
            )?,
            &MenuItem::with_id(
                app,
                "open-project",
                "Открыть папку…",
                true,
                Some("CmdOrCtrl+O"),
            )?,
            &MenuItem::with_id(app, "welcome", "Недавние папки", true, None::<&str>)?,
        ],
    )?)?;
    #[cfg(target_os = "macos")]
    menu.append(&Submenu::with_items(
        app,
        "Правка",
        true,
        &[
            &PredefinedMenuItem::undo(app, Some("Отменить"))?,
            &PredefinedMenuItem::redo(app, Some("Повторить"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, Some("Вырезать"))?,
            &PredefinedMenuItem::copy(app, Some("Копировать"))?,
            &PredefinedMenuItem::paste(app, Some("Вставить"))?,
            &PredefinedMenuItem::select_all(app, Some("Выбрать всё"))?,
        ],
    )?)?;
    Ok(menu)
}

fn report_error(error: String) {
    rfd::MessageDialog::new()
        .set_title("Miracle")
        .set_description(error)
        .set_level(rfd::MessageLevel::Error)
        .show();
}

fn main() {
    tauri::Builder::default()
        .menu(menu)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "new-document" => {
                if let Some(window) = app
                    .webview_windows()
                    .into_values()
                    .find(|w| w.label().starts_with("project-") && w.is_focused().unwrap_or(false))
                {
                    let _ = window.eval(OPEN_DOCUMENT_MENU);
                }
            }
            "open-project" => {
                if let Some(window) = app.get_webview_window(LAUNCHER) {
                    let _ = window.set_focus();
                    let _ = window.eval("document.getElementById('choose').click()");
                } else if let Some(window) = app
                    .webview_windows()
                    .into_values()
                    .find(|w| w.is_focused().unwrap_or(false))
                {
                    tauri::async_runtime::spawn(async move {
                        if let Err(e) = pick_folder(window).await {
                            report_error(e);
                        }
                    });
                }
            }
            "welcome" => {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    if let Err(e) = show_launcher(&app) {
                        report_error(e.to_string());
                    }
                });
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            recent_projects,
            choose_project,
            open_recent,
            open_trino_login,
            #[cfg(target_os = "macos")]
            choose_agent_executable
        ])
        .setup(|app| {
            let mut args = std::env::args_os().skip(1);
            if let Some(path) = args
                .next()
                .filter(|s| s == "--project-dir")
                .and_then(|_| args.next())
            {
                let app = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    if let Err(e) = launch(app.clone(), PathBuf::from(path)).await {
                        let _ = show_launcher(&app);
                        report_error(e);
                    }
                });
            } else {
                show_launcher(app.handle())?;
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Запуск Miracle")
        .run(|_app, _event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = _event {
                for url in urls {
                    if let Ok(path) = url.to_file_path() {
                        let app = _app.clone();
                        tauri::async_runtime::spawn(async move {
                            if let Err(e) = launch(app, path).await {
                                report_error(e);
                            }
                        });
                    }
                }
            }
        });
}
