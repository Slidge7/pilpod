//! WebSocket bridge server — protocol v2, primary (and only) data/command transport.
//!
//! Speaks the v2 contract (`/PROTOCOL.md`): `hello`→`welcome`, then `full`/`delta`
//! state sync, lossy `prog`, and immediate `cmd` push over the outbound channel.
//!
//! State strategy: the v2 wire is *additive over the existing slot model*. Deltas
//! are merged against the per-connection tab set and folded into the shared
//! `BrowserSlotsMap` via `apply_ingest`, so the detector / UI / audio code that
//! reads those maps keeps working unchanged.

use std::{
    net::SocketAddr,
    ops::ControlFlow,
    sync::Arc,
    time::{Duration, Instant},
};

use futures_util::{SinkExt, StreamExt};
use tokio::net::TcpListener;
use tokio_tungstenite::{
    accept_hdr_async,
    tungstenite::handshake::server::{ErrorResponse, Request, Response},
    tungstenite::http::StatusCode,
    tungstenite::Message,
};

use crate::browser_detector::{clear_reconnecting, emit_on_connection_change};
use crate::browser_dto::{BrowserTab, TabMedia};

use super::connections::{
    register_ws_connection, unregister_ws_connection, WsConnectionMap, WsOutbound,
    WS_OUTBOUND_CAPACITY,
};
use super::handler::{
    apply_ingest, apply_verified_handshake, BridgeContext, BridgeIngest,
};
use super::protocol::frames::{ClientMsg, ServerMsg, TabState};
use super::protocol::version::{self, negotiate};
use super::security::{action_from_str, origin_allowed, token_ok};
use super::{BROWSER_WS_PATH, BROWSER_WS_PORT};

/// Minimum interval between UI emits caused by high-frequency `prog` frames.
///
/// Every emit rebuilds the whole browsers payload (every browser, every tab,
/// plus a WASAPI session enumeration) and hands it to each open window, which
/// parses and re-renders it. At the old 100 ms that was ten times a second for
/// a seek bar that moves about a pixel a second. 200 ms halves the churn and
/// still lets a 4 Hz `timeupdate` stream through untouched; a play/pause flip
/// bypasses it entirely (see the `Prog` arm), so controls never feel late.
const PROG_EMIT_THROTTLE: Duration = Duration::from_millis(200);

/// How often `prog` frames are shown to the playlist player.
///
/// Deliberately *not* tied to [`PROG_EMIT_THROTTLE`]: track-end detection and
/// player-tab adoption were tuned against this cadence, and calming the UI
/// must not make a playlist slower to notice that its track finished.
const PROG_OBSERVE_INTERVAL: Duration = Duration::from_millis(100);

/// Fold one `prog` frame into a tab's media. Returns `true` when the frame
/// flipped the playback state — the one change in a `prog` frame the user is
/// waiting on, so the caller emits it without waiting for the throttle.
fn apply_prog(media: &mut TabMedia, ct: f64, st: u8, d: Option<f64>) -> bool {
    let next = if st == 1 { "playing" } else { "paused" };
    let flipped = media.playback_state != next;
    media.current_time = ct;
    if flipped {
        media.playback_state = next.into();
    }
    if let Some(dur) = d {
        media.duration = dur;
    }
    flipped
}

fn is_loopback(addr: SocketAddr) -> bool {
    addr.ip().is_loopback()
}

/// Convert a v2 `TabState` into the internal `BrowserTab` DTO.
fn convert_tab_state(s: TabState, browser_id: &str) -> BrowserTab {
    BrowserTab {
        tab_id: s.tab_id,
        window_id: s.window_id,
        url: s.url,
        title: s.title,
        favicon_url: s.fav_icon_url,
        tab_state: if s.active { "active".into() } else { "inactive".into() },
        active: s.active,
        window_focused: s.window_focused,
        audible: s.audible,
        muted: s.muted,
        pinned: s.pinned,
        index: s.index,
        media: s.media.map(|m| TabMedia {
            playback_state: m.playback_state,
            title: m.title,
            artist: m.artist,
            album: m.album,
            artwork_url: m.artwork_url,
            duration: m.duration,
            current_time: m.current_time,
            page_visible: true,
            user_idle_ms: 0,
            document_state: String::new(),
            tab_volume: super::volume_scale::ext_to_app_volume(m.tab_volume),
            tab_muted: m.tab_muted,
            can_seek: m.can_seek,
            can_pip: m.can_pip,
            can_next: m.can_next,
            can_prev: m.can_prev,
            in_pip: m.in_pip,
            video_id: m.video_id,
            channel_id: m.channel_id,
            channel_name: m.channel_name,
        }),
        browser_id: browser_id.to_string(),
    }
}

/// Per-connection session state held on the handler task's stack.
struct Session {
    browser_id: Option<String>,
    browser_name: String,
    /// Catalog id verified from the socket's owning process (peer-PID match).
    verified_os_id: Option<String>,
    /// Merged tab set, used to fold deltas before handing a full list to `apply_ingest`.
    tabs: Vec<BrowserTab>,
    last_rev: u64,
    last_prog_emit: Instant,
    /// Last time a `prog` frame was shown to the playlist player.
    last_prog_observe: Instant,
    /// Tab ids we've asked the extension to stream live `prog` frames for.
    subscribed: std::collections::HashSet<i64>,
}

impl Session {
    fn new() -> Self {
        Self {
            browser_id: None,
            browser_name: String::new(),
            verified_os_id: None,
            tabs: Vec::new(),
            last_rev: 0,
            last_prog_emit: Instant::now() - PROG_EMIT_THROTTLE,
            last_prog_observe: Instant::now() - PROG_OBSERVE_INTERVAL,
            subscribed: std::collections::HashSet::new(),
        }
    }

    /// PID-verified OS id first; falls back to self-reported browser name only
    /// when peer-PID lookup did not identify the socket owner.
    fn effective_os_id(&self) -> Option<String> {
        if let Some(ref verified) = self.verified_os_id {
            return Some(verified.clone());
        }
        if !self.browser_name.is_empty() {
            return Some(crate::browser_detector::browser_name_to_id(&self.browser_name));
        }
        None
    }

    fn is_dropped(&self, ctx: &BridgeContext) -> bool {
        self.effective_os_id()
            .is_some_and(|id| crate::extension_setup::is_dropped(&ctx.app, &id))
    }
}

async fn handle_connection(
    stream: tokio::net::TcpStream,
    ctx: Arc<BridgeContext>,
    ws_connections: WsConnectionMap,
) {
    // Phase 3: identify the connecting browser by its process, before the
    // handshake consumes the stream. Ground truth — beats any self-report.
    //
    // `verified_os_id_for_peer` enumerates the machine's entire TCP table via
    // `GetExtendedTcpTable`, which is a blocking syscall and not a cheap one.
    // Run it on the blocking pool: left on the async worker it stalls every
    // other bridge connection for as long as the walk takes.
    let verified_os_id = match stream.peer_addr() {
        Ok(peer) => tokio::task::spawn_blocking(move || {
            super::peer_pid::verified_os_id_for_peer(peer, super::BROWSER_WS_PORT)
        })
        .await
        .unwrap_or_default(),
        Err(_) => None,
    };
    let dropped_peer = verified_os_id
        .as_deref()
        .is_some_and(|id| crate::extension_setup::is_dropped(&ctx.app, id));
    // Origin allowlist + dropped-browser gate enforced during the upgrade
    // handshake (Phase 5 security + Drop a browser).
    //
    // The large `Err` variant is tungstenite's `ErrorResponse` — the callback
    // signature is fixed by `accept_hdr_async`, so boxing it is not an option.
    #[allow(clippy::result_large_err)]
    let origin_check = |req: &Request, resp: Response| -> Result<Response, ErrorResponse> {
        if dropped_peer {
            let err: ErrorResponse = tokio_tungstenite::tungstenite::http::Response::builder()
                .status(StatusCode::FORBIDDEN)
                .body(Some("browser dropped".to_string()))
                .expect("build error response");
            return Err(err);
        }
        let origin = req
            .headers()
            .get("origin")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        if origin_allowed(origin) {
            Ok(resp)
        } else {
            eprintln!("[browser-bridge-ws] rejected origin: {origin:?}");
            let err: ErrorResponse = tokio_tungstenite::tungstenite::http::Response::builder()
                .status(StatusCode::FORBIDDEN)
                .body(Some("origin not allowed".to_string()))
                .expect("build error response");
            Err(err)
        }
    };

    let ws = match accept_hdr_async(stream, origin_check).await {
        Ok(ws) => ws,
        Err(e) => {
            eprintln!("[browser-bridge-ws] handshake failed: {e}");
            return;
        }
    };

    let (mut write, mut read) = ws.split();
    let (out_tx, mut out_rx) = tokio::sync::mpsc::channel::<String>(WS_OUTBOUND_CAPACITY);
    let mut session = Session::new();
    session.verified_os_id = verified_os_id;

    // Server-driven keepalive: emit `ping` on the same cadence we advertise in
    // `welcome.caps.idlePingMs`, so an otherwise-silent (medialess) connection
    // keeps feeding the extension's inbound watchdog and is not torn down. The
    // client always answers with `pong`. `Delay` prevents a catch-up burst after
    // the task is starved.
    let mut ping_seq: u64 = 0;
    let mut ping_timer =
        tokio::time::interval(Duration::from_millis(version::IDLE_PING_MS.max(1)));
    ping_timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    // Skip the immediate first tick so we don't ping before `hello`/`welcome`.
    ping_timer.tick().await;

    loop {
        tokio::select! {
            _ = ping_timer.tick() => {
                // Only ping an identified (post-hello) connection.
                if session.browser_id.is_some() {
                    ping_seq += 1;
                    let frame = ServerMsg::Ping { seq: ping_seq }.to_frame();
                    if write.send(Message::Text(frame)).await.is_err() {
                        break;
                    }
                }
            }
            inbound = read.next() => {
                let Some(msg) = inbound else { break };
                let Ok(msg) = msg else { break };
                match msg {
                    Message::Text(text) => {
                        let parsed: ClientMsg = match serde_json::from_str(&text) {
                            Ok(v) => v,
                            Err(e) => {
                                eprintln!("[browser-bridge-ws] frame parse: {e}");
                                continue;
                            }
                        };
                        if handle_client_msg(parsed, &mut session, &ctx, &ws_connections, &out_tx)
                            .is_break()
                        {
                            break;
                        }
                    }
                    Message::Close(_) => break,
                    // False positive: clippy suggests folding this into a match
                    // guard, but guards cannot contain `.await`.
                    #[allow(clippy::collapsible_match)]
                    Message::Ping(p) => {
                        if write.send(Message::Pong(p)).await.is_err() {
                            break;
                        }
                    }
                    _ => {}
                }
            }
            outbound = out_rx.recv() => {
                let Some(frame) = outbound else { break };
                if write.send(Message::Text(frame)).await.is_err() {
                    break;
                }
            }
        }
    }

    teardown(session, &ctx, &ws_connections);
}

fn handle_client_msg(
    msg: ClientMsg,
    session: &mut Session,
    ctx: &Arc<BridgeContext>,
    ws_connections: &WsConnectionMap,
    out_tx: &WsOutbound,
) -> ControlFlow<()> {
    match msg {
        ClientMsg::Hello { v, browser_id, browser, ext_version, token, caps } => {
            if negotiate(v).is_err() {
                eprintln!("[browser-bridge-ws] unsupported protocol v{v}");
                return ControlFlow::Break(());
            }
            // Min-version gate (PROTOCOL.md §5.3). Fail-closed only when the client
            // reports a version that is too old; an absent version is not a hard
            // block so a first-run extension can still pair.
            if !ext_version.is_empty()
                && !version::version_at_least(&ext_version, version::MIN_EXT_VERSION)
            {
                eprintln!(
                    "[browser-bridge-ws] rejected extVersion {ext_version} (min {})",
                    version::MIN_EXT_VERSION
                );
                return ControlFlow::Break(());
            }
            if !token_ok(token.as_deref()) {
                eprintln!("[browser-bridge-ws] rejected pairing token");
                return ControlFlow::Break(());
            }
            if browser_id.is_empty() {
                return ControlFlow::Break(());
            }
            session.browser_name = browser.map(|b| b.name).unwrap_or_default();
            // Reject dropped browsers before registering or sending Welcome
            // (covers cases where peer-PID lookup failed and fell back to self-report).
            if session.is_dropped(ctx) {
                return ControlFlow::Break(());
            }
            session.browser_id = Some(browser_id.clone());

            // Surface self-report vs PID-verified conflicts (e.g. Brave saying "Chrome").
            if let Some(verified) = &session.verified_os_id {
                let reported = crate::browser_detector::browser_name_to_id(&session.browser_name);
                if reported != *verified {
                    eprintln!(
                        "[browser-bridge-ws] binding conflict: extension says {:?} ({reported}), \
                         socket owner is {verified} — using {verified}",
                        session.browser_name
                    );
                }
            } else {
                eprintln!(
                    "[browser-bridge-ws] peer-PID lookup failed for {:?} — falling back to self-report",
                    session.browser_name
                );
            }

            register_ws_connection(ws_connections, &browser_id, out_tx.clone(), caps.nav);
            clear_reconnecting(&ctx.reconnecting, &browser_id);

            // Activate here, not on the first `full`.
            //
            // `hello` is the earliest moment we know *which* browser this is,
            // and peer-PID attribution has already run at socket accept. Waiting
            // for `full` would leave the browser's row locked for an extra
            // round trip, and would strand any client that connects but has
            // nothing to report yet. It also gets the ordering right: the emit
            // below then carries the new `active` state instead of a stale one.
            apply_verified_handshake(&ctx.app, session.verified_os_id.as_deref());

            emit_on_connection_change(
                &ctx.app,
                &ctx.detected_browsers,
                &ctx.browser_slots,
                &ctx.ext_store,
                &ctx.reconnecting,
                ws_connections,
            );

            // Server-driven config replaces the v1 GET /capabilities.
            let welcome = ServerMsg::Welcome {
                v: version::PROTOCOL_VERSION,
                bridge: version::BRIDGE_VERSION.to_string(),
                session_id: browser_id,
                caps: version::default_caps(),
            };
            let _ = out_tx.try_send(welcome.to_frame());
            ControlFlow::Continue(())
        }

        ClientMsg::Full { rev, tabs } => {
            if session.is_dropped(ctx) {
                return ControlFlow::Break(());
            }
            let Some(id) = session.browser_id.clone() else { return ControlFlow::Continue(()) };
            session.tabs = tabs.into_iter().map(|t| convert_tab_state(t, &id)).collect();
            session.last_rev = rev;
            ingest_and_push(session, ctx, out_tx, false);
            reconcile_subscriptions(session, out_tx);
            ControlFlow::Continue(())
        }

        ClientMsg::Delta { rev, upsert, remove } => {
            if session.is_dropped(ctx) {
                return ControlFlow::Break(());
            }
            let Some(id) = session.browser_id.clone() else { return ControlFlow::Continue(()) };
            // Gap detection — fail closed by asking for a fresh snapshot.
            if rev != session.last_rev + 1 {
                let _ = out_tx.try_send(ServerMsg::Resync.to_frame());
                return ControlFlow::Continue(());
            }
            for tab in upsert {
                let converted = convert_tab_state(tab, &id);
                if let Some(slot) = session.tabs.iter_mut().find(|t| t.tab_id == converted.tab_id) {
                    *slot = converted;
                } else {
                    session.tabs.push(converted);
                }
            }
            if !remove.is_empty() {
                session.tabs.retain(|t| !remove.contains(&t.tab_id));
            }
            session.last_rev = rev;
            ingest_and_push(session, ctx, out_tx, false);
            reconcile_subscriptions(session, out_tx);
            ControlFlow::Continue(())
        }

        ClientMsg::Prog { id, ct, st, d } => {
            if session.is_dropped(ctx) {
                return ControlFlow::Break(());
            }
            let mut flipped = false;
            if let Some(tab) = session.tabs.iter_mut().find(|t| t.tab_id == id) {
                if let Some(media) = tab.media.as_mut() {
                    flipped = apply_prog(media, ct, st, d);
                }
            }

            // Two clocks. The UI is throttled harder than the playlist player,
            // which keeps the cadence it always had; a play/pause flip skips
            // both, so neither ever lags a state change.
            let emit_due = flipped || session.last_prog_emit.elapsed() >= PROG_EMIT_THROTTLE;
            let observe_due =
                emit_due || session.last_prog_observe.elapsed() >= PROG_OBSERVE_INTERVAL;

            if emit_due {
                let now = Instant::now();
                session.last_prog_emit = now;
                session.last_prog_observe = now;
                // Observes the playlist player itself, then ingests + emits.
                ingest_and_push(session, ctx, out_tx, true);
            } else if observe_due {
                session.last_prog_observe = Instant::now();
                observe_playlist(session, ctx);
            }
            ControlFlow::Continue(())
        }

        // pong / unsolicited keepalive — refresh liveness only.
        ClientMsg::Pong { .. } => {
            if session.is_dropped(ctx) {
                return ControlFlow::Break(());
            }
            ingest_ping(session, ctx);
            ControlFlow::Continue(())
        }

        ClientMsg::Ack { .. } => ControlFlow::Continue(()),

        // Player-tab creation result — hand off to the playlist player.
        ClientMsg::Opened { id, ok, tab_id, window_id, error } => {
            if session.is_dropped(ctx) {
                return ControlFlow::Break(());
            }
            if let Some(browser_id) = session.browser_id.as_deref() {
                crate::playlist_player::on_opened(
                    &ctx.app, browser_id, &id, ok, tab_id, window_id, error,
                );
            }
            ControlFlow::Continue(())
        }

        ClientMsg::Bye => ControlFlow::Break(()),
    }
}

/// Let the playlist player observe the merged tab set (track-end detection,
/// player-tab adoption/loss). Cheap no-op when no playlist session is active.
fn observe_playlist(session: &Session, ctx: &Arc<BridgeContext>) {
    let Some(id) = session.browser_id.as_deref() else { return };
    crate::playlist_player::observe_tabs(&ctx.app, id, &session.tabs, &ctx.ws_connections);
}

/// Fold the merged tab set into the shared slot map and push any queued commands.
fn ingest_and_push(
    session: &Session,
    ctx: &Arc<BridgeContext>,
    out_tx: &WsOutbound,
    is_prog: bool,
) {
    let Some(id) = session.browser_id.clone() else { return };

    observe_playlist(session, ctx);

    let result = apply_ingest(
        BridgeIngest {
            browser_id: id,
            browser_name: session.browser_name.clone(),
            verified_os_id: session.verified_os_id.clone(),
            is_ping: false,
            tabs: session.tabs.clone(),
        },
        ctx,
    );

    // prog updates never carry queued commands worth a round-trip.
    if is_prog {
        return;
    }

    // Skip blocked YouTube videos that autoplay in tabs the user is not
    // watching. Runs on every full/delta. A focused tab is never touched, nor a
    // blocked video the user saw in focus while its tab stays on it; tabs stuck
    // on one channel are moved to another suggestion chain (see `youtube_block`).
    crate::youtube_block::enforce(
        &ctx.app,
        session.browser_id.as_deref().unwrap_or_default(),
        &session.browser_name,
        &session.tabs,
        &ctx.ws_connections,
        &ctx.command_queue,
    );

    // Deliver any commands enqueued while the socket was down as immediate `cmd`s.
    for cmd in result.commands {
        let Some(action) = action_from_str(&cmd.action) else { continue };
        let frame = ServerMsg::Cmd {
            id: format!("q-{}", cmd.tab_id),
            tab_id: cmd.tab_id as i64,
            action,
            value: cmd.value,
        };
        let _ = out_tx.try_send(frame.to_frame());
    }
}

/// Ask the extension to stream live `prog` frames for exactly the tabs that
/// currently carry media, and stop streaming ones that no longer do.
///
/// Without this the extension keeps `prog` frames gated behind an (empty)
/// subscription set, so the desktop only ever learns `current_time` from
/// `full`/`delta` snapshots — i.e. the position looks frozen until the next
/// state change (play/pause). Sending `sub`/`unsub` keeps it ticking live.
fn reconcile_subscriptions(
    session: &mut Session,
    out_tx: &WsOutbound,
) {
    let desired: std::collections::HashSet<i64> = session
        .tabs
        .iter()
        .filter(|t| t.media.is_some())
        .map(|t| t.tab_id)
        .collect();

    // Subscribe to tabs that gained media.
    for &id in &desired {
        if session.subscribed.insert(id) {
            let _ = out_tx.try_send(ServerMsg::Sub { tab_id: id }.to_frame());
        }
    }

    // Unsubscribe from tabs that lost media or were removed.
    let stale: Vec<i64> = session
        .subscribed
        .iter()
        .filter(|id| !desired.contains(id))
        .copied()
        .collect();
    for id in stale {
        session.subscribed.remove(&id);
        let _ = out_tx.try_send(ServerMsg::Unsub { tab_id: id }.to_frame());
    }
}

/// Touch `last_seen` without changing tab content (keepalive path).
fn ingest_ping(session: &Session, ctx: &Arc<BridgeContext>) {
    let Some(id) = session.browser_id.clone() else { return };
    let _ = apply_ingest(
        BridgeIngest {
            browser_id: id,
            browser_name: session.browser_name.clone(),
            verified_os_id: session.verified_os_id.clone(),
            is_ping: true,
            tabs: Vec::new(),
        },
        ctx,
    );
}

fn teardown(session: Session, ctx: &Arc<BridgeContext>, ws_connections: &WsConnectionMap) {
    let dropped = session.is_dropped(ctx);
    if let Some(id) = session.browser_id {
        unregister_ws_connection(ws_connections, &id);
        if dropped {
            // Dropped browsers were already evicted; never mark them reconnecting.
            return;
        }
        if let Ok(mut set) = ctx.reconnecting.lock() {
            set.insert(id.clone());
        }
        if let Ok(mut map) = ctx.browser_slots.lock() {
            if let Some(slot) = map.get_mut(&id) {
                slot.last_seen = Instant::now() - Duration::from_secs(60);
            }
        }
        emit_on_connection_change(
            &ctx.app,
            &ctx.detected_browsers,
            &ctx.browser_slots,
            &ctx.ext_store,
            &ctx.reconnecting,
            ws_connections,
        );
    }
}

pub async fn run_ws_server(ctx: Arc<BridgeContext>, ws_connections: WsConnectionMap) {
    let addr = format!("127.0.0.1:{BROWSER_WS_PORT}");
    let listener = match TcpListener::bind(&addr).await {
        Ok(l) => l,
        Err(e) => {
            eprintln!("[browser-bridge-ws] could not bind {addr}: {e}");
            return;
        }
    };

    eprintln!("[browser-bridge-ws] v2 listening on ws://{addr}{BROWSER_WS_PATH}");

    loop {
        let Ok((stream, peer)) = listener.accept().await else {
            continue;
        };
        if !is_loopback(peer) {
            continue;
        }
        let ctx = Arc::clone(&ctx);
        let ws_connections = Arc::clone(&ws_connections);
        tokio::spawn(handle_connection(stream, ctx, ws_connections));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn media(state: &str) -> TabMedia {
        TabMedia {
            playback_state: state.into(),
            current_time: 10.0,
            duration: 200.0,
            ..TabMedia::default()
        }
    }

    #[test]
    fn prog_advances_position_without_reporting_a_flip() {
        let mut m = media("playing");
        assert!(!apply_prog(&mut m, 10.25, 1, None));
        assert_eq!(m.current_time, 10.25);
        assert_eq!(m.playback_state, "playing");
        assert_eq!(m.duration, 200.0, "an absent duration keeps the known one");
    }

    #[test]
    fn prog_reports_pause_and_resume_as_flips() {
        let mut m = media("playing");
        assert!(apply_prog(&mut m, 11.0, 0, None));
        assert_eq!(m.playback_state, "paused");
        assert!(!apply_prog(&mut m, 11.0, 0, None), "still paused is not a flip");
        assert!(apply_prog(&mut m, 11.1, 1, None));
        assert_eq!(m.playback_state, "playing");
    }

    #[test]
    fn prog_maps_every_non_playing_state_to_paused() {
        // `st` is binary on the wire; any other prior state collapses to the
        // one the frame names, exactly as before the throttle split.
        let mut m = media("none");
        assert!(apply_prog(&mut m, 0.0, 0, None));
        assert_eq!(m.playback_state, "paused");
    }

    #[test]
    fn prog_takes_a_new_duration_when_one_is_sent() {
        let mut m = media("playing");
        apply_prog(&mut m, 12.0, 1, Some(321.5));
        assert_eq!(m.duration, 321.5);
    }

    #[test]
    fn the_playlist_player_is_never_observed_less_often_than_the_ui_is_fed() {
        assert!(PROG_OBSERVE_INTERVAL <= PROG_EMIT_THROTTLE);
    }
}
