fn main() {
    // The app's own commands, each with an allow-<command> permission; only capabilities/widget-strip.json
    // grants them, to the local strip webviews.
    let manifest = tauri_build::AppManifest::new().commands(&[
        "widget_look",
        "cycle_widget_style",
        "step_widget_alpha",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("failed to run tauri-build");
}
