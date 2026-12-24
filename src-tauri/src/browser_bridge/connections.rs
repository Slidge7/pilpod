//! WebSocket connection registry — the `SessionManager` that owns one live
//! session per extension profile.
//!
//! This is the "actor registry" half of the Hybrid state model: every live
//! extension connection is represented by exactly one [`Connection`] owned by a
//! single [`SessionManager`], and *all* register / lookup / push / broadcast
//! goes through that manager. The per-connection reader/writer loop still lives
//! on its own task in `ws.rs` (that task is the connection's "actor"); this type
//! is the authoritative directory those actors register themselves in.
//!
//! Outbound frames use protocol v2 (`/PROTOCOL.md`): commands are pushed as
//! `cmd` frames immediately (no draining), and a global resync request uses the
//! `resync` frame.
//!
//! ## Drop-in compatibility
//! The public surface is deliberately unchanged from the previous bare
//! `Arc<Mutex<HashMap<..>>>`: `WsConnectionMap` is still an `Arc<..>` (so the
//! existing `Arc::clone` / `tauri::State` / `.manage()` call sites keep
//! compiling verbatim), and every free function keeps its old signature and
//! simply delegates to a `SessionManager` method. Only the internals changed.

use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use tokio::sync::mpsc;

use crate::browser_tabs::BrowserMediaCommand;

use super::protocol::frames::ServerMsg;
use super::security::action_from_str;

/// Outbound JSON frames to a connected extension profile.
///
/// Bounded on purpose. Everything travelling this way is a low-rate control
/// message — `welcome`, `cmd`, `resync`, `ping`, `open`, `nav`; the
/// high-frequency `prog` traffic runs the other way, client → app. So a queue
/// that fills up is not backpressure, it is a client that has stopped reading,
/// and an unbounded channel would absorb that silently and keep growing for as
/// long as the socket stayed wedged. A bounded one surfaces it as a failed
/// send, which the callers already handle: `enqueue_browser_command` falls back
/// to the polled command queue on `false`.
pub type WsOutbound = mpsc::Sender<String>;

/// Frames buffered per connection before sends begin to fail. Generous enough
/// that no burst of user input can trip it — if this fills, the peer is gone.
pub const WS_OUTBOUND_CAPACITY: usize = 256;

/// One live extension connection, owned exclusively by the [`SessionManager`].
///
/// Kept as a struct (rather than a bare sender) so per-connection bookkeeping
/// can grow — e.g. last-seen, negotiated caps, subscribed tabs — without
/// touching the registry's public API again.
#[derive(Debug)]
struct Connection {
    /// Sink for frames destined to this profile's WebSocket writer task.
    out: WsOutbound,
    /// Negotiated on `hello`: client understands `open`/`nav` frames.
    nav: bool,
}

impl Connection {
    fn send(&self, frame: &str) -> bool {
        match self.out.try_send(frame.to_string()) {
            Ok(()) => true,
            Err(mpsc::error::TrySendError::Full(_)) => {
                log::warn!(
                    "[browser-bridge] outbound queue full ({WS_OUTBOUND_CAPACITY} frames) \
                     — peer is not reading; dropping frame"
                );
                false
            }
            // Writer task gone: normal teardown, not worth a log line.
            Err(mpsc::error::TrySendError::Closed(_)) => false,
        }
    }
}

/// Authoritative directory of live extension connections, keyed by the
/// extension `browserId` UUID. A single instance is shared (behind `Arc`) by the
/// bridge servers and every Tauri command that needs to reach a browser.
#[derive(Debug, Default)]
pub struct SessionManager {
    sessions: Mutex<HashMap<String, Connection>>,
    /// When each profile without a live session lost it. Tells a browser that is
    /// reconnecting from one that is gone.
    dropped_at: Mutex<HashMap<String, Instant>>,
}

impl SessionManager {
    fn register(&self, browser_id: &str, out: WsOutbound, nav: bool) {
        if let Ok(mut sessions) = self.sessions.lock() {
            sessions.insert(browser_id.to_string(), Connection { out, nav });
        }
        if let Ok(mut dropped) = self.dropped_at.lock() {
            dropped.remove(browser_id);
        }
    }

    /// True when the profile has a live session whose client negotiated the
    /// `nav` capability on `hello`.
    fn supports_nav(&self, browser_id: &str) -> bool {
        self.sessions
            .lock()
            .ok()
            .map(|sessions| sessions.get(browser_id).is_some_and(|c| c.nav))
            .unwrap_or(false)
    }

    fn unregister(&self, browser_id: &str) {
        self.remove(browser_id);
    }

    /// Drop the session, noting the time. Returns `true` when one existed.
    fn remove(&self, browser_id: &str) -> bool {
        let existed = self
            .sessions
            .lock()
            .ok()
            .is_some_and(|mut sessions| sessions.remove(browser_id).is_some());
        if existed {
            if let Ok(mut dropped) = self.dropped_at.lock() {
                dropped.insert(browser_id.to_string(), Instant::now());
            }
        }
        existed
    }

    fn is_connected(&self, browser_id: &str) -> bool {
        self.sessions
            .lock()
            .ok()
            .is_some_and(|sessions| sessions.contains_key(browser_id))
    }

    fn dropped_within(&self, browser_id: &str, window: Duration) -> bool {
        self.dropped_at
            .lock()
            .ok()
            .and_then(|dropped| dropped.get(browser_id).map(Instant::elapsed))
            .is_some_and(|gone_for| gone_for < window)
    }

    /// Send one already-serialized frame to a specific profile. Returns false
    /// when the browser has no live session (or its writer task has gone away).
    fn send_to(&self, browser_id: &str, frame: &str) -> bool {
        if let Ok(sessions) = self.sessions.lock() {
            if let Some(conn) = sessions.get(browser_id) {
                return conn.send(frame);
            }
        }
        false
    }

    fn connected_ids(&self) -> HashSet<String> {
        self.sessions
            .lock()
            .ok()
            .map(|sessions| sessions.keys().cloned().collect())
            .unwrap_or_default()
    }

    /// Send the same frame to every live session (best effort).
    fn broadcast(&self, frame: &str) {
        if let Ok(sessions) = self.sessions.lock() {
            for conn in sessions.values() {
                let _ = conn.send(frame);
            }
        }
    }

    /// Forcibly drop a live session (dev-lab: simulate a WS drop).
    ///
    /// Removing the [`Connection`] drops its outbound sender; the writer task's
    /// `out_rx.recv()` then yields `None`, the select loop breaks, and normal
    /// teardown (reconnecting flag, slot staleness, UI emit) runs in `ws.rs`.
    /// Returns `true` when a session existed.
    fn kill(&self, browser_id: &str) -> bool {
        self.remove(browser_id)
    }
}

/// Shared handle type. Still an `Arc<..>` so existing `Arc::clone`, `.manage`,
/// and `State<'_, WsConnectionMap>` call sites are unaffected.
pub type WsConnectionMap = Arc<SessionManager>;

pub fn new_ws_connection_map() -> WsConnectionMap {
    Arc::new(SessionManager::default())
}

pub fn register_ws_connection(
    map: &WsConnectionMap,
    browser_id: &str,
    tx: WsOutbound,
    nav: bool,
) {
    map.register(browser_id, tx, nav);
}

/// True when `browser_id` has a live session that negotiated `open`/`nav`.
pub fn ws_supports_nav(map: &WsConnectionMap, browser_id: &str) -> bool {
    map.supports_nav(browser_id)
}

/// Push one typed frame to a specific profile. Returns false when the browser
/// has no live socket. Used by the playlist player for `open`/`nav`, which have
/// no queued-command fallback (a stale open/nav is worse than a failed one).
pub fn push_ws_frame(map: &WsConnectionMap, browser_id: &str, frame: &ServerMsg) -> bool {
    map.send_to(browser_id, &frame.to_frame())
}

pub fn unregister_ws_connection(map: &WsConnectionMap, browser_id: &str) {
    map.unregister(browser_id);
}

/// Dev-lab: forcibly close a live WS session. Returns `true` if one existed.
pub fn kill_ws_connection(map: &WsConnectionMap, browser_id: &str) -> bool {
    map.kill(browser_id)
}

/// Push a single control as an immediate v2 `cmd` frame. Returns false when the
/// browser has no live socket (caller may then fall back to the command queue).
pub fn push_ws_command(
    map: &WsConnectionMap,
    browser_id: &str,
    cmd: &BrowserMediaCommand,
) -> bool {
    let Some(action) = action_from_str(&cmd.action) else {
        return false;
    };
    let frame = ServerMsg::Cmd {
        id: format!("c-{}", cmd.tab_id),
        tab_id: cmd.tab_id as i64,
        action,
        value: cmd.value,
    }
    .to_frame();
    map.send_to(browser_id, &frame)
}

/// True when `browser_id` has a live session right now.
pub fn ws_is_connected(map: &WsConnectionMap, browser_id: &str) -> bool {
    map.is_connected(browser_id)
}

/// True when `browser_id` lost its session less than `window` ago and has not
/// reconnected yet.
pub fn ws_dropped_within(map: &WsConnectionMap, browser_id: &str, window: Duration) -> bool {
    map.dropped_within(browser_id, window)
}

/// True when the protocol can encode this action name.
#[cfg(test)]
pub fn is_protocol_action(action: &str) -> bool {
    action_from_str(action).is_some()
}

/// Profile UUIDs with a live WebSocket connection.
pub fn ws_connected_ids(map: &WsConnectionMap) -> HashSet<String> {
    map.connected_ids()
}

/// Ask every connected browser to re-send a full snapshot (v2 `resync`).
pub fn push_ws_sync_all(map: &WsConnectionMap) {
    map.broadcast(&ServerMsg::Resync.to_frame());
}
