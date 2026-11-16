//! The blocker's persisted data and every change to it.
//!
//! Pure — no I/O, no locks, the clock is passed in — so each transition is
//! unit-tested below. `mod.rs` holds a [`StoreData`] behind a mutex, writes it
//! to disk after a change and tells the UI.
//!
//! On-disk history: v1 kept a `blocked` list of videos. v2 replaces it with
//! `rules` (video, channel, keyword — each with an optional expiry); v1 files
//! are migrated on load by [`StoreData::migrate`].

use serde::{Deserialize, Serialize};

use super::logic::{self, EscapeTarget, SkipAction};
use super::rules::{self, BlockRule, RuleKind, Subject};

pub const STORE_VERSION: u32 = 2;
/// Oldest history entries are dropped past this many.
pub const MAX_EVENTS: usize = 2000;

// ── Events (camelCase, mirrored in src/features/youtube-block/types.ts) ─────

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EventKind {
    /// The user blocked something (or changed how long it is blocked).
    Blocked,
    /// The user unblocked something.
    Unblocked,
    /// A timed block ran out.
    Expired,
    /// A blocked video was skipped automatically.
    Skipped,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SkipKind {
    Next,
    Close,
    /// The same channel kept coming back: the tab was sent to another
    /// suggestion chain (see [`EscapeTo`]) instead of pressing "next".
    Escape,
}

impl From<SkipAction> for SkipKind {
    fn from(a: SkipAction) -> Self {
        match a {
            SkipAction::Next => SkipKind::Next,
            SkipAction::Close => SkipKind::Close,
            SkipAction::Escape => SkipKind::Escape,
        }
    }
}

/// Where an `escape` sent the tab.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EscapeTo {
    /// A YouTube Mix started from a video the user played without it being blocked.
    Mix,
    /// YouTube home (nothing autoplays there).
    Home,
}

impl From<&EscapeTarget> for EscapeTo {
    fn from(t: &EscapeTarget) -> Self {
        match t {
            EscapeTarget::Mix { .. } => EscapeTo::Mix,
            EscapeTarget::Home => EscapeTo::Home,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlockEvent {
    pub id: u64,
    pub kind: EventKind,
    /// The kind of rule involved (for `skipped`: the rule that matched).
    #[serde(default)]
    pub rule_kind: RuleKind,
    /// `skipped`: the video's title. Otherwise: the rule's label.
    pub title: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub url: String,
    pub at_ms: i64,
    /// The video concerned, when there is one (video rules, every skip).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub video_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub browser_name: Option<String>,
    /// Only for `skipped`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action: Option<SkipKind>,
    /// Only for `skipped` by a channel or keyword rule: that rule's label.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// Only for `blocked`: when the block ends (`None` = forever).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at_ms: Option<i64>,
    /// Only for an `escape` skip: the channel whose suggestions the tab was
    /// moved away from (display name, or its id when the name is unknown).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub escaped_from: Option<String>,
    /// Only for an `escape` skip: where the tab was sent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub escape_to: Option<EscapeTo>,
}

impl BlockEvent {
    fn about_rule(kind: EventKind, rule: &BlockRule, at_ms: i64) -> Self {
        Self {
            id: 0,
            kind,
            rule_kind: rule.kind,
            title: rule.label.clone(),
            url: rule.url.clone(),
            at_ms,
            video_id: (rule.kind == RuleKind::Video).then(|| rule.value.clone()),
            browser_name: None,
            action: None,
            reason: None,
            expires_at_ms: None,
            escaped_from: None,
            escape_to: None,
        }
    }
}

/// Which history entries [`StoreData::clear_history`] removes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClearScope {
    /// What the user did and what ran out (blocked / unblocked / expired).
    Mine,
    /// What was skipped automatically.
    Skipped,
    All,
}

impl ClearScope {
    /// `"mine"`, `"skipped"`; anything else means all.
    pub fn parse(s: &str) -> Self {
        match s {
            "mine" => ClearScope::Mine,
            "skipped" => ClearScope::Skipped,
            _ => ClearScope::All,
        }
    }
}

// ── Store ───────────────────────────────────────────────────────────────────

/// v1 entry, read once and migrated into [`StoreData::rules`].
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyBlockedVideo {
    pub video_id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub blocked_at_ms: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoreData {
    #[serde(default)]
    pub version: u32,
    /// Newest block first.
    #[serde(default)]
    pub rules: Vec<BlockRule>,
    /// Oldest first on disk; [`StoreData::snapshot`] sends newest first.
    #[serde(default)]
    pub history: Vec<BlockEvent>,
    #[serde(default)]
    pub next_event_id: u64,
    /// v1 only — emptied by [`StoreData::migrate`], never written back.
    #[serde(default, skip_serializing)]
    blocked: Vec<LegacyBlockedVideo>,
}

/// What the UI receives (`youtube_block_get_state` and every change event).
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    /// Active rules, newest first.
    pub rules: Vec<BlockRule>,
    /// Newest event first.
    pub history: Vec<BlockEvent>,
}

impl StoreData {
    /// Bring data of any older version up to [`STORE_VERSION`]. Returns whether
    /// anything changed (so the caller can save the upgraded file).
    pub fn migrate(&mut self) -> bool {
        let legacy = std::mem::take(&mut self.blocked);
        let upgraded = self.version != STORE_VERSION || !legacy.is_empty();
        for v in legacy {
            if !logic::valid_video_id(&v.video_id) {
                continue;
            }
            let id = BlockRule::rule_id(RuleKind::Video, &v.video_id);
            if self.rules.iter().any(|r| r.id == id) {
                continue;
            }
            // v1 blocks were permanent.
            self.rules.push(BlockRule::video(
                &v.video_id,
                &v.title,
                v.blocked_at_ms,
                rules::BlockDuration::Forever,
            ));
        }
        self.version = STORE_VERSION;
        upgraded
    }

    pub fn snapshot(&self, now_ms: i64) -> Snapshot {
        Snapshot {
            rules: self.rules.iter().filter(|r| r.is_active(now_ms)).cloned().collect(),
            history: self.history.iter().rev().cloned().collect(),
        }
    }

    /// The active rule that blocks `subject`, if any.
    pub fn find_match(&self, subject: &Subject<'_>, now_ms: i64) -> Option<&BlockRule> {
        rules::find_match(&self.rules, subject, now_ms)
    }

    fn push_event(&mut self, mut event: BlockEvent) {
        event.id = self.next_event_id;
        self.next_event_id += 1;
        self.history.push(event);
        let excess = self.history.len().saturating_sub(MAX_EVENTS);
        if excess > 0 {
            self.history.drain(..excess);
        }
    }

    /// Add `rule`, or replace an existing rule for the same target — the latest
    /// choice of duration wins. Returns the stored rule and whether anything
    /// changed (re-blocking with the same permanent duration is a no-op).
    pub fn block(&mut self, rule: BlockRule, browser_name: Option<String>) -> (BlockRule, bool) {
        let now = rule.blocked_at_ms;
        if let Some(pos) = self.rules.iter().position(|r| r.id == rule.id) {
            let existing = &self.rules[pos];
            if existing.is_active(now) && existing.expires_at_ms.is_none() && rule.expires_at_ms.is_none() {
                return (existing.clone(), false);
            }
            self.rules.remove(pos);
        }
        self.rules.insert(0, rule.clone());
        let mut event = BlockEvent::about_rule(EventKind::Blocked, &rule, now);
        event.browser_name = browser_name;
        event.expires_at_ms = rule.expires_at_ms;
        self.push_event(event);
        (rule, true)
    }

    /// Remove the rule with this id. `false` when there is none.
    pub fn unblock(&mut self, rule_id: &str, now_ms: i64) -> bool {
        let Some(pos) = self.rules.iter().position(|r| r.id == rule_id) else {
            return false;
        };
        let rule = self.rules.remove(pos);
        self.push_event(BlockEvent::about_rule(EventKind::Unblocked, &rule, now_ms));
        true
    }

    /// Drop every rule whose time is up, logging each as `expired`. Returns
    /// whether any was dropped.
    pub fn prune_expired(&mut self, now_ms: i64) -> bool {
        let (active, expired): (Vec<_>, Vec<_>) =
            std::mem::take(&mut self.rules).into_iter().partition(|r| r.is_active(now_ms));
        self.rules = active;
        let changed = !expired.is_empty();
        for rule in expired {
            let at = rule.expires_at_ms.unwrap_or(now_ms);
            self.push_event(BlockEvent::about_rule(EventKind::Expired, &rule, at));
        }
        changed
    }

    /// Log that the video `video_id` (titled `title`) was skipped because of `rule`.
    pub fn record_skip(
        &mut self,
        rule: &BlockRule,
        video_id: &str,
        title: &str,
        browser_name: &str,
        action: SkipAction,
        now_ms: i64,
    ) {
        let event = Self::skip_event(rule, video_id, title, browser_name, action, now_ms);
        self.push_event(event);
    }

    /// Log that the tab showing `video_id` was moved away from `channel`'s
    /// suggestions to `target`, because `rule` matched once again.
    #[allow(clippy::too_many_arguments)]
    pub fn record_escape(
        &mut self,
        rule: &BlockRule,
        video_id: &str,
        title: &str,
        browser_name: &str,
        channel: &str,
        target: &EscapeTarget,
        now_ms: i64,
    ) {
        let mut event = Self::skip_event(rule, video_id, title, browser_name, SkipAction::Escape, now_ms);
        event.escaped_from = Some(channel.trim().to_string()).filter(|c| !c.is_empty());
        event.escape_to = Some(target.into());
        self.push_event(event);
    }

    fn skip_event(
        rule: &BlockRule,
        video_id: &str,
        title: &str,
        browser_name: &str,
        action: SkipAction,
        now_ms: i64,
    ) -> BlockEvent {
        let title = logic::clean_title(title);
        let title = if !title.is_empty() {
            title
        } else if rule.kind == RuleKind::Video {
            rule.label.clone()
        } else {
            video_id.to_string()
        };
        BlockEvent {
            id: 0,
            kind: EventKind::Skipped,
            rule_kind: rule.kind,
            title,
            url: logic::watch_url(video_id),
            at_ms: now_ms,
            video_id: Some(video_id.to_string()),
            browser_name: Some(browser_name.to_string()),
            action: Some(action.into()),
            reason: (rule.kind != RuleKind::Video).then(|| rule.label.clone()),
            expires_at_ms: None,
            escaped_from: None,
            escape_to: None,
        }
    }

    /// Remove history entries in `scope`. The rules themselves are never touched.
    pub fn clear_history(&mut self, scope: ClearScope) {
        self.history.retain(|e| {
            let is_skip = e.kind == EventKind::Skipped;
            match scope {
                ClearScope::Mine => is_skip,
                ClearScope::Skipped => !is_skip,
                ClearScope::All => false,
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::youtube_block::rules::BlockDuration;

    const VID: &str = "dQw4w9WgXcQ";
    const CH: &str = "UCuAXFkgsw1L7xaCfnd5JJOw";
    const NOW: i64 = 1_700_000_000_000;
    const HOUR: i64 = 3_600_000;

    fn video(duration: BlockDuration) -> BlockRule {
        BlockRule::video(VID, "Song - YouTube", NOW, duration)
    }

    fn store() -> StoreData {
        let mut s = StoreData::default();
        s.migrate();
        s
    }

    #[test]
    fn block_is_idempotent_for_permanent_rules() {
        let mut s = store();
        let (r, added) = s.block(video(BlockDuration::Forever), Some("Chrome".into()));
        assert!(added);
        assert_eq!(r.label, "Song");
        let (_, again) = s.block(video(BlockDuration::Forever), None);
        assert!(!again);
        let snap = s.snapshot(NOW);
        assert_eq!(snap.rules.len(), 1);
        assert_eq!(snap.history.len(), 1);
        assert_eq!(snap.history[0].kind, EventKind::Blocked);
        assert_eq!(snap.history[0].browser_name.as_deref(), Some("Chrome"));
        assert_eq!(snap.history[0].video_id.as_deref(), Some(VID));
    }

    #[test]
    fn reblocking_changes_the_duration_and_moves_to_front() {
        let mut s = store();
        s.block(video(BlockDuration::OneHour), None);
        s.block(BlockRule::keyword("lofi", NOW, BlockDuration::Forever).unwrap(), None);
        let (r, changed) = s.block(video(BlockDuration::Forever), None);
        assert!(changed);
        assert_eq!(r.expires_at_ms, None);
        assert_eq!(s.rules.len(), 2);
        assert_eq!(s.rules[0].id, r.id);
        // And from permanent back to timed.
        let (r, changed) = s.block(video(BlockDuration::OneDay), None);
        assert!(changed);
        assert_eq!(r.expires_at_ms, Some(NOW + 24 * HOUR));
        assert_eq!(s.history.last().unwrap().expires_at_ms, Some(NOW + 24 * HOUR));
    }

    #[test]
    fn expired_rules_disappear_and_are_logged() {
        let mut s = store();
        s.block(video(BlockDuration::OneHour), None);
        s.block(BlockRule::channel(CH, "Rick", NOW, BlockDuration::Forever).unwrap(), None);
        assert_eq!(s.snapshot(NOW + HOUR).rules.len(), 1, "snapshot hides expired rules");
        assert!(!s.prune_expired(NOW + HOUR - 1));
        assert!(s.prune_expired(NOW + HOUR));
        assert_eq!(s.rules.len(), 1);
        assert_eq!(s.rules[0].kind, RuleKind::Channel);
        let last = s.history.last().unwrap();
        assert_eq!((last.kind, last.at_ms), (EventKind::Expired, NOW + HOUR));
        assert!(!s.prune_expired(NOW + 10 * HOUR));
    }

    #[test]
    fn an_expired_rule_can_be_blocked_again() {
        let mut s = store();
        s.block(video(BlockDuration::OneHour), None);
        let later = BlockRule::video(VID, "Song", NOW + 2 * HOUR, BlockDuration::Forever);
        let (_, changed) = s.block(later, None);
        assert!(changed);
        assert_eq!(s.rules.len(), 1);
        assert!(s.rules[0].is_active(NOW + 100 * HOUR));
    }

    #[test]
    fn unblock_logs_and_history_is_newest_first() {
        let mut s = store();
        let (r, _) = s.block(BlockRule::keyword("Lofi", NOW, BlockDuration::Forever).unwrap(), None);
        assert!(s.unblock(&r.id, NOW + 1));
        assert!(!s.unblock(&r.id, NOW + 2));
        let snap = s.snapshot(NOW + 2);
        assert!(snap.rules.is_empty());
        assert_eq!(snap.history[0].kind, EventKind::Unblocked);
        assert_eq!(snap.history[0].rule_kind, RuleKind::Keyword);
        assert_eq!(snap.history[0].title, "Lofi");
        assert_eq!(snap.history[0].video_id, None);
        assert_eq!(snap.history[1].kind, EventKind::Blocked);
        assert!(snap.history[0].id > snap.history[1].id);
    }

    #[test]
    fn skips_record_the_video_and_why() {
        let mut s = store();
        let (rule, _) = s.block(BlockRule::channel(CH, "Rick", NOW, BlockDuration::Forever).unwrap(), None);
        s.record_skip(&rule, "AAAAAAAAAAA", "(1) Other video - YouTube", "Edge", SkipAction::Close, NOW);
        let e = s.history.last().unwrap();
        assert_eq!(e.kind, EventKind::Skipped);
        assert_eq!(e.rule_kind, RuleKind::Channel);
        assert_eq!(e.title, "Other video");
        assert_eq!(e.url, logic::watch_url("AAAAAAAAAAA"));
        assert_eq!(e.reason.as_deref(), Some("Rick"));
        assert_eq!(e.action, Some(SkipKind::Close));

        let (vrule, _) = s.block(video(BlockDuration::Forever), None);
        s.record_skip(&vrule, VID, "  ", "Edge", SkipAction::Next, NOW);
        let e = s.history.last().unwrap();
        assert_eq!((e.title.as_str(), e.reason.as_deref()), ("Song", None));
    }

    #[test]
    fn escapes_record_the_channel_and_where_the_tab_went() {
        let mut s = store();
        let (rule, _) = s.block(BlockRule::channel(CH, "Rick", NOW, BlockDuration::Forever).unwrap(), None);
        let mix = EscapeTarget::Mix { seed: "CCCCCCCCCCC".into() };
        s.record_escape(&rule, "AAAAAAAAAAA", "Again - YouTube", "Chrome", "Rick Astley", &mix, NOW);
        let e = s.history.last().unwrap();
        assert_eq!(e.kind, EventKind::Skipped);
        assert_eq!(e.action, Some(SkipKind::Escape));
        assert_eq!(e.escaped_from.as_deref(), Some("Rick Astley"));
        assert_eq!(e.escape_to, Some(EscapeTo::Mix));
        assert_eq!(e.title, "Again");

        s.record_escape(&rule, "AAAAAAAAAAA", "Again", "Chrome", " ", &EscapeTarget::Home, NOW);
        let e = s.history.last().unwrap();
        assert_eq!((e.escaped_from.as_deref(), e.escape_to), (None, Some(EscapeTo::Home)));

        // Wire format the UI reads.
        let json = serde_json::to_value(e).unwrap();
        assert_eq!(json["action"], "escape");
        assert_eq!(json["escapeTo"], "home");
        // Plain skips do not carry the escape fields.
        s.record_skip(&rule, "AAAAAAAAAAA", "Again", "Chrome", SkipAction::Next, NOW);
        let json = serde_json::to_value(s.history.last().unwrap()).unwrap();
        assert!(json.get("escapeTo").is_none() && json.get("escapedFrom").is_none());
    }

    #[test]
    fn clear_scopes_leave_the_rules_alone() {
        let mut s = store();
        let (r, _) = s.block(video(BlockDuration::OneHour), None);
        s.record_skip(&r, VID, "Song", "Chrome", SkipAction::Next, NOW);
        s.prune_expired(NOW + HOUR);
        s.block(video(BlockDuration::Forever), None);
        s.clear_history(ClearScope::Skipped);
        assert!(s.history.iter().all(|e| e.kind != EventKind::Skipped));
        assert_eq!(s.history.len(), 3);
        s.clear_history(ClearScope::Mine);
        assert!(s.history.is_empty());
        assert_eq!(s.rules.len(), 1);
        assert_eq!(ClearScope::parse("mine"), ClearScope::Mine);
        assert_eq!(ClearScope::parse("skipped"), ClearScope::Skipped);
        assert_eq!(ClearScope::parse("all"), ClearScope::All);
    }

    #[test]
    fn history_is_capped() {
        let mut s = store();
        let (r, _) = s.block(video(BlockDuration::Forever), None);
        for _ in 0..(MAX_EVENTS + 50) {
            s.record_skip(&r, VID, "Song", "Chrome", SkipAction::Next, NOW);
        }
        assert_eq!(s.history.len(), MAX_EVENTS);
    }

    #[test]
    fn migrates_v1_files() {
        let v1 = r#"{
            "version": 1,
            "blocked": [
                { "videoId": "dQw4w9WgXcQ", "title": "Song", "url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "blockedAtMs": 5 },
                { "videoId": "not-an-id", "title": "Bad", "url": "", "blockedAtMs": 6 }
            ],
            "history": [
                { "id": 0, "kind": "blocked", "videoId": "dQw4w9WgXcQ", "title": "Song",
                  "url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "atMs": 5 },
                { "id": 1, "kind": "skipped", "videoId": "dQw4w9WgXcQ", "title": "Song",
                  "url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "atMs": 7,
                  "browserName": "Chrome", "action": "next" }
            ],
            "nextEventId": 2
        }"#;
        let mut s: StoreData = serde_json::from_str(v1).unwrap();
        assert!(s.migrate());
        assert_eq!(s.version, STORE_VERSION);
        assert_eq!(s.rules.len(), 1);
        let r = &s.rules[0];
        assert_eq!((r.id.as_str(), r.label.as_str(), r.blocked_at_ms), ("video:dQw4w9WgXcQ", "Song", 5));
        assert_eq!(r.expires_at_ms, None);
        assert_eq!(s.history.len(), 2);
        assert!(s.history.iter().all(|e| e.rule_kind == RuleKind::Video));
        assert_eq!(s.history[1].action, Some(SkipKind::Next));
        assert_eq!(s.next_event_id, 2);

        // Written back as v2 without the legacy list, and stable from then on.
        let json = serde_json::to_string(&s).unwrap();
        assert!(!json.contains("\"blocked\":["));
        let mut again: StoreData = serde_json::from_str(&json).unwrap();
        assert!(!again.migrate());
        assert_eq!(again.rules, s.rules);
    }
}
