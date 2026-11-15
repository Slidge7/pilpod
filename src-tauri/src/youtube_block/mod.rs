//! YouTube blocker — block a video, a whole channel, or every video whose title
//! contains a keyword, for a chosen time (1 hour … 1 week, or forever), and
//! skip matching videos whenever they play in a tab the user is not looking at.
//!
//! Flow
//!   * The user blocks a video or its channel from a tab card
//!     (`youtube_block_add_video` / `_add_channel`), or adds a title keyword on
//!     the Blocked page (`_add_keyword`), choosing a [`BlockDuration`]. PilPod
//!     stores a [`BlockRule`] and records a `blocked` history entry.
//!   * Every tab snapshot the bridge receives is checked by [`enforce`]. A tab
//!     whose video matches an active rule is skipped immediately — the player's
//!     "next", or closing the tab when "next" is unavailable or did not work —
//!     and a `skipped` history entry is recorded with the rule that matched.
//!   * **A tab that is in focus is never skipped** (see [`logic::in_focus`]:
//!     the selected tab of the browser window that has OS focus). When the user
//!     switches away, the next snapshot reports it unfocused and it is skipped.
//!   * Timed rules stop matching the moment they end; a background sweep drops
//!     them, logs `expired`, and refreshes the UI.
//!   * Channel and keyword rules use metadata the companion tags with the video
//!     it describes, and only when that video is the one in the tab's URL — see
//!     [`subject_of`].
//!
//! Layout: `logic` (URL/title rules) → `rules` (rule model, durations,
//! matching) → `store` (persisted data and its transitions) — all pure and
//! unit-tested — → this file (locking, persistence, commands, bridge hook).
//! Persistence is one small JSON file written atomically,
//! `app_data_dir()/youtube_block.json`.
//!
//! Integration points: `lib.rs` (mod decl), `app/handlers.rs` (commands),
//! `app/mod.rs` (init) and one call to [`enforce`] in `browser_bridge/ws.rs`.

#![cfg_attr(not(windows), allow(dead_code))]

pub mod logic;
pub mod rules;
pub mod store;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter, Manager, State};

use crate::browser_dto::BrowserTab;
use logic::SkipAction;
use rules::{BlockDuration, BlockRule, Subject};
use store::{ClearScope, Snapshot, StoreData};

/// Full snapshot ([`Snapshot`]) after any change.
pub const EVT_CHANGED: &str = "youtube-block://changed";

pub const ERR_NOT_A_VIDEO: &str = "not_a_youtube_video";
pub const ERR_INVALID_CHANNEL: &str = "invalid_channel";
pub const ERR_INVALID_KEYWORD: &str = "invalid_keyword";
pub const ERR_UNAVAILABLE: &str = "youtube_block_unavailable";

const FILE_NAME: &str = "youtube_block.json";
/// Per-profile guard entries kept before the table is reset.
const MAX_GUARDS: usize = 512;
/// How often timed rules that ran out are swept from the list. Matching never
/// waits for this — an expired rule stops matching at once — it only keeps
/// the stored list and the UI tidy.
const EXPIRY_SWEEP_EVERY: Duration = Duration::from_secs(30);

pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Lock, recovering the data if a previous holder panicked.
fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|p| p.into_inner())
}

// ── Store file ──────────────────────────────────────────────────────────────

fn backup_unusable(path: &Path) {
    let mut name = path
        .file_name()
        .map(|n| n.to_os_string())
        .unwrap_or_else(|| FILE_NAME.into());
    name.push(format!(".bak-{}", now_ms()));
    let dest = path.with_file_name(name);
    match std::fs::rename(path, &dest) {
        Ok(()) => log::warn!("[youtube-block] unusable store moved to {}", dest.display()),
        Err(e) => log::warn!("[youtube-block] could not back up unusable store: {e}"),
    }
}

/// Missing file ⇒ empty. Corrupt or newer-than-us ⇒ moved aside, then empty.
fn load_from(path: &Path) -> StoreData {
    let Ok(raw) = std::fs::read_to_string(path) else {
        return StoreData::default();
    };
    match serde_json::from_str::<StoreData>(&raw) {
        Ok(data) if data.version <= store::STORE_VERSION => data,
        _ => {
            backup_unusable(path);
            StoreData::default()
        }
    }
}

fn save_to(path: &Path, data: &StoreData) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("create_dir_all: {e}"))?;
    }
    let json = serde_json::to_string_pretty(data).map_err(|e| format!("serialize: {e}"))?;
    crate::atomic_file::write_durable(path, &crate::atomic_file::tmp_path(path), &json)
}

// ── Service ─────────────────────────────────────────────────────────────────

/// Retry bookkeeping for one tab that is showing a blocked video.
struct Guard {
    video_id: String,
    last: Instant,
    attempts: u32,
}

/// Managed state. `path` is `None` when no data dir was available: the blocker
/// still works for the session, it just does not persist.
pub struct YoutubeBlockState {
    data: Mutex<StoreData>,
    path: Option<PathBuf>,
    guards: Mutex<HashMap<(String, i64), Guard>>,
}

impl YoutubeBlockState {
    fn new(path: Option<PathBuf>) -> Self {
        let existed = path.as_deref().is_some_and(Path::exists);
        let mut data = path.as_deref().map(load_from).unwrap_or_default();
        // Save an upgraded file right away, so it is never migrated twice.
        let upgraded = data.migrate() && existed;
        let state = Self {
            data: Mutex::new(data),
            path,
            guards: Mutex::new(HashMap::new()),
        };
        if upgraded {
            state.persist(&lock(&state.data));
        }
        state
    }

    fn persist(&self, data: &StoreData) {
        if let Some(path) = &self.path {
            if let Err(e) = save_to(path, data) {
                log::warn!("[youtube-block] save failed: {e}");
            }
        }
    }

    /// Run `f` on the data; save when it reports a change. Returns `f`'s result.
    fn update<R>(&self, f: impl FnOnce(&mut StoreData) -> (R, bool)) -> R {
        let mut data = lock(&self.data);
        let (result, changed) = f(&mut data);
        if changed {
            self.persist(&data);
        }
        result
    }

    pub fn snapshot(&self) -> Snapshot {
        lock(&self.data).snapshot(now_ms())
    }

    /// Store `rule` (or update the duration of an existing one). Returns the
    /// stored rule and whether anything changed.
    fn block(&self, rule: BlockRule, browser_name: Option<String>) -> (BlockRule, bool) {
        self.update(|d| {
            let (rule, changed) = d.block(rule, browser_name);
            ((rule.clone(), changed), changed)
        })
    }

    /// `false` when there was no such rule.
    fn unblock(&self, rule_id: &str) -> bool {
        self.update(|d| {
            let removed = d.unblock(rule_id, now_ms());
            (removed, removed)
        })
    }

    /// Drop rules whose time is up. `true` when any was dropped.
    fn prune_expired(&self) -> bool {
        self.update(|d| {
            let changed = d.prune_expired(now_ms());
            (changed, changed)
        })
    }

    fn find_match(&self, subject: &Subject<'_>) -> Option<BlockRule> {
        lock(&self.data).find_match(subject, now_ms()).cloned()
    }

    fn record_skip(&self, rule: &BlockRule, video_id: &str, title: &str, browser_name: &str, action: SkipAction) {
        self.update(|d| {
            d.record_skip(rule, video_id, title, browser_name, action, now_ms());
            ((), true)
        });
    }

    fn clear_history(&self, scope: ClearScope) {
        self.update(|d| {
            d.clear_history(scope);
            ((), true)
        });
    }

    /// Decide whether a tab showing a blocked video should be acted on now, and
    /// how. `None` while a previous command is still settling.
    fn plan_skip(&self, browser_id: &str, tab_id: i64, video_id: &str, can_next: bool) -> Option<SkipAction> {
        let mut guards = lock(&self.guards);
        if guards.len() > MAX_GUARDS {
            guards.clear();
        }
        let now = Instant::now();
        let key = (browser_id.to_string(), tab_id);
        let attempt = match guards.get_mut(&key) {
            Some(g) if g.video_id == video_id => {
                if now.duration_since(g.last).as_millis() < logic::SKIP_COOLDOWN_MS {
                    return None;
                }
                g.attempts += 1;
                g.last = now;
                g.attempts
            }
            _ => {
                guards.insert(
                    key,
                    Guard {
                        video_id: video_id.to_string(),
                        last: now,
                        attempts: 1,
                    },
                );
                1
            }
        };
        Some(logic::choose_action(can_next, attempt))
    }

    /// The tab is no longer on a blocked video — forget its retry state.
    fn clear_guard(&self, browser_id: &str, tab_id: i64) {
        lock(&self.guards).remove(&(browser_id.to_string(), tab_id));
    }
}

/// Register state and start the expiry sweep. Never fails the app — a store
/// problem degrades to an in-memory blocker.
pub fn init(app: &mut tauri::App) {
    let path = app
        .handle()
        .path()
        .app_data_dir()
        .ok()
        .map(|dir| dir.join(FILE_NAME));
    if path.is_none() {
        log::warn!("[youtube-block] no app data dir — block list will not persist");
    }
    app.manage(YoutubeBlockState::new(path));
    spawn_expiry_sweep(app.handle().clone());
}

/// Every [`EXPIRY_SWEEP_EVERY`], drop timed rules that ran out and refresh the
/// UI. Lives for the whole process; it only takes the lock briefly.
fn spawn_expiry_sweep(app: AppHandle) {
    let spawned = std::thread::Builder::new()
        .name("youtube-block-expiry".into())
        .spawn(move || loop {
            std::thread::sleep(EXPIRY_SWEEP_EVERY);
            if let Some(state) = app.try_state::<YoutubeBlockState>() {
                if state.prune_expired() {
                    notify(&app, &state);
                }
            }
        });
    if let Err(e) = spawned {
        log::warn!("[youtube-block] expiry sweep not started: {e}");
    }
}

fn notify(app: &AppHandle, state: &YoutubeBlockState) {
    if let Err(e) = app.emit(EVT_CHANGED, state.snapshot()) {
        log::warn!("[youtube-block] emit failed: {e}");
    }
}

// ── Enforcement ─────────────────────────────────────────────────────────────

/// What a tab tells us about its video. The URL alone gives the video id.
/// Title and channel come from the companion's media metadata, which is tagged
/// with the video it describes: during YouTube's in-page navigation the URL
/// changes first, so metadata still describing the previous video is ignored
/// rather than matched against the new one. (An older companion that sends no
/// `videoId` therefore gets video rules only.)
fn subject_of<'a>(tab: &'a BrowserTab, video_id: &'a str) -> Subject<'a> {
    let meta = tab.media.as_ref().filter(|m| m.video_id == video_id);
    Subject::new(
        video_id,
        meta.map(|m| m.channel_id.as_str()),
        meta.map(|m| m.title.as_str()),
    )
}

/// Check one browser's tabs and skip every blocked video that is not in focus.
/// Called by the bridge on each `full`/`delta`. (Needs the browser bridge —
/// Windows only.)
#[cfg(windows)]
pub fn enforce(
    app: &AppHandle,
    browser_id: &str,
    browser_name: &str,
    tabs: &[BrowserTab],
    ws: &crate::browser_bridge::WsConnectionMap,
    queue: &crate::browser_tabs::BrowserCommandsQueue,
) {
    let Some(state) = app.try_state::<YoutubeBlockState>() else {
        return;
    };
    let mut changed = false;
    for tab in tabs {
        let matched = logic::video_id(&tab.url).and_then(|video_id| {
            let rule = state.find_match(&subject_of(tab, &video_id))?;
            Some((video_id, rule))
        });
        let Some((video_id, rule)) = matched else {
            state.clear_guard(browser_id, tab.tab_id);
            continue;
        };
        // The one rule that must never bend: a tab being watched is left alone.
        if logic::in_focus(tab.active, tab.window_focused) {
            continue;
        }
        let can_next = tab.media.as_ref().is_some_and(|m| m.can_next);
        let Some(action) = state.plan_skip(browser_id, tab.tab_id, &video_id, can_next) else {
            continue;
        };
        let name = match action {
            SkipAction::Next => "next",
            SkipAction::Close => "closeTab",
        };
        crate::browser_tabs::enqueue_browser_command(
            queue,
            Some(ws),
            browser_id,
            tab.tab_id as i32,
            name,
            None,
        );
        let title = tab
            .media
            .as_ref()
            .filter(|m| m.video_id.is_empty() || m.video_id == video_id)
            .map(|m| m.title.as_str())
            .filter(|t| !t.trim().is_empty())
            .unwrap_or(&tab.title);
        state.record_skip(&rule, &video_id, title, browser_name, action);
        changed = true;
    }
    if changed {
        notify(app, &state);
    }
}

/// Re-check every connected browser right now. Used after a new block so the
/// video is skipped at once instead of on the next tab change.
#[cfg(windows)]
fn enforce_everywhere(app: &AppHandle) {
    let (Some(slots), Some(queue), Some(ws)) = (
        app.try_state::<crate::browser_tabs::BrowserSlotsMap>(),
        app.try_state::<crate::browser_tabs::BrowserCommandsQueue>(),
        app.try_state::<crate::browser_bridge::WsConnectionMap>(),
    ) else {
        return;
    };
    let browsers: Vec<(String, String, Vec<BrowserTab>)> = slots
        .lock()
        .map(|m| {
            m.values()
                .map(|s| (s.browser_id.clone(), s.browser_name.clone(), s.tabs.clone()))
                .collect()
        })
        .unwrap_or_default();
    for (id, name, tabs) in browsers {
        enforce(app, &id, &name, &tabs, &ws, &queue);
    }
}

/// Store a new rule, tell the UI, and apply it to open tabs right away.
fn add_rule(app: &AppHandle, state: &YoutubeBlockState, rule: BlockRule, browser_name: Option<String>) -> BlockRule {
    let (rule, changed) = state.block(rule, browser_name);
    if changed {
        notify(app, state);
        #[cfg(windows)]
        enforce_everywhere(app);
    }
    rule
}

// ── Commands ────────────────────────────────────────────────────────────────

#[tauri::command]
pub fn youtube_block_get_state(state: State<'_, YoutubeBlockState>) -> Snapshot {
    state.snapshot()
}

/// Block the video at `url`. `title` is the tab's or player's title.
/// `duration` defaults to forever.
#[tauri::command]
pub fn youtube_block_add_video(
    app: AppHandle,
    state: State<'_, YoutubeBlockState>,
    url: String,
    title: Option<String>,
    browser_name: Option<String>,
    duration: Option<BlockDuration>,
) -> Result<BlockRule, String> {
    let video_id = logic::video_id(&url).ok_or_else(|| ERR_NOT_A_VIDEO.to_string())?;
    let rule = BlockRule::video(
        &video_id,
        title.as_deref().unwrap_or(""),
        now_ms(),
        duration.unwrap_or_default(),
    );
    Ok(add_rule(&app, &state, rule, browser_name))
}

/// Block every video of the channel `channel_id` (`UC…`). `name` is shown in
/// the list.
#[tauri::command]
pub fn youtube_block_add_channel(
    app: AppHandle,
    state: State<'_, YoutubeBlockState>,
    channel_id: String,
    name: Option<String>,
    browser_name: Option<String>,
    duration: Option<BlockDuration>,
) -> Result<BlockRule, String> {
    let rule = BlockRule::channel(
        &channel_id,
        name.as_deref().unwrap_or(""),
        now_ms(),
        duration.unwrap_or_default(),
    )
    .ok_or_else(|| ERR_INVALID_CHANNEL.to_string())?;
    Ok(add_rule(&app, &state, rule, browser_name))
}

/// Block every video whose title contains `phrase` (case-insensitive).
#[tauri::command]
pub fn youtube_block_add_keyword(
    app: AppHandle,
    state: State<'_, YoutubeBlockState>,
    phrase: String,
    duration: Option<BlockDuration>,
) -> Result<BlockRule, String> {
    let rule = BlockRule::keyword(&phrase, now_ms(), duration.unwrap_or_default())
        .ok_or_else(|| ERR_INVALID_KEYWORD.to_string())?;
    Ok(add_rule(&app, &state, rule, None))
}

/// Remove a rule by its id (`"video:…"`, `"channel:…"`, `"keyword:…"`).
#[tauri::command]
pub fn youtube_block_remove(app: AppHandle, state: State<'_, YoutubeBlockState>, rule_id: String) -> bool {
    let removed = state.unblock(&rule_id);
    if removed {
        notify(&app, &state);
    }
    removed
}

/// Clear history entries: `scope` is `"mine"`, `"skipped"` or `"all"`.
#[tauri::command]
pub fn youtube_block_clear_history(app: AppHandle, state: State<'_, YoutubeBlockState>, scope: String) {
    state.clear_history(ClearScope::parse(&scope));
    notify(&app, &state);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::browser_dto::TabMedia;

    const ID: &str = "dQw4w9WgXcQ";
    const CH: &str = "UCuAXFkgsw1L7xaCfnd5JJOw";

    fn state() -> YoutubeBlockState {
        YoutubeBlockState::new(None)
    }

    fn tab(media_video_id: &str, title: &str, channel_id: &str) -> BrowserTab {
        BrowserTab {
            url: logic::watch_url(ID),
            title: format!("{title} - YouTube"),
            media: Some(TabMedia {
                title: title.into(),
                video_id: media_video_id.into(),
                channel_id: channel_id.into(),
                ..TabMedia::default()
            }),
            ..BrowserTab::default()
        }
    }

    #[test]
    fn metadata_counts_only_for_the_video_in_the_url() {
        let t = tab(ID, "Lofi Song", CH);
        let s = subject_of(&t, ID);
        assert_eq!(s.channel_id, Some(CH));
        assert_eq!(s.title.as_deref(), Some("lofi song"));

        // Still describing the previous video (mid-navigation): ignored.
        let stale = tab("AAAAAAAAAAA", "Lofi Song", CH);
        let s = subject_of(&stale, ID);
        assert_eq!((s.channel_id, s.title), (None, None));

        // An older companion that does not tag its metadata: video rules only.
        let untagged = tab("", "Lofi Song", CH);
        assert_eq!(subject_of(&untagged, ID).channel_id, None);
    }

    #[test]
    fn rules_apply_to_open_tabs() {
        let s = state();
        let (rule, _) = s.block(BlockRule::keyword("lofi", now_ms(), BlockDuration::OneHour).unwrap(), None);
        let t = tab(ID, "Lofi Song", CH);
        assert_eq!(s.find_match(&subject_of(&t, ID)).map(|r| r.id), Some(rule.id.clone()));
        assert!(s.unblock(&rule.id));
        assert!(s.find_match(&subject_of(&t, ID)).is_none());
    }

    #[test]
    fn plan_skip_cools_down_then_escalates_to_close() {
        let s = state();
        assert_eq!(s.plan_skip("b", 1, ID, true), Some(SkipAction::Next));
        // Immediately again: still settling.
        assert_eq!(s.plan_skip("b", 1, ID, true), None);
        // A different tab is independent.
        assert_eq!(s.plan_skip("b", 2, ID, false), Some(SkipAction::Close));
        // A new video on the same tab restarts the count.
        assert_eq!(s.plan_skip("b", 1, "AAAAAAAAAAA", true), Some(SkipAction::Next));
        s.clear_guard("b", 1);
        assert_eq!(s.plan_skip("b", 1, ID, true), Some(SkipAction::Next));
    }

    #[test]
    fn persists_reloads_and_upgrades_v1_files() {
        let dir = std::env::temp_dir().join(format!("pilpod_yt_{}_{}", std::process::id(), now_ms()));
        let path = dir.join(FILE_NAME);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            &path,
            r#"{"version":1,"blocked":[{"videoId":"dQw4w9WgXcQ","title":"Song","url":"","blockedAtMs":5}],"history":[],"nextEventId":0}"#,
        )
        .unwrap();
        {
            let s = YoutubeBlockState::new(Some(path.clone()));
            assert_eq!(s.snapshot().rules.len(), 1);
            s.block(BlockRule::channel(CH, "Rick", now_ms(), BlockDuration::OneWeek).unwrap(), None);
        }
        // The upgrade was written to disk as v2.
        let raw = std::fs::read_to_string(&path).unwrap();
        assert!(raw.contains(&format!("\"version\": {}", store::STORE_VERSION)));
        let s = YoutubeBlockState::new(Some(path));
        let snap = s.snapshot();
        assert_eq!(snap.rules.len(), 2);
        assert_eq!(snap.history.len(), 1);
        let _ = std::fs::remove_dir_all(dir);
    }
}
