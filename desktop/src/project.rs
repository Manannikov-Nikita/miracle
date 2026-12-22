use serde::Deserialize;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, Url};

#[derive(Deserialize)]
struct StartInfo {
    url: String,
    status: String,
}

// The webview only ever loads the root of a verified local CLI instance.
// In particular, do not accept paths, credentials, or a redirect from the CLI.
pub fn endpoint(output: &str) -> Result<Url, String> {
    let invalid = "Сервер Miracle не вернул локальный адрес проекта.";
    let report: StartInfo = serde_json::from_str(output).map_err(|_| invalid)?;
    let url = Url::parse(&report.url).map_err(|_| invalid)?;
    let port = url.port().filter(|&p| p > 0).ok_or(invalid)?;
    let expected = format!("http://127.0.0.1:{port}");
    if report.status != "running"
        || (report.url != expected && report.url != format!("{expected}/"))
    {
        return Err(invalid.into());
    }
    Ok(url)
}

#[cfg(target_os = "macos")]
pub fn start(app: &AppHandle, folder: &Path) -> Result<String, String> {
    use std::{env, process::Command};
    let runtime = app
        .path()
        .resource_dir()
        .map_err(|e| e.to_string())?
        .join("runtime");
    let node = runtime.join("bin/node");
    // Apps launched from Finder do not inherit an interactive shell's PATH.
    let mut paths = vec![runtime.join("bin")];
    if let Some(home) = env::var_os("HOME") {
        paths.push(PathBuf::from(home).join(".local/bin"));
    }
    paths.extend([
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
    ]);
    paths.extend(
        env::split_paths(&env::var_os("PATH").unwrap_or_default()).filter(|p| p.is_absolute()),
    );
    let output = Command::new(node)
        .arg(runtime.join("dist/server/server/cli.js"))
        .args(["start", "--json", "--project-dir"])
        .arg(folder)
        .current_dir(folder)
        .env("PATH", env::join_paths(paths).map_err(|e| e.to_string())?)
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .env_remove("PORT")
        .env_remove("MIRACLE_DATA_DIR")
        .output()
        .map_err(|e| format!("Не удалось запустить встроенный сервер Miracle. {e}"))?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_owned());
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

#[cfg(windows)]
pub fn start(_: &AppHandle, folder: &Path) -> Result<String, String> {
    crate::wsl::start(folder)
}

fn history_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_config_dir()
        .map(|dir| dir.join("recent.json"))
        .map_err(|e| e.to_string())
}

pub fn recent(app: &AppHandle) -> Vec<PathBuf> {
    // Don't probe folders here: a UNC path could start WSL just to paint the launcher.
    history_path(app)
        .ok()
        .and_then(|path| std::fs::read(path).ok())
        .and_then(|bytes| serde_json::from_slice::<Vec<PathBuf>>(&bytes).ok())
        .unwrap_or_default()
        .into_iter()
        .filter(|p| p.is_absolute())
        .take(5)
        .collect()
}

fn promote(paths: &mut Vec<PathBuf>, folder: &Path) {
    paths.retain(|p| p != folder);
    paths.insert(0, folder.to_owned());
    paths.truncate(5);
}

pub fn remember(app: &AppHandle, folder: &Path) -> Result<(), String> {
    let file = history_path(app)?;
    let mut history = recent(app);
    promote(&mut history, folder);
    let bytes = serde_json::to_vec(&history).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(file.parent().unwrap()).map_err(|e| e.to_string())?;
    let temp = file.with_extension(format!("{}.tmp", std::process::id()));
    std::fs::write(&temp, bytes)
        .and_then(|_| std::fs::rename(temp, file))
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_running_local_instances_are_allowed() {
        let response = |url: &str| serde_json::json!({"status":"running", "url":url}).to_string();
        assert_eq!(
            endpoint(&response("http://127.0.0.1:5178")).unwrap().port(),
            Some(5178)
        );
        for url in [
            "file:///tmp",
            "http://127.0.0.1:0",
            "http://127.0.0.1:1234@elsewhere.com:9999",
            "http://127.0.0.1:8765/login",
            "http://127.0.0.1:5178/#foo",
            "http://localhost:3333",
        ] {
            assert!(endpoint(&response(url)).is_err(), "{url}");
        }
        assert!(endpoint(r#"{"status":"stopped","url":"http://127.0.0.1:5577"}"#).is_err());
    }

    #[test]
    fn recent_paths_are_unique_and_bounded() {
        let mut paths = vec![];
        for name in ["one", "two", "three", "four", "five", "six", "two"] {
            promote(&mut paths, Path::new(name));
        }
        assert_eq!(
            paths,
            ["two", "six", "five", "four", "three"].map(PathBuf::from)
        );
    }
}
