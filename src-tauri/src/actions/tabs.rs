//! Actions on one media source: a browser tab, or PilPod's own player.

use std::time::Duration;

use tauri::{AppHandle, Manager};

use super::{ActionError, ActionResult};
use crate::browser_bridge::connections::{ws_dropped_within, ws_is_connected};
use crate::browser_bridge::protocol::COMMAND_TTL_SECS;
use crate::browser_bridge::{volume_scale::app_to_ext_volume, WsConnectionMap, CONNECTED_WINDOW_SECS};
use crate::browser_focus_win;
use crate::browser_tabs::{enqueue_browser_command, BrowserCommandsQueue, BrowserSlotsMap};
use crate::inapp_player::{self, INAPP_BROWSER_ID};

/// Which media source to act on.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TabTarget {
    Browser { browser_id: String, tab_id: i32 },
    /// PilPod's own player window.
    InApp,
}

impl TabTarget {
    /// The UI addresses the in-app player through a synthetic browser id, so
    /// one row component can control both.
    pub fn from_ids(browser_id: String, tab_id: i32) -> ActionResult<Self> {
        match browser_id.as_str() {
            "" => Err(ActionError::BrowserRequired),
            INAPP_BROWSER_ID => Ok(Self::InApp),
            _ => Ok(Self::Browser { browser_id, tab_id }),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum TabAction {
    /// A toggle: the protocol has no separate play and pause.
    PlayPause,
    Next,
    Previous,
    /// Seconds from the start.
    Seek(f64),
    /// App scale, 0–150.
    SetVolume(f64),
    SetMuted(bool),
    Pip,
    FocusTab,
    /// Carries the window id; the in-app player has only one window.
    FocusWindow(Option<f64>),
    ReactivateTab,
    ReloadTab,
    CloseTab,
}

impl TabAction {
    /// Parse the name and number the frontend sends.
    pub fn parse(name: &str, value: Option<f64>) -> ActionResult<Self> {
        let number = || value.filter(|v| v.is_finite()).ok_or(ActionError::ValueRequired);
        Ok(match name.trim().to_ascii_lowercase().as_str() {
            "playpause" | "play_pause" | "toggle" => Self::PlayPause,
            "next" | "skipnext" => Self::Next,
            "previous" | "prev" | "skipprevious" => Self::Previous,
            "seek" => Self::Seek(number()?),
            "settabvolume" | "set_tab_volume" => Self::SetVolume(number()?),
            "mutetab" | "mute_tab" => Self::SetMuted(number()? == 1.0),
            "pip" | "pictureinpicture" | "picture_in_picture" => Self::Pip,
            "focustab" | "focus_tab" | "focus" => Self::FocusTab,
            "focuswindow" | "focus_window" => Self::FocusWindow(value),
            "reactivatetab" | "reactivate_tab" => Self::ReactivateTab,
            "reloadtab" | "reload_tab" => Self::ReloadTab,
            "closetab" | "close_tab" => Self::CloseTab,
            _ => return Err(ActionError::UnknownAction(name.to_string())),
        })
    }

    /// The protocol's name for this action.
    fn wire_name(self) -> &'static str {
        match self {
            Self::PlayPause => "playPause",
            Self::Next => "next",
            Self::Previous => "previous",
            Self::Seek(_) => "seek",
            Self::SetVolume(_) => "setTabVolume",
            Self::SetMuted(_) => "muteTab",
            Self::Pip => "pip",
            Self::FocusTab => "focusTab",
            Self::FocusWindow(_) => "focusWindow",
            Self::ReactivateTab => "reactivateTab",
            Self::ReloadTab => "reloadTab",
            Self::CloseTab => "closeTab",
        }
    }

    /// The number that travels with it, on the app's own scale.
    fn value(self) -> Option<f64> {
        match self {
            Self::Seek(v) | Self::SetVolume(v) => Some(v),
            Self::SetMuted(muted) => Some(if muted { 1.0 } else { 0.0 }),
            Self::FocusWindow(id) => id,
            _ => None,
        }
    }

    /// The same number as the extension expects it: volume reaches 600 there.
    fn extension_value(self) -> Option<f64> {
        match self {
            Self::SetVolume(v) => Some(app_to_ext_volume(v)),
            _ => self.value(),
        }
    }
}

/// How far a command got. Neither value means the page has reacted: the
/// extension acknowledges before it acts, so only a changed tab state does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Delivery {
    /// Handed to a live connection.
    Sent,
    /// Waiting for a browser that is between two connections. Dropped if it
    /// does not return within the command's lifetime.
    Queued,
}

/// Text that identifies the browser window to raise for [`TabAction::FocusTab`].
#[derive(Debug, Clone, Default)]
pub struct FocusHints {
    pub tab_title: String,
    pub browser: String,
}

/// Carry out `action` on `target`. Missing `hints` are filled in from the last
/// synced state of the tab.
pub fn control(
    app: &AppHandle,
    target: &TabTarget,
    action: TabAction,
    hints: FocusHints,
) -> ActionResult<Delivery> {
    let TabTarget::Browser { browser_id, tab_id } = target else {
        return control_in_app(app, action);
    };

    let slots = app.state::<BrowserSlotsMap>();
    let delivery = deliver(
        &app.state::<WsConnectionMap>(),
        &app.state::<BrowserCommandsQueue>(),
        &slots,
        browser_id,
        *tab_id,
        action,
    )?;
    if action == TabAction::FocusTab {
        let hints = complete_hints(hints, &slots, browser_id, *tab_id);
        browser_focus_win::spawn_raise_browser_window(hints.tab_title, hints.browser);
    }
    Ok(delivery)
}

fn control_in_app(app: &AppHandle, action: TabAction) -> ActionResult<Delivery> {
    // Sequencing belongs to the playlist engine: `player::next` / `previous`.
    if matches!(action, TabAction::Next | TabAction::Previous) {
        return Err(ActionError::ActionNotSupported);
    }
    if inapp_player::send_command(app, action.wire_name(), action.value()) {
        Ok(Delivery::Sent)
    } else {
        Err(ActionError::InAppNotRunning)
    }
}

/// Send to a connected browser, queue for one that can still collect the
/// command in time, and refuse the rest instead of losing it silently.
fn deliver(
    ws: &WsConnectionMap,
    queue: &BrowserCommandsQueue,
    slots: &BrowserSlotsMap,
    browser_id: &str,
    tab_id: i32,
    action: TabAction,
) -> ActionResult<Delivery> {
    if !ws_is_connected(ws, browser_id) && !can_collect(ws, slots, browser_id) {
        return Err(ActionError::BrowserNotConnected);
    }
    let sent = enqueue_browser_command(
        queue,
        Some(ws),
        browser_id,
        tab_id,
        action.wire_name(),
        action.extension_value(),
    );
    Ok(if sent { Delivery::Sent } else { Delivery::Queued })
}

/// Without a live socket a command still arrives in two cases: the companion
/// is on the HTTP fallback, or its socket dropped moments ago and it is
/// reconnecting. A queued command lives [`COMMAND_TTL_SECS`], so a socket that
/// has been gone for longer than that counts as disconnected.
fn can_collect(ws: &WsConnectionMap, slots: &BrowserSlotsMap, browser_id: &str) -> bool {
    let Some(last_seen) = slots
        .lock()
        .ok()
        .and_then(|map| map.get(browser_id).map(|slot| slot.last_seen))
    else {
        return false;
    };
    last_seen.elapsed() < Duration::from_secs(CONNECTED_WINDOW_SECS)
        || ws_dropped_within(ws, browser_id, Duration::from_secs(COMMAND_TTL_SECS))
}

fn complete_hints(
    mut hints: FocusHints,
    slots: &BrowserSlotsMap,
    browser_id: &str,
    tab_id: i32,
) -> FocusHints {
    if !hints.tab_title.is_empty() && !hints.browser.is_empty() {
        return hints;
    }
    let Ok(map) = slots.lock() else { return hints };
    let Some(slot) = map.get(browser_id) else { return hints };
    if hints.browser.is_empty() {
        hints.browser = slot.effective_os_id();
    }
    if hints.tab_title.is_empty() {
        if let Some(tab) = slot.tabs.iter().find(|t| t.tab_id == i64::from(tab_id)) {
            hints.tab_title = tab.title.trim().to_string();
        }
    }
    hints
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex};
    use std::time::Instant;

    use tokio::sync::mpsc;

    use super::*;
    use crate::browser_bridge::connections::{register_ws_connection, unregister_ws_connection};
    use crate::browser_bridge::new_ws_connection_map;
    use crate::browser_dto::BrowserTab;
    use crate::browser_tabs::BrowserSlot;

    struct Bench {
        ws: WsConnectionMap,
        queue: BrowserCommandsQueue,
        slots: BrowserSlotsMap,
    }

    impl Bench {
        /// One browser, "b1", last heard from `silent_for` ago.
        fn new(silent_for: Duration) -> Self {
            let slot = BrowserSlot {
                last_seen: Instant::now() - silent_for,
                browser_id: "b1".into(),
                browser_name: "Brave".into(),
                verified_os_id: Some("brave".into()),
                tabs: vec![BrowserTab {
                    tab_id: 7,
                    title: " Song - YouTube ".into(),
                    ..Default::default()
                }],
                content_hash: 0,
            };
            Self {
                ws: new_ws_connection_map(),
                queue: Arc::new(Mutex::new(HashMap::new())),
                slots: Arc::new(Mutex::new(HashMap::from([("b1".to_string(), slot)]))),
            }
        }

        fn connect(&self) -> mpsc::Receiver<String> {
            let (tx, rx) = mpsc::channel(4);
            register_ws_connection(&self.ws, "b1", tx, true);
            rx
        }

        fn deliver(&self, browser_id: &str, action: TabAction) -> ActionResult<Delivery> {
            deliver(&self.ws, &self.queue, &self.slots, browser_id, 7, action)
        }

        fn queued(&self) -> usize {
            self.queue.lock().unwrap().values().map(HashMap::len).sum()
        }
    }

    const LONG_AGO: Duration = Duration::from_secs(60);

    #[test]
    fn a_connected_browser_gets_the_command_at_once() {
        let bench = Bench::new(LONG_AGO);
        let mut rx = bench.connect();
        assert_eq!(bench.deliver("b1", TabAction::PlayPause), Ok(Delivery::Sent));
        let frame = rx.try_recv().expect("a frame was sent");
        assert!(frame.contains("playPause"), "{frame}");
        assert_eq!(bench.queued(), 0);
    }

    #[test]
    fn a_disconnected_browser_is_an_error_and_nothing_is_queued() {
        let bench = Bench::new(LONG_AGO);
        for id in ["b1", "never-seen"] {
            assert_eq!(
                bench.deliver(id, TabAction::PlayPause),
                Err(ActionError::BrowserNotConnected)
            );
        }
        assert_eq!(bench.queued(), 0);
    }

    #[test]
    fn a_browser_on_the_http_fallback_collects_from_the_queue() {
        let bench = Bench::new(Duration::ZERO);
        assert_eq!(bench.deliver("b1", TabAction::Next), Ok(Delivery::Queued));
        assert_eq!(bench.queued(), 1);
    }

    /// Teardown marks the slot stale at once, so only the drop time tells a
    /// reconnecting browser from one that is gone.
    #[test]
    fn a_command_during_a_short_drop_waits_for_the_reconnect() {
        let bench = Bench::new(LONG_AGO);
        let _rx = bench.connect();
        unregister_ws_connection(&bench.ws, "b1");
        assert_eq!(bench.deliver("b1", TabAction::PlayPause), Ok(Delivery::Queued));
        assert!(!ws_dropped_within(&bench.ws, "b1", Duration::ZERO));
    }

    #[test]
    fn volume_is_rescaled_for_the_extension_only() {
        let boosted = TabAction::SetVolume(150.0);
        assert_eq!(boosted.value(), Some(150.0));
        assert_eq!(boosted.extension_value(), Some(600.0));
        assert_eq!(TabAction::Seek(150.0).extension_value(), Some(150.0));
    }

    #[test]
    fn parse_accepts_every_name_the_ui_sends() {
        let cases = [
            ("playPause", None, TabAction::PlayPause),
            ("next", None, TabAction::Next),
            ("previous", None, TabAction::Previous),
            ("seek", Some(12.5), TabAction::Seek(12.5)),
            ("setTabVolume", Some(80.0), TabAction::SetVolume(80.0)),
            ("muteTab", Some(1.0), TabAction::SetMuted(true)),
            ("muteTab", Some(0.0), TabAction::SetMuted(false)),
            ("pip", None, TabAction::Pip),
            ("focusTab", None, TabAction::FocusTab),
            ("focusWindow", Some(3.0), TabAction::FocusWindow(Some(3.0))),
            ("reactivateTab", None, TabAction::ReactivateTab),
            ("reloadTab", None, TabAction::ReloadTab),
            ("closeTab", None, TabAction::CloseTab),
        ];
        for (name, value, expected) in cases {
            assert_eq!(TabAction::parse(name, value), Ok(expected), "{name}");
            // The wire name must be one the protocol layer can encode.
            assert!(
                crate::browser_bridge::connections::is_protocol_action(expected.wire_name()),
                "{name}"
            );
        }
    }

    #[test]
    fn parse_rejects_bad_input() {
        assert_eq!(TabAction::parse("seek", None), Err(ActionError::ValueRequired));
        assert_eq!(TabAction::parse("muteTab", Some(f64::NAN)), Err(ActionError::ValueRequired));
        assert_eq!(
            TabAction::parse("explode", None),
            Err(ActionError::UnknownAction("explode".into()))
        );
    }

    #[test]
    fn target_ids_resolve_to_a_tab_or_the_in_app_player() {
        assert_eq!(TabTarget::from_ids(INAPP_BROWSER_ID.into(), 1), Ok(TabTarget::InApp));
        assert_eq!(TabTarget::from_ids(String::new(), 1), Err(ActionError::BrowserRequired));
    }

    #[test]
    fn missing_focus_hints_come_from_the_synced_tab() {
        let bench = Bench::new(LONG_AGO);
        let filled = complete_hints(FocusHints::default(), &bench.slots, "b1", 7);
        assert_eq!((filled.tab_title.as_str(), filled.browser.as_str()), ("Song - YouTube", "brave"));

        let given = FocusHints { tab_title: "Mine".into(), browser: "Chrome".into() };
        let kept = complete_hints(given, &bench.slots, "b1", 7);
        assert_eq!((kept.tab_title.as_str(), kept.browser.as_str()), ("Mine", "Chrome"));
    }
}
