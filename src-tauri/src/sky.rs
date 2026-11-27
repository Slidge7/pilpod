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
use std::sync::Arc;

use tauri::{AppHandle, Emitter, Manager, WebviewWindow, WindowEvent};

use crate::aux_window::{self, AuxWindowSpec};

/// Window label. Mirrored by `SKY_LABEL` in `src/features/sky`, and by the
/// `sky` capability.
pub const SKY_LABEL: &str = "sky";

const WINDOW: AuxWindowSpec = AuxWindowSpec {
    label: SKY_LABEL,
    title: "PilPod Sky",
    size: (1480.0, 920.0),
    min_size: (960.0, 620.0),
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
