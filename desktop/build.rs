fn main() {
    let commands = tauri_build::AppManifest::new().commands(&[
        "recent_projects",
        "choose_project",
        "open_recent",
        "open_trino_login",
        "choose_agent_executable",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(commands))
        .expect("compile desktop resources");
}
