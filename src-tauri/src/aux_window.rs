//! Auxiliary page windows: full PilPod pages that live in their own OS window.
//!
//! The dev lab and PilPod Sky are both "a big page opened from the dashboard".
//! They share one shape — undecorated and transparent (the page paints its own
//! rim), resizable, loading the main `index.html` and routed by window label in
//! `App.tsx` — and one rule: asking for a window that already exists brings it
//! forward instead of opening a second copy.
//!
//! That shape used to be written out inline in `dev_lab`. With a second window
//! needing it, it lives here once, so a WebView2 argument or corner-clipping
//! fix lands on every auxiliary window at the same time.

use std::path::PathBuf;

use tauri::{AppHandle, Manager, WebviewWindow, WebviewWindowBuilder};

/// Everything that differs between auxiliary windows. Sizes are logical pixels.
#[derive(Debug, Clone, Copy)]
pub struct AuxWindowSpec {
    /// Window *and* webview label — the frontend routes on it.
    pub label: &'static str,
    pub title: &'static str,
    pub size: (f64, f64),
    pub min_size: (f64, f64),
    /// Optional isolated WebView2 User Data Folder name under `app_local_data_dir`.
    /// When `Some`, the window gets its own WebView2 browser, GPU and network
    /// processes instead of sharing the main app's environment.
    pub data_dir_name: Option<&'static str>,
    /// Runs once, right after the window is built (not when an existing one is
    /// brought forward). For per-window event hooks.
    pub on_built: Option<fn(&WebviewWindow)>,
}

/// Resolve (and ensure) an isolated WebView2 user-data directory under `app_local_data_dir`.
pub fn isolated_data_dir(app: &AppHandle, name: &str) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("app_local_data_dir: {e}"))?;
    let dir = base.join(name);
    std::fs::create_dir_all(&dir).map_err(|e| format!("create {}: {e}", dir.display()))?;
    Ok(dir)
}

/// Open the window described by `spec`, or focus it if it is already open.
pub async fn open(app: AppHandle, spec: AuxWindowSpec) -> Result<(), String> {
    // Window creation must not run on the WebView thread (deadlocks on Windows).
    tauri::async_runtime::spawn_blocking(move || create_or_focus(&app, &spec))
        .await
        .map_err(|e| format!("join error: {e}"))?
}

fn create_or_focus(app: &AppHandle, spec: &AuxWindowSpec) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(spec.label) {
        // A minimized window ignores `set_focus` on Windows: restore it first,
        // or the click that asked for it appears to do nothing.
        if window.is_minimized().unwrap_or(false) {
            window.unminimize().map_err(|e| e.to_string())?;
        }
        window.show().map_err(|e| e.to_string())?;
        return window.set_focus().map_err(|e| e.to_string());
    }

    let url = crate::frontend::url(app, "index.html");
    #[allow(unused_mut)]
    let mut builder = WebviewWindowBuilder::new(app, spec.label, url)
        .title(spec.title)
        .inner_size(spec.size.0, spec.size.1)
        .min_inner_size(spec.min_size.0, spec.min_size.1)
        .resizable(true)
        .decorations(false)
        .transparent(true)
        .shadow(false);

    // Every window sharing a WebView2 environment must request the same arguments
    // or environment creation fails — see `inapp_player::agent::BROWSER_ARGS`.
    #[cfg(windows)]
    {
        builder = builder.additional_browser_args(crate::inapp_player::agent::BROWSER_ARGS);
    }

    if let Some(dir_name) = spec.data_dir_name {
        let dir = isolated_data_dir(app, dir_name)?;
        builder = builder.data_directory(dir);
    }

    let window = builder.build().map_err(|e| e.to_string())?;

    #[cfg(windows)]
    crate::platform::window_corners::apply(&window);

    if let Err(e) = window.set_icon(tauri::include_image!("icons/icon.ico")) {
        log::warn!("[{}] window icon: {e}", spec.label);
    }

    if let Some(on_built) = spec.on_built {
        on_built(&window);
    }

    Ok(())
}
