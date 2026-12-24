//! One action on everything at once: every synced browser tab with media, and
//! PilPod's own player.

use serde::Serialize;
use tauri::{AppHandle, Manager};

use super::tabs::{self, FocusHints, TabAction, TabTarget};
use super::{ActionError, ActionResult};
use crate::browser_tabs::BrowserSlotsMap;
use crate::inapp_player;

const PLAYING: &str = "playing";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BulkAction {
    /// Only what is playing: the protocol has a toggle, so a paused tab would start.
    Pause,
    Mute,
    /// Back to 100%.
    ResetVolume,
}

impl BulkAction {
    pub fn parse(name: &str) -> ActionResult<Self> {
        Ok(match name {
            "pause" => Self::Pause,
            "mute" => Self::Mute,
            "resetVolume" => Self::ResetVolume,
            _ => return Err(ActionError::UnknownAction(name.to_string())),
        })
    }

    /// What to do to a source in `playback_state`, if anything.
    fn for_source(self, playback_state: &str) -> Option<TabAction> {
        match self {
            Self::Pause => (playback_state == PLAYING).then_some(TabAction::PlayPause),
            Self::Mute => Some(TabAction::SetMuted(true)),
            Self::ResetVolume => Some(TabAction::SetVolume(100.0)),
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BulkResult {
    /// Sources the command went out to.
    pub reached: usize,
    /// Sources that matched but could not be reached, such as the remembered
    /// tabs of a browser that is closed.
    pub unreachable: usize,
}

/// Best effort: one source that cannot be reached never stops the rest.
pub fn apply(app: &AppHandle, action: BulkAction) -> BulkResult {
    let mut plan = browser_plan(&app.state::<BrowserSlotsMap>(), action);
    let own = inapp_player::media_snapshot();
    if own.active {
        plan.extend(action.for_source(&own.playback_state).map(|a| (TabTarget::InApp, a)));
    }

    let mut result = BulkResult::default();
    for (target, action) in plan {
        match tabs::control(app, &target, action, FocusHints::default()) {
            Ok(_) => result.reached += 1,
            Err(_) => result.unreachable += 1,
        }
    }
    result
}

/// Collected before anything is sent, so the slot lock is not held while
/// commands go out.
fn browser_plan(slots: &BrowserSlotsMap, action: BulkAction) -> Vec<(TabTarget, TabAction)> {
    let Ok(map) = slots.lock() else { return Vec::new() };
    map.values()
        .flat_map(|slot| {
            slot.tabs.iter().filter_map(move |tab| {
                let action = action.for_source(&tab.media.as_ref()?.playback_state)?;
                let target = TabTarget::Browser {
                    browser_id: slot.browser_id.clone(),
                    tab_id: tab.tab_id as i32,
                };
                Some((target, action))
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex};
    use std::time::Instant;

    use super::*;
    use crate::browser_dto::{BrowserTab, TabMedia};
    use crate::browser_tabs::BrowserSlot;

    /// Tab 1 plays, tab 2 is paused, tab 3 has no media.
    fn slots() -> BrowserSlotsMap {
        let tab = |tab_id, state: Option<&str>| BrowserTab {
            tab_id,
            media: state.map(|s| {
                serde_json::from_value::<TabMedia>(serde_json::json!({ "playbackState": s }))
                    .expect("media with defaults")
            }),
            ..Default::default()
        };
        let slot = BrowserSlot {
            last_seen: Instant::now(),
            browser_id: "b1".into(),
            browser_name: "Brave".into(),
            verified_os_id: None,
            tabs: vec![tab(1, Some("playing")), tab(2, Some("paused")), tab(3, None)],
            content_hash: 0,
        };
        Arc::new(Mutex::new(HashMap::from([("b1".to_string(), slot)])))
    }

    fn plan(action: BulkAction) -> Vec<(i32, TabAction)> {
        browser_plan(&slots(), action)
            .into_iter()
            .map(|(target, action)| match target {
                TabTarget::Browser { tab_id, .. } => (tab_id, action),
                TabTarget::InApp => unreachable!("slots hold browser tabs only"),
            })
            .collect()
    }

    #[test]
    fn pause_leaves_paused_tabs_alone() {
        assert_eq!(plan(BulkAction::Pause), [(1, TabAction::PlayPause)]);
    }

    #[test]
    fn mute_and_reset_reach_every_tab_with_media() {
        let muted = TabAction::SetMuted(true);
        assert_eq!(plan(BulkAction::Mute), [(1, muted), (2, muted)]);
        let full = TabAction::SetVolume(100.0);
        assert_eq!(plan(BulkAction::ResetVolume), [(1, full), (2, full)]);
    }

    #[test]
    fn only_known_names_parse() {
        assert_eq!(BulkAction::parse("resetVolume"), Ok(BulkAction::ResetVolume));
        // Closing or skipping everything at once is deliberately not a thing.
        assert!(BulkAction::parse("closeTab").is_err());
    }
}
