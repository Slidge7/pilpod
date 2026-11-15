//! Block rules — what can be blocked, for how long, and which rule (if any) a
//! playing video falls under.
//!
//! Pure: no I/O, no Tauri, no clock (every time-dependent call takes `now_ms`),
//! so all of it is unit-tested below.
//!
//! A rule targets one of three things:
//!   * **video**   — one video, by its 11-character id;
//!   * **channel** — every video of a channel, by its `UC…` id;
//!   * **keyword** — every video whose title contains a word or phrase
//!     (case-insensitive, whitespace-insensitive substring).
//!
//! Every rule has an optional expiry chosen from [`BlockDuration`]; a rule
//! past its expiry simply stops matching (the store prunes it separately).
//! Adding a kind means one enum variant, one constructor and one arm in
//! [`BlockRule::matches`].

use serde::{Deserialize, Serialize};

use super::logic;

// ── Kinds ───────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RuleKind {
    /// Default so v1 data (videos only) deserializes without the field.
    #[default]
    Video,
    Channel,
    Keyword,
}

impl RuleKind {
    /// Most specific first: when several rules match a video, the earliest kind
    /// here is the one reported as the reason for the skip.
    pub const PRECEDENCE: [RuleKind; 3] = [RuleKind::Video, RuleKind::Channel, RuleKind::Keyword];

    pub fn as_str(self) -> &'static str {
        match self {
            RuleKind::Video => "video",
            RuleKind::Channel => "channel",
            RuleKind::Keyword => "keyword",
        }
    }
}

// ── Durations ───────────────────────────────────────────────────────────────

/// How long a block lasts. Wire values (`"1h"` … `"forever"`) are mirrored in
/// `src/features/youtube-block/lib/durations.ts`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum BlockDuration {
    #[serde(rename = "1h")]
    OneHour,
    #[serde(rename = "3h")]
    ThreeHours,
    #[serde(rename = "12h")]
    TwelveHours,
    #[serde(rename = "1d")]
    OneDay,
    #[serde(rename = "1w")]
    OneWeek,
    #[default]
    #[serde(rename = "forever")]
    Forever,
}

impl BlockDuration {
    const HOUR_MS: i64 = 60 * 60 * 1000;

    /// Length in milliseconds; `None` for [`BlockDuration::Forever`].
    pub fn as_millis(self) -> Option<i64> {
        let hours = match self {
            BlockDuration::OneHour => 1,
            BlockDuration::ThreeHours => 3,
            BlockDuration::TwelveHours => 12,
            BlockDuration::OneDay => 24,
            BlockDuration::OneWeek => 24 * 7,
            BlockDuration::Forever => return None,
        };
        Some(hours * Self::HOUR_MS)
    }

    /// When a block made at `now_ms` ends; `None` = never.
    pub fn expires_at(self, now_ms: i64) -> Option<i64> {
        self.as_millis().map(|d| now_ms.saturating_add(d))
    }
}

// ── Rule ────────────────────────────────────────────────────────────────────

/// One block rule (serde camelCase, mirrored in
/// `src/features/youtube-block/types.ts`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlockRule {
    /// `"<kind>:<value>"` — stable, unique, and what unblocking takes.
    pub id: String,
    pub kind: RuleKind,
    /// What is matched: video id, channel id, or the normalized keyword.
    pub value: String,
    /// What is shown: video title, channel name, or the keyword as typed.
    pub label: String,
    /// Video or channel page; empty for keywords.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub url: String,
    pub blocked_at_ms: i64,
    /// `None` = blocked until the user unblocks it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at_ms: Option<i64>,
}

impl BlockRule {
    pub fn rule_id(kind: RuleKind, value: &str) -> String {
        format!("{}:{value}", kind.as_str())
    }

    fn new(
        kind: RuleKind,
        value: String,
        label: String,
        url: String,
        now_ms: i64,
        duration: BlockDuration,
    ) -> Self {
        Self {
            id: Self::rule_id(kind, &value),
            kind,
            value,
            label,
            url,
            blocked_at_ms: now_ms,
            expires_at_ms: duration.expires_at(now_ms),
        }
    }

    /// Block one video. `video_id` must already be a valid id (it comes from
    /// [`logic::video_id`]); an empty title falls back to the id.
    pub fn video(video_id: &str, title: &str, now_ms: i64, duration: BlockDuration) -> Self {
        let title = logic::clean_title(title);
        let label = if title.is_empty() { video_id.to_string() } else { title };
        Self::new(
            RuleKind::Video,
            video_id.to_string(),
            label,
            logic::watch_url(video_id),
            now_ms,
            duration,
        )
    }

    /// Block a channel. `None` when `channel_id` is not a channel id.
    pub fn channel(channel_id: &str, name: &str, now_ms: i64, duration: BlockDuration) -> Option<Self> {
        let channel_id = channel_id.trim();
        if !logic::valid_channel_id(channel_id) {
            return None;
        }
        let name = logic::display_phrase(name);
        let label = if name.is_empty() { channel_id.to_string() } else { name };
        Some(Self::new(
            RuleKind::Channel,
            channel_id.to_string(),
            label,
            logic::channel_url(channel_id),
            now_ms,
            duration,
        ))
    }

    /// Block every title containing `phrase`. `None` when the phrase is blank
    /// or longer than [`logic::MAX_PHRASE_CHARS`].
    pub fn keyword(phrase: &str, now_ms: i64, duration: BlockDuration) -> Option<Self> {
        let value = logic::normalize_phrase(phrase);
        if value.is_empty() || value.chars().count() > logic::MAX_PHRASE_CHARS {
            return None;
        }
        Some(Self::new(
            RuleKind::Keyword,
            value,
            logic::display_phrase(phrase),
            String::new(),
            now_ms,
            duration,
        ))
    }

    /// Still in force at `now_ms`.
    pub fn is_active(&self, now_ms: i64) -> bool {
        self.expires_at_ms.is_none_or(|end| now_ms < end)
    }

    /// Whether this rule covers `subject` (ignores expiry).
    pub fn matches(&self, subject: &Subject<'_>) -> bool {
        match self.kind {
            RuleKind::Video => self.value == subject.video_id,
            RuleKind::Channel => subject.channel_id == Some(self.value.as_str()),
            RuleKind::Keyword => subject
                .title
                .as_deref()
                .is_some_and(|title| title.contains(self.value.as_str())),
        }
    }
}

// ── Matching ────────────────────────────────────────────────────────────────

/// What is known about the video playing in a tab. `channel_id` and `title`
/// are `None` when unknown — or untrusted (see `youtube_block::subject_of`).
#[derive(Debug, Clone)]
pub struct Subject<'a> {
    pub video_id: &'a str,
    pub channel_id: Option<&'a str>,
    /// Already normalized ([`logic::normalize_phrase`]), so each keyword rule
    /// is a plain substring test.
    pub title: Option<String>,
}

impl<'a> Subject<'a> {
    pub fn new(video_id: &'a str, channel_id: Option<&'a str>, title: Option<&str>) -> Self {
        Self {
            video_id,
            channel_id: channel_id.map(str::trim).filter(|c| !c.is_empty()),
            title: title
                .map(|t| logic::normalize_phrase(&logic::clean_title(t)))
                .filter(|t| !t.is_empty()),
        }
    }
}

/// The active rule that blocks `subject`, most specific kind first.
pub fn find_match<'r>(rules: &'r [BlockRule], subject: &Subject<'_>, now_ms: i64) -> Option<&'r BlockRule> {
    RuleKind::PRECEDENCE.iter().find_map(|&kind| {
        rules
            .iter()
            .find(|r| r.kind == kind && r.is_active(now_ms) && r.matches(subject))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const VID: &str = "dQw4w9WgXcQ";
    const CH: &str = "UCuAXFkgsw1L7xaCfnd5JJOw";
    const NOW: i64 = 1_000_000;

    fn subject<'a>(channel: Option<&'a str>, title: Option<&str>) -> Subject<'a> {
        Subject::new(VID, channel, title)
    }

    #[test]
    fn durations_have_the_right_length() {
        let h = 3_600_000;
        assert_eq!(BlockDuration::OneHour.expires_at(NOW), Some(NOW + h));
        assert_eq!(BlockDuration::ThreeHours.expires_at(NOW), Some(NOW + 3 * h));
        assert_eq!(BlockDuration::TwelveHours.expires_at(NOW), Some(NOW + 12 * h));
        assert_eq!(BlockDuration::OneDay.expires_at(NOW), Some(NOW + 24 * h));
        assert_eq!(BlockDuration::OneWeek.expires_at(NOW), Some(NOW + 168 * h));
        assert_eq!(BlockDuration::Forever.expires_at(NOW), None);
        assert_eq!(BlockDuration::default(), BlockDuration::Forever);
    }

    #[test]
    fn durations_use_the_wire_names() {
        for (d, wire) in [
            (BlockDuration::OneHour, "\"1h\""),
            (BlockDuration::ThreeHours, "\"3h\""),
            (BlockDuration::TwelveHours, "\"12h\""),
            (BlockDuration::OneDay, "\"1d\""),
            (BlockDuration::OneWeek, "\"1w\""),
            (BlockDuration::Forever, "\"forever\""),
        ] {
            assert_eq!(serde_json::to_string(&d).unwrap(), wire);
            assert_eq!(serde_json::from_str::<BlockDuration>(wire).unwrap(), d);
        }
        assert!(serde_json::from_str::<BlockDuration>("\"2h\"").is_err());
    }

    #[test]
    fn rules_expire_exactly_at_their_end() {
        let r = BlockRule::video(VID, "Song", NOW, BlockDuration::OneHour);
        let end = r.expires_at_ms.unwrap();
        assert!(r.is_active(end - 1));
        assert!(!r.is_active(end));
        assert!(BlockRule::video(VID, "Song", NOW, BlockDuration::Forever).is_active(i64::MAX));
    }

    #[test]
    fn constructors_build_ids_labels_and_urls() {
        let v = BlockRule::video(VID, "(2) Song - YouTube", NOW, BlockDuration::Forever);
        assert_eq!((v.id.as_str(), v.label.as_str()), ("video:dQw4w9WgXcQ", "Song"));
        assert_eq!(v.url, logic::watch_url(VID));
        assert_eq!(BlockRule::video(VID, " ", NOW, BlockDuration::Forever).label, VID);

        let c = BlockRule::channel(CH, "  Rick   Astley ", NOW, BlockDuration::OneDay).unwrap();
        assert_eq!((c.id.as_str(), c.label.as_str()), ("channel:UCuAXFkgsw1L7xaCfnd5JJOw", "Rick Astley"));
        assert_eq!(c.url, logic::channel_url(CH));
        assert_eq!(BlockRule::channel(CH, "", NOW, BlockDuration::OneDay).unwrap().label, CH);
        assert!(BlockRule::channel("@rick", "Rick", NOW, BlockDuration::OneDay).is_none());

        let k = BlockRule::keyword("  Lo-Fi   Beats ", NOW, BlockDuration::Forever).unwrap();
        assert_eq!((k.id.as_str(), k.value.as_str(), k.label.as_str()), ("keyword:lo-fi beats", "lo-fi beats", "Lo-Fi Beats"));
        assert!(k.url.is_empty());
        assert!(BlockRule::keyword(" \t ", NOW, BlockDuration::Forever).is_none());
        assert!(BlockRule::keyword(&"x".repeat(logic::MAX_PHRASE_CHARS + 1), NOW, BlockDuration::Forever).is_none());
        assert!(BlockRule::keyword(&"é".repeat(logic::MAX_PHRASE_CHARS), NOW, BlockDuration::Forever).is_some());
    }

    #[test]
    fn keywords_match_titles_case_and_space_insensitively() {
        let k = BlockRule::keyword("lofi  beats", NOW, BlockDuration::Forever).unwrap();
        assert!(k.matches(&subject(None, Some("(3) Chill LOFI Beats to study - YouTube"))));
        assert!(k.matches(&subject(None, Some("best lofi\u{a0}beats"))));
        assert!(!k.matches(&subject(None, Some("lofi hip hop"))));
        assert!(!k.matches(&subject(None, None)));
        // Non-Latin scripts work the same way.
        let ar = BlockRule::keyword("أغنية", NOW, BlockDuration::Forever).unwrap();
        assert!(ar.matches(&subject(None, Some("أفضل أغنية 2026"))));
    }

    #[test]
    fn channels_match_by_id_only() {
        let c = BlockRule::channel(CH, "Rick", NOW, BlockDuration::Forever).unwrap();
        assert!(c.matches(&subject(Some(CH), None)));
        assert!(!c.matches(&subject(Some("UCaaaaaaaaaaaaaaaaaaaaaa"), Some("Rick"))));
        assert!(!c.matches(&subject(None, Some("Rick"))));
        assert!(!c.matches(&subject(Some(""), None)));
    }

    #[test]
    fn find_match_prefers_the_most_specific_active_rule() {
        let keyword = BlockRule::keyword("song", NOW, BlockDuration::Forever).unwrap();
        let channel = BlockRule::channel(CH, "Rick", NOW, BlockDuration::Forever).unwrap();
        let video = BlockRule::video(VID, "Song", NOW, BlockDuration::OneHour);
        let rules = vec![keyword.clone(), channel.clone(), video.clone()];
        let s = subject(Some(CH), Some("Song"));

        assert_eq!(find_match(&rules, &s, NOW).map(|r| r.kind), Some(RuleKind::Video));
        // Once the video block has expired, the channel rule is next.
        let later = video.expires_at_ms.unwrap();
        assert_eq!(find_match(&rules, &s, later).map(|r| r.kind), Some(RuleKind::Channel));
        // Without channel information only the keyword can match.
        assert_eq!(
            find_match(&rules, &subject(None, Some("Song")), later).map(|r| r.kind),
            Some(RuleKind::Keyword)
        );
        assert!(find_match(&rules, &Subject::new("AAAAAAAAAAA", None, Some("other")), NOW).is_none());
    }
}
