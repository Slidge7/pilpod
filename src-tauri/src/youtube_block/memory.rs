//! What the blocker remembers about each tab between snapshots.
//!
//! Pure — no locks, no Tauri, the clock is passed in — so every rule is
//! unit-tested below. `mod.rs` keeps one [`TabMemory`] behind a mutex and
//! consults it from [`super::enforce`].
//!
//! Per tab (keyed by browser id + tab id):
//!   * **watched** — a blocked video the user saw in a focused tab. They chose
//!     to watch it, so it is never skipped while the tab stays on that video,
//!     focused or not. Ends as soon as the tab shows another video.
//!   * **clean** — the last video the tab played that no rule blocked, with its
//!     channel. Seeds the escape Mix.
//!   * **streak** — consecutive skips of one channel's videos. At
//!     [`logic::ESCAPE_AFTER_SAME_CHANNEL`] the tab escapes instead of pressing
//!     "next" again.
//!   * **last escape** — when the tab last escaped, so a second escape soon
//!     after goes to YouTube home instead of another Mix.

use std::collections::{HashMap, HashSet};

use super::logic::{self, CleanVideo, EscapeTarget, Streak};

/// Tabs remembered before the table is reset (same bound as the retry guards).
pub const MAX_TABS: usize = 512;

type TabKey = (String, i64);

#[derive(Debug, Clone, PartialEq, Eq)]
struct Watched {
    video_id: String,
    /// When the exemption started (wall clock ms). A rule the user creates
    /// after this moment is a new decision and overrides the exemption.
    since_ms: i64,
}

#[derive(Debug, Default)]
struct TabMemo {
    watched: Option<Watched>,
    clean: Option<CleanVideo>,
    streak: Option<Streak>,
    last_escape_ms: Option<i64>,
}

impl TabMemo {
    fn is_empty(&self) -> bool {
        self.watched.is_none() && self.clean.is_none() && self.streak.is_none() && self.last_escape_ms.is_none()
    }
}

#[derive(Debug, Default)]
pub struct TabMemory {
    tabs: HashMap<TabKey, TabMemo>,
}

fn key(browser_id: &str, tab_id: i64) -> TabKey {
    (browser_id.to_string(), tab_id)
}

impl TabMemory {
    fn memo(&mut self, browser_id: &str, tab_id: i64) -> &mut TabMemo {
        let k = key(browser_id, tab_id);
        if !self.tabs.contains_key(&k) && self.tabs.len() >= MAX_TABS {
            self.tabs.clear();
        }
        self.tabs.entry(k).or_default()
    }

    fn get(&self, browser_id: &str, tab_id: i64) -> Option<&TabMemo> {
        self.tabs.get(&key(browser_id, tab_id))
    }

    #[cfg(test)]
    fn len(&self) -> usize {
        self.tabs.len()
    }

    /// Forget every tab of `browser_id` that is not in `open` (it was closed).
    /// `open` must be the browser's full tab list.
    pub fn retain_open(&mut self, browser_id: &str, open: &HashSet<i64>) {
        self.tabs.retain(|(b, t), _| b != browser_id || open.contains(t));
    }

    /// The tab now shows `video_id` (`None`: no video). A watched exemption
    /// for any other video ends here — e.g. autoplay moved on.
    pub fn observe(&mut self, browser_id: &str, tab_id: i64, video_id: Option<&str>) {
        let k = key(browser_id, tab_id);
        let Some(memo) = self.tabs.get_mut(&k) else { return };
        if memo
            .watched
            .as_ref()
            .is_some_and(|w| Some(w.video_id.as_str()) != video_id)
        {
            memo.watched = None;
            if memo.is_empty() {
                self.tabs.remove(&k);
            }
        }
    }

    /// The user is looking at blocked `video_id` in this tab: exempt it for as
    /// long as the tab stays on it. Keeps the original start time if the same
    /// video was already exempt.
    pub fn watch(&mut self, browser_id: &str, tab_id: i64, video_id: &str, now_ms: i64) {
        let memo = self.memo(browser_id, tab_id);
        if memo.watched.as_ref().is_some_and(|w| w.video_id == video_id) {
            return;
        }
        memo.watched = Some(Watched {
            video_id: video_id.to_string(),
            since_ms: now_ms,
        });
    }

    /// Whether `video_id` in this tab is exempt from skipping. `rule_blocked_at_ms`
    /// is when the matching rule was created: a rule made after the user started
    /// watching (they blocked it on purpose) wins over the exemption.
    pub fn is_watched(&self, browser_id: &str, tab_id: i64, video_id: &str, rule_blocked_at_ms: i64) -> bool {
        self.get(browser_id, tab_id)
            .and_then(|m| m.watched.as_ref())
            .is_some_and(|w| w.video_id == video_id && rule_blocked_at_ms <= w.since_ms)
    }

    /// The tab played `clean`, which no rule blocks.
    pub fn note_clean(&mut self, browser_id: &str, tab_id: i64, clean: CleanVideo) {
        let memo = self.memo(browser_id, tab_id);
        if memo.clean.as_ref() != Some(&clean) {
            memo.clean = Some(clean);
        }
    }

    /// Count a skip of `video_id` from `channel_id`. Returns where to send the
    /// tab instead of pressing "next" once the same channel has come back
    /// [`logic::ESCAPE_AFTER_SAME_CHANNEL`] times. `seed_allowed` re-checks the
    /// clean video against the current rules (they may have changed since it
    /// played); a seed that is now blocked is dropped.
    pub fn count_skip(
        &mut self,
        browser_id: &str,
        tab_id: i64,
        channel_id: &str,
        video_id: &str,
        now_ms: i64,
        seed_allowed: impl Fn(&CleanVideo) -> bool,
    ) -> Option<EscapeTarget> {
        let memo = self.memo(browser_id, tab_id);
        let streak = logic::bump_streak(memo.streak.take(), channel_id, video_id, now_ms);
        let due = streak.count >= logic::ESCAPE_AFTER_SAME_CHANNEL;
        memo.streak = Some(streak);
        if !due {
            return None;
        }
        if memo.clean.as_ref().is_some_and(|c| !seed_allowed(c)) {
            memo.clean = None;
        }
        Some(logic::choose_escape(memo.clean.as_ref(), channel_id, memo.last_escape_ms, now_ms))
    }

    /// The tab was sent away: start counting afresh and remember when.
    pub fn escaped(&mut self, browser_id: &str, tab_id: i64, now_ms: i64) {
        let memo = self.memo(browser_id, tab_id);
        memo.streak = None;
        memo.last_escape_ms = Some(now_ms);
    }

    #[cfg(test)]
    fn streak_count(&self, browser_id: &str, tab_id: i64) -> u32 {
        self.get(browser_id, tab_id)
            .and_then(|m| m.streak.as_ref())
            .map_or(0, |s| s.count)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const B: &str = "browser";
    const V1: &str = "AAAAAAAAAA1";
    const V2: &str = "AAAAAAAAAA2";
    const V3: &str = "AAAAAAAAAA3";
    const V4: &str = "AAAAAAAAAA4";
    const CLEAN: &str = "CCCCCCCCCCC";
    const CH_LOOP: &str = "UCaaaaaaaaaaaaaaaaaaaaaa";
    const CH_OK: &str = "UCbbbbbbbbbbbbbbbbbbbbbb";

    fn clean() -> CleanVideo {
        CleanVideo {
            video_id: CLEAN.into(),
            channel_id: CH_OK.into(),
            title: "Fine".into(),
        }
    }

    #[test]
    fn a_watched_video_stays_exempt_until_the_tab_moves_on() {
        let mut m = TabMemory::default();
        m.watch(B, 1, V1, 100);
        // Same video, later snapshots (the tab lost focus meanwhile).
        m.observe(B, 1, Some(V1));
        assert!(m.is_watched(B, 1, V1, 50));
        // Another tab, or another video, is not covered.
        assert!(!m.is_watched(B, 2, V1, 50));
        assert!(!m.is_watched(B, 1, V2, 50));
        // Autoplay moves on: the exemption ends, and does not come back if the
        // tab returns to V1.
        m.observe(B, 1, Some(V2));
        assert!(!m.is_watched(B, 1, V1, 50));
        m.observe(B, 1, Some(V1));
        assert!(!m.is_watched(B, 1, V1, 50));
        assert_eq!(m.len(), 0, "an empty memo is dropped");
    }

    #[test]
    fn leaving_the_video_page_ends_the_exemption() {
        let mut m = TabMemory::default();
        m.watch(B, 1, V1, 100);
        m.observe(B, 1, None);
        assert!(!m.is_watched(B, 1, V1, 50));
    }

    #[test]
    fn a_rule_made_after_watching_started_wins() {
        let mut m = TabMemory::default();
        m.watch(B, 1, V1, 100);
        m.watch(B, 1, V1, 500); // later snapshots keep the original start
        assert!(m.is_watched(B, 1, V1, 100));
        assert!(!m.is_watched(B, 1, V1, 101));
    }

    #[test]
    fn closed_tabs_are_forgotten() {
        let mut m = TabMemory::default();
        m.watch(B, 1, V1, 0);
        m.watch(B, 2, V1, 0);
        m.watch("other", 1, V1, 0);
        m.retain_open(B, &HashSet::from([2]));
        assert!(!m.is_watched(B, 1, V1, 0));
        assert!(m.is_watched(B, 2, V1, 0));
        assert!(m.is_watched("other", 1, V1, 0), "other browsers untouched");
    }

    #[test]
    fn the_table_is_capped() {
        let mut m = TabMemory::default();
        for t in 0..(MAX_TABS as i64 + 10) {
            m.watch(B, t, V1, 0);
        }
        assert!(m.len() <= MAX_TABS);
    }

    #[test]
    fn third_same_channel_skip_escapes_to_a_mix() {
        let mut m = TabMemory::default();
        m.note_clean(B, 1, clean());
        assert_eq!(m.count_skip(B, 1, CH_LOOP, V1, 0, |_| true), None);
        // A retry on the same video does not count.
        assert_eq!(m.count_skip(B, 1, CH_LOOP, V1, 1, |_| true), None);
        assert_eq!(m.count_skip(B, 1, CH_LOOP, V2, 2, |_| true), None);
        assert_eq!(
            m.count_skip(B, 1, CH_LOOP, V3, 3, |_| true),
            Some(EscapeTarget::Mix { seed: CLEAN.into() })
        );
        m.escaped(B, 1, 3);
        assert_eq!(m.streak_count(B, 1), 0, "streak resets after the jump");
    }

    #[test]
    fn a_second_loop_soon_after_goes_home() {
        let mut m = TabMemory::default();
        m.note_clean(B, 1, clean());
        for (i, v) in [V1, V2, V3].into_iter().enumerate() {
            m.count_skip(B, 1, CH_LOOP, v, i as i64, |_| true);
        }
        m.escaped(B, 1, 10);
        // The Mix lands on the same channel again.
        for (i, v) in [V4, V1].into_iter().enumerate() {
            assert_eq!(m.count_skip(B, 1, CH_LOOP, v, 20 + i as i64, |_| true), None);
        }
        assert_eq!(m.count_skip(B, 1, CH_LOOP, V2, 30, |_| true), Some(EscapeTarget::Home));
    }

    #[test]
    fn no_clean_video_or_a_now_blocked_seed_goes_home() {
        let mut m = TabMemory::default();
        for v in [V1, V2] {
            m.count_skip(B, 1, CH_LOOP, v, 0, |_| true);
        }
        assert_eq!(m.count_skip(B, 1, CH_LOOP, V3, 0, |_| true), Some(EscapeTarget::Home));

        let mut m = TabMemory::default();
        m.note_clean(B, 1, clean());
        for v in [V1, V2] {
            m.count_skip(B, 1, CH_LOOP, v, 0, |_| false);
        }
        assert_eq!(m.count_skip(B, 1, CH_LOOP, V3, 0, |_| false), Some(EscapeTarget::Home));
    }

    #[test]
    fn mixed_channels_never_escape() {
        let mut m = TabMemory::default();
        for (i, (ch, v)) in [(CH_LOOP, V1), (CH_OK, V2), (CH_LOOP, V3), (CH_OK, V4)].into_iter().enumerate() {
            assert_eq!(m.count_skip(B, 1, ch, v, i as i64, |_| true), None);
        }
    }
}
