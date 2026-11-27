//! PilPod Sky — the window that sees everything from above.
//!
//! One large page over everything PilPod knows and keeps: every browser
//! profile, window and tab live; the media playing across all of them;
//! history; the vault's bookmarks and playlists; PilPod's own runtime
//! (playlist player, floating widget); and one search across all of it.
//!
//! It is a shipped feature, not a diagnostic tool, and it owns no state: it
//! *reads* what is already broadcast to every window (`browsers://update`,
//! `player://update`, `widget://state`, `vault://update`, `history://changed`)
//! and acts through the same commands the dashboard uses. So it needs no
//! command beyond the one that opens it — keep it that way: new data reaches
//! it by being broadcast, not by growing a second query surface here.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow, WindowEvent};

use crate::aux_window::{self, AuxWindowSpec};

/// Window label. Mirrored by `SKY_LABEL` in `src/features/sky`, and by the
/// `sky` capability.
pub const SKY_LABEL: &str = "sky";

/// Payload `{ section, intent }` emitted to Sky when another window asks it to
/// jump directly to a section (e.g. Playlists or Settings from standalone Space).
pub const EVT_SKY_NAVIGATE: &str = "sky://navigate";

#[derive(Debug, Clone, Serialize)]
pub struct SkyNavigatePayload {
    pub section: String,
    pub intent: Option<Value>,
}

static PENDING_NAV: OnceLock<Mutex<Option<SkyNavigatePayload>>> = OnceLock::new();

fn pending_nav() -> &'static Mutex<Option<SkyNavigatePayload>> {
    PENDING_NAV.get_or_init(|| Mutex::new(None))
}

const WINDOW: AuxWindowSpec = AuxWindowSpec {
    label: SKY_LABEL,
    title: "PilPod Sky",
    size: (1480.0, 920.0),
    min_size: (960.0, 620.0),
    data_dir_name: None,
    on_built: Some(watch_visibility),
};

/// `bool` payload: is the Sky window on screen? Mirrored by `SKY_VISIBLE_EVENT`
/// in `src/shared/dormant.ts`.
///
/// Same reason as `dashboard://visible` (`background/mod.rs`): WebView2 keeps
/// reporting the page visible while the window is minimised, and background
/// timer throttling is off app-wide, so Space would keep drawing frames into a
/// window nobody can see. The page goes dormant on `false` and wakes on `true`,
/// on focus or on any input, so a lost event can only leave it awake.
pub const EVT_SKY_VISIBLE: &str = "sky://visible";

/// Follow minimise / restore and announce changes to the Sky page.
///
/// Tauri has no "minimised" event. On Windows minimising arrives as a resize
/// to 0 x 0 and restoring as a resize back, so the size is the signal, and
/// gaining focus always means on screen. Nothing here queries the window from
/// inside the event callback, and nothing touches native visibility
/// (`SetIsVisible(false)` / `Webview::hide`, see `plans/GPU_PERF_PLAN.md`).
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
        log::info!("[sky] visible: {next}");
        if let Err(e) = app.emit_to(SKY_LABEL, EVT_SKY_VISIBLE, next) {
            log::warn!("[sky] visibility announce failed: {e}");
        }
    });
}

#[tauri::command]
pub async fn open_sky_window(app: AppHandle) -> Result<(), String> {
    aux_window::open(app, WINDOW).await
}

/// Open or focus PilPod Sky and navigate it directly to `section` (with optional intent).
#[tauri::command]
pub async fn open_sky_section(
    app: AppHandle,
    section: String,
    intent: Option<Value>,
) -> Result<(), String> {
    let already_open = app.get_webview_window(SKY_LABEL).is_some();
    let payload = SkyNavigatePayload { section, intent };
    if let Ok(mut slot) = pending_nav().lock() {
        *slot = Some(payload.clone());
    }
    aux_window::open(app.clone(), WINDOW).await?;
    if already_open {
        if let Ok(mut slot) = pending_nav().lock() {
            *slot = None;
        }
        if let Err(e) = app.emit_to(SKY_LABEL, EVT_SKY_NAVIGATE, payload) {
            log::warn!("[sky] emit navigate failed: {e}");
        }
    }
    Ok(())
}

/// Consume any pending navigation queued while the Sky window was cold-starting.
#[tauri::command]
pub fn sky_take_pending_nav() -> Option<SkyNavigatePayload> {
    pending_nav().lock().ok().and_then(|mut slot| slot.take())
}
