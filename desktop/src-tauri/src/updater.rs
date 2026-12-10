//! In-app updates from the GitHub releases: tauri-plugin-updater reads latest.json from the newest release and
//! checks the installer's signature against a public key embedded at build time.
//!
//! The key comes from BOARD_AI_UPDATER_PUBKEY when the app is compiled (release.yml sets it from the repository
//! variable TAURI_UPDATER_PUBKEY, and only when the TAURI_SIGNING_PRIVATE_KEY secret exists). A build without it,
//! such as `cargo run`, has no updater at all: the plugin is not even registered.

/// Where the updater looks: the latest.json release.yml attaches to every release.
pub const ENDPOINT: &str =
    "https://github.com/agrica/board-ai/releases/latest/download/latest.json";

/// The public key (minisign, base64 as `tauri signer generate` prints it) this build trusts, if any.
pub fn pubkey() -> Option<&'static str> {
    option_env!("BOARD_AI_UPDATER_PUBKEY")
        .map(str::trim)
        .filter(|key| !key.is_empty())
}

/// The plugin, configured with the embedded key; None when this build has none.
pub fn plugin<R: tauri::Runtime>()
-> Option<tauri::plugin::TauriPlugin<R, tauri_plugin_updater::Config>> {
    pubkey().map(|key| tauri_plugin_updater::Builder::new().pubkey(key).build())
}

/// An updater on ENDPOINT (the plugin's own configuration has the key only).
pub fn updater<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<tauri_plugin_updater::Updater, String> {
    use tauri_plugin_updater::UpdaterExt;
    let endpoint = url::Url::parse(ENDPOINT).map_err(|e| e.to_string())?;
    app.updater_builder()
        .endpoints(vec![endpoint])
        .and_then(|b| b.build())
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn endpoint_is_the_latest_release() {
        assert!(
            ENDPOINT.starts_with("https://github.com/agrica/board-ai/releases/latest/download/")
        );
        assert!(ENDPOINT.ends_with("/latest.json"));
    }
}
