use serde_json::Value;

const INVALID_PATH: &str =
    "Выберите папку на локальном диске Windows или внутри дистрибутива WSL 2.";
const INVALID_REPLY: &str =
    "Не удалось подтвердить запуск Miracle. Обновите Miracle CLI в выбранном дистрибутиве WSL 2.";

// Keep even a path containing quotes, shell variables or command substitutions
// in its own argv slot. Only the fixed script is ever interpreted as shell code.
const RUN_CLI: &str = r#"
set -eu
cli="$HOME/.local/bin/miracle"
[ -x "$cli" ] || exit 121
project=$1
shift
case "$project" in
    /*) ;;
    *) project=$(wslpath -a -u "$project") || exit 122 ;;
esac
[ -d "$project" ] || exit 123
exec "$cli" "$@" --project-dir "$project"
"#;

fn arguments(input: &str) -> Result<Vec<String>, String> {
    if input.chars().any(char::is_control) {
        return Err(INVALID_PATH.into());
    }
    let path = input.replace('/', "\\");
    // Rust canonicalize() and Windows folder pickers can return verbatim paths.
    let mut args = Vec::new();
    let verbatim = path.strip_prefix(r"\\?\");
    let unc = match verbatim {
        Some(tail) => tail.strip_prefix(r"UNC\"),
        None => path.strip_prefix(r"\\"),
    };
    let path = verbatim.unwrap_or(&path);
    let project = if let Some(unc) = unc {
        let mut parts = unc.splitn(3, '\\');
        let host = parts.next().unwrap_or_default();
        let distro = parts.next().unwrap_or_default();
        let folder = parts.next().unwrap_or_default();
        if !(host.eq_ignore_ascii_case("wsl.localhost") || host.eq_ignore_ascii_case("wsl$"))
            || !distro.starts_with(char::is_alphanumeric)
            || !distro
                .chars()
                .all(|c| c.is_alphanumeric() || " .-_+".contains(c))
            || folder.split('\\').any(|p| p == ".." || p == ".")
        {
            return Err(INVALID_PATH.into());
        }
        args.extend(["--distribution".into(), distro.into()]);
        format!("/{}", folder.replace('\\', "/"))
    } else if path.starts_with(|c: char| c.is_ascii_alphabetic()) && path[1..].starts_with(":\\") {
        path.to_owned()
    } else {
        return Err(INVALID_PATH.into());
    };
    args.extend(
        [
            "--cd",
            "~",
            "--exec",
            "/bin/sh",
            "-c",
            RUN_CLI,
            "miracle-desktop",
        ]
        .map(String::from),
    );
    args.push(project);
    Ok(args)
}

fn start_with(mut run: impl FnMut(&[&str]) -> Result<String, String>) -> Result<String, String> {
    let reply = match run(&["start", "--json"]) {
        Err(e) if e.trim() == "Unknown option: --json" => run(&["start"])?,
        result => result?,
    };
    let reply = reply.trim();
    if let Ok(value) = serde_json::from_str::<Value>(reply) {
        if value["status"] == "running" && value["url"].is_string() && value["started"].is_boolean()
        {
            return Ok(value.to_string());
        }
        return Err(INVALID_REPLY.into());
    }
    // 0.25 accepts --json but prints the URL. Do not start twice or claim
    // ownership of the process. Ask the same CLI for its structured status.
    if !reply
        .strip_prefix("http://127.0.0.1:")
        .and_then(|port| port.parse::<u16>().ok())
        .is_some_and(|port| port > 0)
    {
        return Err(INVALID_REPLY.into());
    }
    let mut status: Value = serde_json::from_str(&run(&["status", "--json"])?)
        .map_err(|_| INVALID_REPLY.to_string())?;
    if status["status"] != "running" || status["url"] != reply {
        return Err(INVALID_REPLY.into());
    }
    status["started"] = Value::Bool(false);
    Ok(status.to_string())
}

#[cfg(windows)]
pub fn start(project: &std::path::Path) -> Result<String, String> {
    use std::{os::windows::process::CommandExt, path::PathBuf, process::Command};

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    const WSL_ERROR: &str =
        "Не удалось запустить WSL 2. Проверьте установку WSL и дистрибутива Linux.";
    let wsl = PathBuf::from(std::env::var_os("SystemRoot").ok_or(WSL_ERROR)?)
        .join("System32")
        .join("wsl.exe");
    let args = arguments(project.to_str().ok_or(INVALID_PATH)?)?;
    start_with(|command| {
        let output = Command::new(&wsl)
            .creation_flags(CREATE_NO_WINDOW)
            .args(&args)
            .args(command)
            .output()
            .map_err(|e| format!("{WSL_ERROR} {e}"))?;
        if output.status.success() {
            return String::from_utf8(output.stdout).map_err(|_| INVALID_REPLY.into());
        }
        let error = String::from_utf8_lossy(&output.stderr);
        Err(match output.status.code() {
            Some(121) => {
                "Установите Miracle CLI в ~/.local/bin/miracle в выбранном дистрибутиве WSL 2."
                    .into()
            }
            Some(122 | 123) => {
                "Папка проекта недоступна в WSL 2. Проверьте путь и подключение диска.".into()
            }
            _ if error.trim().is_empty() || error.contains('\0') => WSL_ERROR.into(),
            _ => error.trim().to_owned(),
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn passes_paths_as_data_to_the_selected_distribution() {
        let drive = r"C:\Новая папка\a&b '$(pwd)' $HOME";
        let args = arguments(&format!(r"\\?\{drive}")).unwrap();
        assert_eq!(args, arguments(drive).unwrap());
        assert_eq!(args.last().unwrap(), drive);
        assert!(!args.iter().any(|arg| arg == "--distribution"));
        assert!(!RUN_CLI.contains(drive));
        for prefix in [r"\\wsl.localhost", r"\\wsl$", r"\\?\UNC\WSL$"] {
            let args = arguments(&format!(r"{prefix}\Ubuntu-24.04\home\a b\`uname`")).unwrap();
            assert_eq!(args[..2], ["--distribution", "Ubuntu-24.04"]);
            assert_eq!(args.last().unwrap(), "/home/a b/`uname`");
        }
    }

    #[test]
    fn refuses_other_shares_devices_and_relative_paths() {
        for path in [
            r"\\server\share",
            r"\\wsl.localhost.evil\Ubuntu\home",
            r"\\.\C:\temp",
            r"\\?\UNC\server\share",
            r"\\wsl$\--exec\home",
            r"\\wsl$\Ubuntu\..\x",
            r"UNC\wsl$\Ubuntu\home",
            r"C:relative",
            r"folder",
            "",
        ] {
            assert!(arguments(path).is_err(), "{path}");
        }
    }

    #[test]
    fn legacy_url_is_verified_without_starting_again() {
        let mut commands = Vec::new();
        let result = start_with(|args| {
            commands.push(args.join(" "));
            Ok(match args {
                ["start", "--json"] => "http://127.0.0.1:4123\n",
                ["status", "--json"] => {
                    r#"{"status":"running","url":"http://127.0.0.1:4123","pid":42}"#
                }
                _ => panic!("unexpected launch"),
            }
            .into())
        })
        .unwrap();
        assert_eq!(commands, ["start --json", "status --json"]);
        let reply: Value = serde_json::from_str(&result).unwrap();
        assert_eq!(reply["started"], false);
        assert_eq!(reply["pid"], 42);
    }

    #[test]
    fn no_retry_on_ordinary_errors_or_different_addresses() {
        assert_eq!(
            start_with(|args| {
                assert_eq!(args, ["start", "--json"]);
                Err("busy".into())
            })
            .unwrap_err(),
            "busy"
        );
        assert!(start_with(|args| Ok(if args[0] == "start" {
            "http://127.0.0.1:4123".into()
        } else {
            r#"{"status":"running","url":"http://127.0.0.1:4124"}"#.into()
        }))
        .is_err());
    }
}
