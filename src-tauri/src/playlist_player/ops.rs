//! What a caller can ask of the playlist player, re-exported as
//! `actions::player`.
//!
//! Each one follows the same steps: lock → mutate via `state.rs` transitions →
//! release → emit, and returns the state it emitted. Vault access is read-only
//! (snapshot); browser access goes through the bridge's public push helpers.

use tauri::{AppHandle, Manager};

use crate::actions::{ActionError, ActionResult};
use crate::browser_bridge::connections::ws_is_connected;
use crate::browser_bridge::protocol::frames::ServerMsg;
use crate::browser_bridge::{push_ws_frame, ws_supports_nav, WsConnectionMap};
use crate::browser_tabs::{enqueue_browser_command, BrowserCommandsQueue};
use crate::vault::state::VaultStateHandle;

use super::dto::PlayerStateDto;
use super::state::{PlaybackTarget, PlayerSession, PlayerStatus, PlayerTrack, RepeatMode, Step};
use super::{now_ms, PlayerHandle, PlayerState};

/// Which playlist to play, where and how.
#[derive(Debug, Clone)]
pub struct StartRequest {
    pub playlist_id: String,
    /// Item to play first. `None` starts at the beginning.
    pub start_item_id: Option<String>,
    pub target: PlaybackTarget,
    pub shuffle: bool,
    pub repeat: RepeatMode,
    pub auto_play: bool,
}

/// Playback modes to change. `None` leaves a mode as it is.
#[derive(Debug, Clone, Copy, Default)]
pub struct ModeChange {
    pub repeat: Option<RepeatMode>,
    pub shuffle: Option<bool>,
    pub auto_play: Option<bool>,
}

fn snapshot(player: &PlayerState) -> PlayerStateDto {
    player
        .session
        .lock()
        .ok()
        .map(|g| super::dto_of(&g))
        .unwrap_or_else(PlayerStateDto::idle)
}

/// Tell every surface, and the caller, what the player looks like now.
fn publish(app: &AppHandle, player: &PlayerState) -> PlayerStateDto {
    let dto = snapshot(player);
    super::emit(app, &dto);
    dto
}

/// Run `change` on the live session, then publish the result. A failed change
/// is published too: it may have put the session in its error state.
fn with_session(
    app: &AppHandle,
    change: impl FnOnce(&mut PlayerSession, &PlayerState) -> ActionResult<()>,
) -> ActionResult<PlayerStateDto> {
    let player = app.state::<PlayerHandle>();
    let outcome = {
        let mut guard = player.session.lock().map_err(|_| ActionError::StatePoisoned)?;
        change(guard.as_mut().ok_or(ActionError::NoSession)?, &player)
    };
    let dto = publish(app, &player);
    outcome.map(|()| dto)
}

/// Changing track needs a tab to change it in.
fn require_player_tab(session: &PlayerSession) -> ActionResult<()> {
    match (session.tab_id, session.status) {
        (Some(_), _) => Ok(()),
        (None, PlayerStatus::Opening) => Err(ActionError::PlayerOpening),
        (None, _) => Err(ActionError::PlayerNotOpen),
    }
}

/// Best effort: the session is over even if the tab stays open.
pub(super) fn close_player_tab(app: &AppHandle, browser_id: &str, tab_id: i64) {
    enqueue_browser_command(
        &app.state::<BrowserCommandsQueue>(),
        Some(&app.state::<WsConnectionMap>()),
        browser_id,
        tab_id as i32,
        "closeTab",
        None,
    );
}

pub fn state(app: &AppHandle) -> PlayerStateDto {
    snapshot(&app.state::<PlayerHandle>())
}

/// Start a playlist on the chosen target: a new player tab in a browser, or
/// PilPod's own webview window. Replaces any existing session (the old player
/// tab is left alone unless [`stop`] closed it first; an old *in-app* window is
/// always reclaimed, since PilPod owns it).
pub fn start(app: &AppHandle, request: StartRequest) -> ActionResult<PlayerStateDto> {
    let player = app.state::<PlayerHandle>();
    let ws = app.state::<WsConnectionMap>();

    if let PlaybackTarget::Browser(browser_id) = &request.target {
        if !ws_supports_nav(&ws, browser_id) {
            // Distinguish "socket down" from "old companion" for a precise UI hint.
            return Err(if ws_is_connected(&ws, browser_id) {
                ActionError::NavUnsupported
            } else {
                ActionError::BrowserNotConnected
            });
        }
    }

    // Resolve the playlist snapshot → tracks (read-only vault access).
    let data = app.state::<VaultStateHandle>().snapshot();
    let playlist = data
        .playlists
        .iter()
        .find(|p| p.id == request.playlist_id)
        .ok_or(ActionError::PlaylistNotFound)?;
    let tracks: Vec<PlayerTrack> = playlist
        .item_ids
        .iter()
        .filter_map(|id| data.media_items.iter().find(|m| &m.id == id))
        .filter(|m| m.url.starts_with("https://") || m.url.starts_with("http://"))
        .map(|m| {
            // Strip site-playlist context (YouTube `list`/`index`/radio) so the
            // tab plays ONE item — PilPod owns sequencing, not the site.
            let url = super::track_url::sanitize_track_url(&m.url);
            PlayerTrack {
                item_id: m.id.clone(),
                normalized_url: crate::vault::url::normalize_url(&url),
                url,
                expected_dur_secs: m.duration_secs,
            }
        })
        .collect();
    if tracks.is_empty() {
        return Err(ActionError::PlaylistEmpty);
    }

    let now = now_ms();
    let mut session = PlayerSession::new(
        request.playlist_id,
        request.target,
        tracks,
        request.shuffle,
        request.repeat,
        request.auto_play,
        now,
        now ^ (now << 21),
    );
    if let Some(item_id) = &request.start_item_id {
        if !session.start_at(item_id) {
            return Err(ActionError::ItemNotInPlaylist);
        }
    }

    let first_url = session
        .current_track()
        .map(|t| t.url.clone())
        .ok_or(ActionError::PlaylistEmpty)?;

    // The webview belongs to PilPod: reclaim it whenever the new session is not
    // going to reuse it.
    let previous_was_in_app = player
        .session
        .lock()
        .ok()
        .and_then(|g| g.as_ref().map(|s| s.target.is_in_app()))
        .unwrap_or(false);

    match session.target.browser_id().map(str::to_owned) {
        None => {
            // In-app: no handshake to wait for — PilPod creates the surface
            // itself, so the session is Ready the moment it starts.
            session.tab_id = Some(crate::inapp_player::INAPP_TAB_ID);
            session.window_id = Some(crate::inapp_player::INAPP_WINDOW_ID);
            session.status = PlayerStatus::Ready;
            crate::inapp_player::open(app, &first_url);
        }
        Some(browser_id) => {
            if previous_was_in_app {
                crate::inapp_player::stop(app);
            }
            // Open the player tab in a fresh browser window.
            let open_id = player.next_id("o");
            let frame = ServerMsg::Open {
                id: open_id.clone(),
                url: first_url,
                new_window: true,
            };
            if !push_ws_frame(&ws, &browser_id, &frame) {
                return Err(ActionError::BrowserNotConnected);
            }
            session.pending_open_id = Some(open_id);
        }
    }

    {
        let mut guard = player.session.lock().map_err(|_| ActionError::StatePoisoned)?;
        *guard = Some(session);
    }
    Ok(publish(app, &player))
}

/// Stop the session. `close_tab` also closes the player tab in the browser.
/// Stopping when nothing plays is fine.
pub fn stop(app: &AppHandle, close_tab: bool) -> ActionResult<PlayerStateDto> {
    let player = app.state::<PlayerHandle>();
    let stopped = {
        let mut guard = player.session.lock().map_err(|_| ActionError::StatePoisoned)?;
        guard.take()
    };
    match stopped {
        // The in-app window IS the player: stopping always tears it down, so
        // no stray webview (and no stray RAM) outlives the session.
        Some(s) if s.target.is_in_app() => crate::inapp_player::stop(app),
        Some(s) if close_tab => {
            if let (Some(browser_id), Some(tab_id)) = (s.browser_id(), s.tab_id) {
                close_player_tab(app, browser_id, tab_id);
            } else if let Ok(mut id) = player.close_when_opened.lock() {
                *id = s.pending_open_id;
            }
        }
        _ => {}
    }
    Ok(publish(app, &player))
}

pub fn next(app: &AppHandle) -> ActionResult<PlayerStateDto> {
    skip(app, PlayerSession::next_step)
}

pub fn previous(app: &AppHandle) -> ActionResult<PlayerStateDto> {
    skip(app, PlayerSession::prev_step)
}

fn skip(app: &AppHandle, step_of: fn(&PlayerSession) -> Step) -> ActionResult<PlayerStateDto> {
    with_session(app, |session, player| {
        require_player_tab(session)?;
        let step = step_of(session);
        // A manual skip out of "ended" resumes the session.
        if session.status == PlayerStatus::Ended && matches!(step, Step::To(_) | Step::Restart) {
            session.status = PlayerStatus::Ready;
        }
        super::apply_step(app, session, &app.state::<WsConnectionMap>(), player, step);
        // The one way a step fails: the browser went away.
        if session.status == PlayerStatus::Error {
            return Err(ActionError::BrowserNotConnected);
        }
        Ok(())
    })
}

/// Jump straight to a playlist item (row click in the playlist page).
pub fn play_item(app: &AppHandle, item_id: &str) -> ActionResult<PlayerStateDto> {
    with_session(app, |session, player| {
        require_player_tab(session)?;
        let pos = session.pos_of_item(item_id).ok_or(ActionError::ItemNotInPlaylist)?;
        if session.status == PlayerStatus::Ended {
            session.status = PlayerStatus::Ready;
        }
        if !super::navigate(app, session, &app.state::<WsConnectionMap>(), player, pos) {
            return Err(ActionError::BrowserNotConnected);
        }
        Ok(())
    })
}

pub fn set_modes(app: &AppHandle, change: ModeChange) -> ActionResult<PlayerStateDto> {
    with_session(app, |session, _| {
        if let Some(repeat) = change.repeat {
            session.repeat = repeat;
            // Repeat can revive an "ended" session's forward path.
            if session.status == PlayerStatus::Ended && repeat != RepeatMode::Off {
                session.status = PlayerStatus::Ready;
            }
        }
        if let Some(shuffle) = change.shuffle {
            let now = now_ms();
            session.set_shuffle(shuffle, now ^ (now >> 3) | 1);
        }
        if let Some(auto_play) = change.auto_play {
            session.auto_play = auto_play;
        }
        Ok(())
    })
}
