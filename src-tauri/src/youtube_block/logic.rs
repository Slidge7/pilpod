//! Pure rules for the YouTube blocker — no I/O, no Tauri, fully unit-tested.

/// Longest window in which a repeat skip of the same tab+video is suppressed.
/// The extension needs a moment to act on a command and report the new state;
/// without this, every delta arriving in that gap would fire another command.
pub const SKIP_COOLDOWN_MS: u128 = 2_500;

/// After this many `next` attempts on the same tab+video (it is still there),
/// fall back to closing the tab.
pub const MAX_NEXT_ATTEMPTS: u32 = 2;

/// An 11-character YouTube video id.
pub fn valid_video_id(s: &str) -> bool {
    s.len() == 11 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn is_youtube_host(host: &str) -> bool {
    host == "youtube.com"
        || host.ends_with(".youtube.com")
        || host == "youtube-nocookie.com"
        || host.ends_with(".youtube-nocookie.com")
}

/// The 11-character video id of a YouTube video URL, or `None` for anything
/// else (home page, search, channel, playlist index, other sites).
///
/// Handles `watch?v=`, `youtu.be/`, `/shorts/`, `/embed/`, `/live/`, `/v/`
/// on youtube.com, m., music. and youtube-nocookie.com.
pub fn video_id(url: &str) -> Option<String> {
    let url = url.trim();
    let scheme_len = if url.get(..8).is_some_and(|p| p.eq_ignore_ascii_case("https://")) {
        8
    } else if url.get(..7).is_some_and(|p| p.eq_ignore_ascii_case("http://")) {
        7
    } else {
        return None;
    };
    let rest = &url[scheme_len..];
    let rest = rest.split('#').next().unwrap_or(rest);
    let (before_query, query) = rest.split_once('?').unwrap_or((rest, ""));
    let (authority, path) = before_query.split_once('/').unwrap_or((before_query, ""));
    let host = authority.rsplit('@').next().unwrap_or(authority);
    let host = host.split(':').next().unwrap_or(host).to_ascii_lowercase();

    let mut segments = path.split('/').filter(|s| !s.is_empty());
    let candidate = if host == "youtu.be" {
        segments.next()
    } else if is_youtube_host(&host) {
        match segments.next()? {
            "watch" => query.split('&').find_map(|kv| kv.strip_prefix("v=")),
            "shorts" | "embed" | "live" | "v" => segments.next(),
            _ => None,
        }
    } else {
        None
    };
    candidate.filter(|id| valid_video_id(id)).map(str::to_owned)
}

/// Canonical watch URL for a video id (what the blocked list links to).
pub fn watch_url(video_id: &str) -> String {
    format!("https://www.youtube.com/watch?v={video_id}")
}

/// A YouTube channel id: `UC` followed by 22 URL-safe base64 characters.
pub fn valid_channel_id(s: &str) -> bool {
    s.len() == 24
        && s.starts_with("UC")
        && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// Canonical page of a channel id.
pub fn channel_url(channel_id: &str) -> String {
    format!("https://www.youtube.com/channel/{channel_id}")
}

/// Longest title keyword accepted, in characters.
pub const MAX_PHRASE_CHARS: usize = 100;

/// The form titles and keywords are compared in: lower-cased, with every run
/// of whitespace collapsed to one space. `"  Lo-Fi   BEATS "` → `"lo-fi beats"`.
pub fn normalize_phrase(s: &str) -> String {
    s.split_whitespace()
        .map(str::to_lowercase)
        .collect::<Vec<_>>()
        .join(" ")
}

/// A keyword as the user typed it, tidied for display: trimmed, inner
/// whitespace collapsed, case kept.
pub fn display_phrase(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// A tab title without YouTube's decoration: `"(3) Song - YouTube"` → `"Song"`.
pub fn clean_title(raw: &str) -> String {
    let mut t = raw.trim();
    for suffix in [" - YouTube Music", " - YouTube"] {
        if let Some(s) = t.strip_suffix(suffix) {
            t = s.trim_end();
            break;
        }
    }
    if let Some(rest) = t.strip_prefix('(') {
        if let Some((n, after)) = rest.split_once(") ") {
            if !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()) {
                t = after.trim_start();
            }
        }
    }
    t.to_string()
}

/// The user is looking at this tab right now: it is the selected tab of the
/// browser window that has OS focus. Blocking never touches such a tab.
pub fn in_focus(active: bool, window_focused: bool) -> bool {
    active && window_focused
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SkipAction {
    /// Press the player's "next" — moves on to the next video.
    Next,
    /// Close the tab.
    Close,
    /// Navigate the tab away from YouTube's current recommendation chain
    /// (see [`EscapeTarget`]). Used instead of `Next` once the same channel
    /// keeps coming back.
    Escape,
}

// ── Same-channel loop escape ────────────────────────────────────────────────

/// After this many skips of videos from the same channel in one tab, PilPod
/// stops pressing "next" (YouTube would only suggest that channel again) and
/// moves the tab to another recommendation chain.
pub const ESCAPE_AFTER_SAME_CHANNEL: u32 = 3;

/// A same-channel streak older than this starts over.
pub const STREAK_WINDOW_MS: i64 = 30 * 60 * 1000;

/// After an escape, a further escape of the same tab within this time goes to
/// YouTube's home page (which does not autoplay) instead of another Mix — so
/// escapes can never loop.
pub const ESCAPE_MEMORY_MS: i64 = 30 * 60 * 1000;

/// YouTube's home page. Nothing autoplays there.
pub const HOME_URL: &str = "https://www.youtube.com/";

/// Where an escape sends the tab.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EscapeTarget {
    /// A YouTube Mix seeded from a video the user played without it being
    /// blocked — playback goes on, along a different suggestion chain.
    Mix { seed: String },
    /// YouTube home: stops autoplay altogether.
    Home,
}

impl EscapeTarget {
    pub fn url(&self) -> String {
        match self {
            EscapeTarget::Mix { seed } => mix_url(seed),
            EscapeTarget::Home => HOME_URL.to_string(),
        }
    }
}

/// A YouTube Mix (auto-generated radio playlist) that starts with `seed`.
pub fn mix_url(seed: &str) -> String {
    format!("https://www.youtube.com/watch?v={seed}&list=RD{seed}")
}

/// Skips of one channel's videos in a row, in one tab.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Streak {
    pub channel_id: String,
    /// Distinct videos skipped (retries on the same video count once).
    pub count: u32,
    pub last_video_id: String,
    pub started_ms: i64,
}

/// Count a skip of `video_id` from `channel_id` into the tab's streak.
/// A different channel, or a streak older than [`STREAK_WINDOW_MS`], starts a
/// new one; the same video again (a retry) does not add to it.
pub fn bump_streak(prev: Option<Streak>, channel_id: &str, video_id: &str, now_ms: i64) -> Streak {
    match prev {
        Some(mut s) if s.channel_id == channel_id && now_ms - s.started_ms <= STREAK_WINDOW_MS => {
            if s.last_video_id != video_id {
                s.count += 1;
                s.last_video_id = video_id.to_string();
            }
            s
        }
        _ => Streak {
            channel_id: channel_id.to_string(),
            count: 1,
            last_video_id: video_id.to_string(),
            started_ms: now_ms,
        },
    }
}

/// A video the tab played that no rule blocked: the seed for an escape Mix.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CleanVideo {
    pub video_id: String,
    pub channel_id: String,
    pub title: String,
}

/// Where to send a tab that is stuck on `channel_id`.
///
/// A Mix needs a clean video that is not itself from that channel (a Mix seeded
/// there would lead straight back) and no escape of this tab in the last
/// [`ESCAPE_MEMORY_MS`]: if the Mix led to the same loop, the second escape
/// goes home, where nothing autoplays — so this can never loop.
pub fn choose_escape(
    clean: Option<&CleanVideo>,
    channel_id: &str,
    last_escape_ms: Option<i64>,
    now_ms: i64,
) -> EscapeTarget {
    let escaped_recently = last_escape_ms.is_some_and(|at| now_ms - at < ESCAPE_MEMORY_MS);
    match clean {
        Some(c) if !escaped_recently && c.channel_id != channel_id && valid_video_id(&c.video_id) => {
            EscapeTarget::Mix { seed: c.video_id.clone() }
        }
        _ => EscapeTarget::Home,
    }
}

/// What to do for the `attempt`-th (1-based) skip of a tab.
pub fn choose_action(can_next: bool, attempt: u32) -> SkipAction {
    if can_next && attempt <= MAX_NEXT_ATTEMPTS {
        SkipAction::Next
    } else {
        SkipAction::Close
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_ids_from_every_url_shape() {
        let id = Some("dQw4w9WgXcQ".to_string());
        for url in [
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            "https://youtube.com/watch?v=dQw4w9WgXcQ&t=42s",
            "https://www.youtube.com/watch?list=PL123&v=dQw4w9WgXcQ",
            "https://m.youtube.com/watch?v=dQw4w9WgXcQ",
            "https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=RDAMVM",
            "https://youtu.be/dQw4w9WgXcQ?si=abc",
            "https://www.youtube.com/shorts/dQw4w9WgXcQ",
            "https://www.youtube.com/embed/dQw4w9WgXcQ",
            "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
            "https://www.youtube.com/live/dQw4w9WgXcQ#frag",
            "HTTP://WWW.YOUTUBE.COM/watch?v=dQw4w9WgXcQ",
        ] {
            assert_eq!(video_id(url), id, "{url}");
        }
    }

    #[test]
    fn rejects_everything_that_is_not_a_video() {
        for url in [
            "",
            "https://www.youtube.com/",
            "https://www.youtube.com/results?search_query=x",
            "https://www.youtube.com/@channel",
            "https://www.youtube.com/playlist?list=PL123",
            "https://www.youtube.com/watch",
            "https://www.youtube.com/watch?v=short",
            "https://example.com/watch?v=dQw4w9WgXcQ",
            "https://notyoutube.com/watch?v=dQw4w9WgXcQ",
            "https://youtube.com.evil.com/watch?v=dQw4w9WgXcQ",
            "ftp://youtube.com/watch?v=dQw4w9WgXcQ",
            "about:blank",
        ] {
            assert_eq!(video_id(url), None, "{url}");
        }
    }

    #[test]
    fn cleans_titles() {
        assert_eq!(clean_title("Song - YouTube"), "Song");
        assert_eq!(clean_title("(3) Song - YouTube"), "Song");
        assert_eq!(clean_title("Song - YouTube Music"), "Song");
        assert_eq!(clean_title("  Plain  "), "Plain");
        assert_eq!(clean_title("(beta) Keep"), "(beta) Keep");
        assert_eq!(clean_title(""), "");
    }

    #[test]
    fn focus_needs_both_flags() {
        assert!(in_focus(true, true));
        assert!(!in_focus(true, false));
        assert!(!in_focus(false, true));
        assert!(!in_focus(false, false));
    }

    #[test]
    fn falls_back_to_close() {
        assert_eq!(choose_action(true, 1), SkipAction::Next);
        assert_eq!(choose_action(true, MAX_NEXT_ATTEMPTS), SkipAction::Next);
        assert_eq!(choose_action(true, MAX_NEXT_ATTEMPTS + 1), SkipAction::Close);
        assert_eq!(choose_action(false, 1), SkipAction::Close);
    }

    const CH_A: &str = "UCaaaaaaaaaaaaaaaaaaaaaa";
    const CH_B: &str = "UCbbbbbbbbbbbbbbbbbbbbbb";

    #[test]
    fn streak_counts_distinct_videos_of_one_channel() {
        let s = bump_streak(None, CH_A, "AAAAAAAAAA1", 0);
        assert_eq!(s.count, 1);
        // A retry on the same video does not count twice.
        let s = bump_streak(Some(s), CH_A, "AAAAAAAAAA1", 1_000);
        assert_eq!(s.count, 1);
        let s = bump_streak(Some(s), CH_A, "AAAAAAAAAA2", 2_000);
        let s = bump_streak(Some(s), CH_A, "AAAAAAAAAA3", 3_000);
        assert_eq!(s.count, ESCAPE_AFTER_SAME_CHANNEL);
        // Another channel starts over.
        let s = bump_streak(Some(s), CH_B, "BBBBBBBBBB1", 4_000);
        assert_eq!((s.channel_id.as_str(), s.count), (CH_B, 1));
    }

    #[test]
    fn streak_resets_after_its_window() {
        let s = bump_streak(None, CH_A, "AAAAAAAAAA1", 0);
        let s = bump_streak(Some(s), CH_A, "AAAAAAAAAA2", STREAK_WINDOW_MS);
        assert_eq!(s.count, 2);
        let s = bump_streak(Some(s), CH_A, "AAAAAAAAAA3", STREAK_WINDOW_MS + 1);
        assert_eq!((s.count, s.started_ms), (1, STREAK_WINDOW_MS + 1));
    }

    #[test]
    fn escape_prefers_a_mix_then_falls_back_home() {
        let clean = CleanVideo {
            video_id: "CCCCCCCCCCC".into(),
            channel_id: CH_B.into(),
            title: "Fine".into(),
        };
        let mix = EscapeTarget::Mix { seed: "CCCCCCCCCCC".into() };
        assert_eq!(choose_escape(Some(&clean), CH_A, None, 0), mix);
        assert_eq!(
            mix.url(),
            "https://www.youtube.com/watch?v=CCCCCCCCCCC&list=RDCCCCCCCCCCC"
        );
        // Nothing clean to seed from.
        assert_eq!(choose_escape(None, CH_A, None, 0), EscapeTarget::Home);
        // The clean video is from the looping channel itself.
        assert_eq!(choose_escape(Some(&clean), CH_B, None, 0), EscapeTarget::Home);
        // Already escaped recently (the Mix led back to the loop): home.
        assert_eq!(choose_escape(Some(&clean), CH_A, Some(0), ESCAPE_MEMORY_MS - 1), EscapeTarget::Home);
        // Long after that escape, a Mix is fine again.
        assert_eq!(choose_escape(Some(&clean), CH_A, Some(0), ESCAPE_MEMORY_MS), mix);
        assert_eq!(EscapeTarget::Home.url(), HOME_URL);
    }

    #[test]
    fn channel_ids_are_validated() {
        assert!(valid_channel_id("UCuAXFkgsw1L7xaCfnd5JJOw"));
        assert!(valid_channel_id("UC-_aaaaaaaaaaaaaaaaaaaa"));
        for bad in ["", "UC", "uCuAXFkgsw1L7xaCfnd5JJOw", "UCuAXFkgsw1L7xaCfnd5JJO", "UCuAXFkgsw1L7xaCfnd5JJOw1", "UCuAXFkgsw1L7xaCfnd5JJ/w", "@handle"] {
            assert!(!valid_channel_id(bad), "{bad}");
        }
        assert_eq!(channel_url("UCx"), "https://www.youtube.com/channel/UCx");
    }

    #[test]
    fn phrases_normalize_for_matching_and_display() {
        assert_eq!(normalize_phrase("  Lo-Fi   BEATS \t"), "lo-fi beats");
        assert_eq!(normalize_phrase("ÉTÉ Öl"), "été öl");
        assert_eq!(normalize_phrase("   "), "");
        assert_eq!(display_phrase("  Lo-Fi   BEATS "), "Lo-Fi BEATS");
    }

    #[test]
    fn watch_url_round_trips() {
        assert_eq!(video_id(&watch_url("dQw4w9WgXcQ")).as_deref(), Some("dQw4w9WgXcQ"));
    }
}
