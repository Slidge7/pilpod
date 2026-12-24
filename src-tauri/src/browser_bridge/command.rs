use tauri::AppHandle;

use crate::actions::bulk::{self, BulkAction, BulkResult};
use crate::actions::tabs::{control, FocusHints, TabAction, TabTarget};

/// Control one media source from the UI. See [`crate::actions::tabs`].
#[tauri::command]
pub fn browser_media_control(
    app: AppHandle,
    browser_id: String,
    tab_id: i32,
    action: String,
    tab_title_for_focus: Option<String>,
    browser_window_hint: Option<String>,
    value: Option<f64>,
) -> Result<(), String> {
    let target = TabTarget::from_ids(browser_id, tab_id)?;
    let hints = FocusHints {
        tab_title: tab_title_for_focus.unwrap_or_default(),
        browser: browser_window_hint.unwrap_or_default(),
    };
    control(&app, &target, TabAction::parse(&action, value)?, hints)?;
    Ok(())
}

/// `"pause"`, `"mute"` or `"resetVolume"` on every media source at once,
/// PilPod's own player included. See [`crate::actions::bulk`].
#[tauri::command]
pub fn browser_media_control_all(app: AppHandle, action: String) -> Result<BulkResult, String> {
    Ok(bulk::apply(&app, BulkAction::parse(&action)?))
}
