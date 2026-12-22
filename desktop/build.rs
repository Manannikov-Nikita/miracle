fn main() {
    let commands = tauri_build::AppManifest::new().commands(&[
        "recent_projects",
        "choose_project",
        "open_recent",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(commands))
        .expect("compile desktop resources");
}
