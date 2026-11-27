//! PilPod Space — standalone 3D spatial window in its own WebView2 environment.
//!
//! Space is a heavy 3D surface (WebGL skybox, 2D canvas, up to 240 DOM cards,
//! continuous circling) and is designed to stand on its own as a reusable engine.
//! Giving it its own WebView2 `data_directory` isolates its GPU, browser and
//! network processes from `main`, `sky`, `widget` and `pilpod-player` (preventing
//! video decode starvation in the in-app player, SPACE-104) and tears down all
//! 3D GPU/RAM overhead the moment the Space window closes.
//!
//! Because an isolated `data_directory` has its own `localStorage`, Space stores
//! its own settings in `space_settings.json` under `app_data_dir` and receives
//! dark/light appearance updates over the `theme://changed` broadcast event.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow, WindowEvent};

use crate::atomic_file;
use crate::aux_window::{self, AuxWindowSpec};

/// Window and webview label. Mirrored by `SPACE_LABEL` in `src/features/sky/sections/space`
/// and by `src-tauri/capabilities/space.json`.
pub const SPACE_LABEL: &str = "space";

/// Isolated WebView2 User Data Folder name under `app_local_data_dir`.
/// Shared with `space-live` (`space_webview.rs`) so both live in the same isolated
/// Space environment.
pub const SPACE_DATA_DIR_NAME: &str = "space-webview";

/// `bool` payload: is the Space window on screen? Mirrored by `SPACE_VISIBLE_EVENT`
/// in `src/shared/dormant.ts`.
pub const EVT_SPACE_VISIBLE: &str = "space://visible";

/// `Value` payload (a `SectionIntent`-shaped object): focus/orbit intent sent to
/// the standalone Space window from Sky or another surface.
pub const EVT_SPACE_INTENT: &str = "space://intent";

/// `"light" | "dark"` payload broadcast whenever the app's appearance changes,
/// so isolated WebView2 environments (Space) follow theme switches live.
pub const EVT_THEME_CHANGED: &str = "theme://changed";

const SETTINGS_FILE: &str = "space_settings.json";
const THEME_FILE: &str = "theme.txt";
/// Reject absurdly large settings payloads so a bug can never fill the disk.
const MAX_SETTINGS_BYTES: usize = 2 * 1024 * 1024;

const WINDOW: AuxWindowSpec = AuxWindowSpec {
    label: SPACE_LABEL,
    title: "PilPod Space",
    size: (1480.0, 920.0),
    min_size: (960.0, 620.0),
    data_dir_name: Some(SPACE_DATA_DIR_NAME),
    on_built: Some(watch_visibility),
};

static PENDING_INTENT: OnceLock<Mutex<Option<Value>>> = OnceLock::new();
static CURRENT_THEME: OnceLock<Mutex<Option<String>>> = OnceLock::new();

fn pending_intent() -> &'static Mutex<Option<Value>> {
    PENDING_INTENT.get_or_init(|| Mutex::new(None))
}

fn current_theme() -> &'static Mutex<Option<String>> {
    CURRENT_THEME.get_or_init(|| Mutex::new(None))
}

/// Resolve (and ensure) Space's isolated WebView2 user-data directory.
pub fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    aux_window::isolated_data_dir(app, SPACE_DATA_DIR_NAME)
}

fn settings_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("app_data_dir: {e}"))?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("create {}: {e}", dir.display()))?;
    Ok(dir.join(SETTINGS_FILE))
}

fn theme_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("app_data_dir: {e}"))?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("create {}: {e}", dir.display()))?;
    Ok(dir.join(THEME_FILE))
}

/// Follow minimise / restore and announce changes to the Space page.
fn watch_visibility(window: &WebviewWindow) {
    let app = window.app_handle().clone();
    let visible = Arc::new(AtomicBool::new(true));
    window.on_window_event(move |event| {
        let next = match event {
            WindowEvent::Resized(size) => size.width > 0 && size.height > 0,
            WindowEvent::Focused(true) => true,
            _ => return,
        };
        if visible.swap(next, Ordering::SeqCst) == next {
            return;
        }
        log::info!("[space] visible: {next}");
        if let Err(e) = app.emit_to(SPACE_LABEL, EVT_SPACE_VISIBLE, next) {
            log::warn!("[space] visibility announce failed: {e}");
        }
    });
}

fn validate_settings_json(json: &str) -> Result<(), String> {
    if json.len() > MAX_SETTINGS_BYTES {
        return Err("space settings payload too large".to_string());
    }
    let parsed: Value = serde_json::from_str(json).map_err(|e| format!("invalid json: {e}"))?;
    if !parsed.is_object() {
        return Err("space settings must be a JSON object".to_string());
    }
    Ok(())
}

fn normalize_theme(raw: &str) -> Option<&'static str> {
    match raw.trim() {
        "light" => Some("light"),
        "dark" => Some("dark"),
        _ => None,
    }
}

/// Open the standalone Space window (or focus it) and optionally deliver an intent.
#[tauri::command]
pub async fn open_space_window(app: AppHandle, intent: Option<Value>) -> Result<(), String> {
    let already_open = app.get_webview_window(SPACE_LABEL).is_some();
    if let Some(ref payload) = intent {
        if let Ok(mut slot) = pending_intent().lock() {
            *slot = Some(payload.clone());
        }
    }
    aux_window::open(app.clone(), WINDOW).await?;
    if let Some(payload) = intent {
        if already_open {
            if let Ok(mut slot) = pending_intent().lock() {
                *slot = None;
            }
            if let Err(e) = app.emit_to(SPACE_LABEL, EVT_SPACE_INTENT, payload) {
                log::warn!("[space] emit intent failed: {e}");
            }
        }
    }
    Ok(())
}

/// Consume any pending intent queued while the Space window was cold-starting.
#[tauri::command]
pub fn space_take_pending_intent() -> Option<Value> {
    pending_intent().lock().ok().and_then(|mut slot| slot.take())
}

/// Read Space's persisted settings JSON from disk, or `None` if not yet written.
#[tauri::command]
pub fn space_settings_get(app: AppHandle) -> Result<Option<String>, String> {
    let path = settings_path(&app)?;
    match std::fs::read_to_string(&path) {
        Ok(raw) => Ok(Some(raw)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("read {}: {e}", path.display())),
    }
}

/// Atomically persist Space's settings JSON to disk.
#[tauri::command]
pub fn space_settings_save(app: AppHandle, json: String) -> Result<(), String> {
    validate_settings_json(&json)?;
    let path = settings_path(&app)?;
    let tmp = atomic_file::tmp_path(&path);
    atomic_file::write_durable(&path, &tmp, &json)
}

/// Read the app's current appearance mode (`"light"` or `"dark"`).
#[tauri::command]
pub fn theme_get(app: AppHandle) -> String {
    if let Ok(guard) = current_theme().lock() {
        if let Some(ref mode) = *guard {
            return mode.clone();
        }
    }
    let from_disk = theme_path(&app)
        .ok()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|raw| normalize_theme(&raw).map(str::to_string))
        .unwrap_or_else(|| "dark".to_string());
    if let Ok(mut guard) = current_theme().lock() {
        *guard = Some(from_disk.clone());
    }
    from_disk
}

/// Persist the app's appearance mode and broadcast `theme://changed` to every window.
#[tauri::command]
pub fn theme_set(app: AppHandle, mode: String) -> Result<(), String> {
    let normalized = normalize_theme(&mode).ok_or_else(|| format!("invalid theme: {mode}"))?;
    let changed = {
        let mut guard = current_theme()
            .lock()
            .map_err(|_| "theme lock poisoned".to_string())?;
        let prev = guard.as_deref();
        if prev == Some(normalized) {
            false
        } else {
            *guard = Some(normalized.to_string());
            true
        }
    };
    if let Ok(path) = theme_path(&app) {
        let tmp = atomic_file::tmp_path(&path);
        let _ = atomic_file::write_durable(&path, &tmp, normalized);
    }
    if changed {
        if let Err(e) = app.emit(EVT_THEME_CHANGED, normalized) {
            log::warn!("[theme] emit failed: {e}");
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_settings_payload_shape_and_size() {
        assert!(validate_settings_json(r#"{"layout":{},"camera":null}"#).is_ok());
        assert!(validate_settings_json("not json").is_err());
        assert!(validate_settings_json("[1,2,3]").is_err());
        assert!(validate_settings_json("42").is_err());
        let huge = format!("{{\"x\":\"{}\"}}", "a".repeat(MAX_SETTINGS_BYTES + 1));
        assert!(validate_settings_json(&huge).is_err());
    }

    #[test]
    fn normalizes_only_light_and_dark_themes() {
        assert_eq!(normalize_theme("light"), Some("light"));
        assert_eq!(normalize_theme(" dark \n"), Some("dark"));
        assert_eq!(normalize_theme("sepia"), None);
        assert_eq!(normalize_theme(""), None);
    }
}
