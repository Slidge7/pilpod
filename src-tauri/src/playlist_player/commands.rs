//! Tauri commands for the playlist player: wire values in, typed calls to
//! [`crate::actions::player`], error codes out.

use tauri::AppHandle;

use crate::actions::player::{self, ModeChange, StartRequest};
use crate::actions::{ActionError, ActionResult};

use super::dto::PlayerStateDto;
use super::state::{PlaybackTarget, RepeatMode};

/// Resolve the requested playback target. Absent/unknown ⇒ browser (the
/// original behaviour), so old callers keep working unchanged.
fn resolve_target(target: Option<&str>, browser_id: Option<String>) -> ActionResult<PlaybackTarget> {
    match target.map(str::trim) {
        Some("inApp") | Some("inapp") | Some("app") => Ok(PlaybackTarget::InApp),
        _ => browser_id
            .filter(|b| !b.trim().is_empty())
            .map(PlaybackTarget::Browser)
            .ok_or(ActionError::NoBrowserPicked),
    }
}

#[cfg(test)]
mod target_tests {
    use super::*;

    #[test]
    fn in_app_needs_no_browser() {
        assert_eq!(resolve_target(Some("inApp"), None), Ok(PlaybackTarget::InApp));
        assert_eq!(resolve_target(Some(" inapp "), None), Ok(PlaybackTarget::InApp));
    }

    #[test]
    fn browser_target_requires_a_browser_id() {
        assert_eq!(
            resolve_target(Some("browser"), Some("b_1".into())),
            Ok(PlaybackTarget::Browser("b_1".into()))
        );
        assert_eq!(
            resolve_target(Some("browser"), Some("  ".into())),
            Err(ActionError::NoBrowserPicked)
        );
        assert_eq!(
            resolve_target(Some("browser"), None),
            Err(ActionError::NoBrowserPicked)
        );
    }

    #[test]
    fn absent_target_keeps_the_original_browser_behaviour() {
        assert_eq!(
            resolve_target(None, Some("b_2".into())),
            Ok(PlaybackTarget::Browser("b_2".into()))
        );
    }
}

#[tauri::command]
pub fn player_get_state(app: AppHandle) -> PlayerStateDto {
    player::state(&app)
}

/// Start `playlist_id` in a new player tab in `browser_id`, or in PilPod's own
/// webview window (`target: "inApp"`), from `start_item_id` or the beginning.
#[tauri::command]
pub fn player_start(
    app: AppHandle,
    playlist_id: String,
    start_item_id: Option<String>,
    target: Option<String>,
    browser_id: Option<String>,
    shuffle: Option<bool>,
    repeat: Option<String>,
    auto_play: Option<bool>,
) -> Result<(), String> {
    let request = StartRequest {
        playlist_id,
        start_item_id,
        target: resolve_target(target.as_deref(), browser_id)?,
        shuffle: shuffle.unwrap_or(false),
        repeat: repeat.as_deref().and_then(RepeatMode::parse).unwrap_or(RepeatMode::Off),
        auto_play: auto_play.unwrap_or(true),
    };
    player::start(&app, request)?;
    Ok(())
}

#[tauri::command]
pub fn player_stop(app: AppHandle, close_tab: bool) -> Result<(), String> {
    player::stop(&app, close_tab)?;
    Ok(())
}

#[tauri::command]
pub fn player_next(app: AppHandle) -> Result<(), String> {
    player::next(&app)?;
    Ok(())
}

#[tauri::command]
pub fn player_prev(app: AppHandle) -> Result<(), String> {
    player::previous(&app)?;
    Ok(())
}

#[tauri::command]
pub fn player_play_item(app: AppHandle, item_id: String) -> Result<(), String> {
    player::play_item(&app, &item_id)?;
    Ok(())
}

/// Update repeat / shuffle / auto-play. Absent fields stay unchanged.
#[tauri::command]
pub fn player_set_modes(
    app: AppHandle,
    repeat: Option<String>,
    shuffle: Option<bool>,
    auto_play: Option<bool>,
) -> Result<(), String> {
    let change = ModeChange {
        repeat: repeat.as_deref().and_then(RepeatMode::parse),
        shuffle,
        auto_play,
    };
    player::set_modes(&app, change)?;
    Ok(())
}
