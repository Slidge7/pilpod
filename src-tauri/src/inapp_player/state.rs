//! In-app player state — pure data, no Tauri, no locks.
//!
//! Holds the last report from the player webview (injected agent or local
//! YouTube stage) and projects it to [`InAppMediaDto`](super::dto::InAppMediaDto)
//! over `inapp://media`. The player is never represented as a `DetectedBrowser`.

/// Synthetic `browserId` for routing `browser_media_control` commands to the
/// in-app player. Never appears in `browsers://update`.
pub const INAPP_BROWSER_ID: &str = "pilpod-inapp";
/// The player window hosts one synthetic media target; ids are constants.
pub const INAPP_TAB_ID: i64 = 1;
pub const INAPP_WINDOW_ID: i64 = 1;

/// Last known state of the page inside the player webview.
#[derive(Debug, Clone, PartialEq)]
pub struct InAppSession {
    pub url: String,
    pub page_title: String,
    /// `playing` | `paused` | `none`
    pub playback_state: String,
    pub media_title: String,
    pub artist: String,
    pub album: String,
    pub artwork_url: String,
    pub duration: f64,
    pub current_time: f64,
    /// Tab volume as a percentage (0–600), same units as the extension.
    pub tab_volume: f64,
    pub tab_muted: bool,
    pub can_seek: bool,
    pub can_pip: bool,
    pub in_pip: bool,
    /// False until the agent has found a media element on the page.
    pub has_media: bool,
    /// The local player stopped with an error instead of waiting for media.
    pub stage_failed: bool,
    /// Volume/mute carried across a track change. A freshly loaded page starts
    /// at the media element's default, so the user's choice is re-applied once
    /// the next track reports media. `None` ⇒ nothing to restore.
    pub pending_audio: Option<(f64, bool)>,
    /// The track's own URL, kept because the stage may be showing a rewritten
    /// one (YouTube tracks stage as embeds). Used to fall back to the real page
    /// when a video refuses to embed.
    pub original_url: String,
    /// The fallback has been used for this track — never loop between the two.
    pub fell_back: bool,
    /// Set when the track plays through PilPod's own stage page (YouTube, via
    /// the IFrame API). `None` ⇒ the stage is showing a site's own page.
    pub video_id: Option<String>,
}

impl Default for InAppSession {
    fn default() -> Self {
        Self {
            url: String::new(),
            page_title: String::new(),
            playback_state: "none".into(),
            media_title: String::new(),
            artist: String::new(),
            album: String::new(),
            artwork_url: String::new(),
            duration: 0.0,
            current_time: 0.0,
            tab_volume: 100.0,
            tab_muted: false,
            can_seek: false,
            can_pip: false,
            in_pip: false,
            has_media: false,
            stage_failed: false,
            pending_audio: None,
            original_url: String::new(),
            fell_back: false,
            video_id: None,
        }
    }
}

impl InAppSession {
    /// A new session for `url` (the track's own URL) before the agent has
    /// reported anything. `staged` is what the stage actually loads.
    pub fn opening_staged(url: &str, staged: &str) -> Self {
        Self {
            url: staged.to_string(),
            original_url: url.to_string(),
            ..Default::default()
        }
    }

    /// A new session pointed at `url` before the agent has reported anything.
    ///
    /// Currently unreferenced — every caller goes through `opening_staged`.
    /// Kept as the un-staged counterpart rather than deleted, since staging is
    /// a URL-rewrite detail the plain constructor deliberately skips.
    #[allow(dead_code)]
    pub fn opening(url: &str) -> Self {
        Self::opening_staged(url, url)
    }

    /// Same, but carrying the volume of the track that just finished.
    ///
    /// Mute is deliberately NOT carried. Sites mute themselves to satisfy
    /// autoplay policies, and carrying that forward turned one muted page into
    /// a session that re-muted every following track — a ratchet with no way
    /// out. Volume is the setting a user actually chose; mute is noise.
    pub fn next_track(url: &str, staged: &str, previous: Option<&InAppSession>) -> Self {
        let mut next = Self::opening_staged(url, staged);
        if let Some(prev) = previous {
            next.tab_volume = prev.tab_volume;
            next.pending_audio = Some((prev.tab_volume, false));
        }
        next
    }

    /// Fold in a report from PilPod's own stage page. Fields the stage does not
    /// know about (PiP, album) are left as they are.
    pub fn apply_stage(&mut self, r: &super::dto::StageReport) {
        // A final IPC message can arrive after the user has switched tracks.
        if self.video_id.as_deref() != Some(r.video_id.as_str()) {
            return;
        }
        self.stage_failed = r.failed;
        if r.failed {
            // Keep the title and the user's audio settings for a retry.
            self.playback_state = "none".into();
            self.has_media = false;
            self.can_seek = false;
            self.duration = 0.0;
            self.current_time = 0.0;
            return;
        }
        self.playback_state = match r.playback_state.as_str() {
            "playing" => "playing".into(),
            "paused" => "paused".into(),
            _ => "none".into(),
        };
        self.media_title = r.title.clone();
        self.artist = r.artist.clone();
        self.artwork_url = r.artwork_url.clone();
        self.duration = if r.duration.is_finite() && r.duration > 0.0 {
            r.duration
        } else {
            0.0
        };
        self.current_time = if r.current_time.is_finite() {
            r.current_time
        } else {
            0.0
        };
        self.tab_volume = r.volume.clamp(0.0, 600.0);
        self.tab_muted = r.muted;
        self.has_media = r.has_media;
        self.can_seek = self.duration > 0.0;
        // The stage page owns a player API, not a video element: PiP is not
        // reachable from it.
        self.can_pip = false;
        self.in_pip = false;
    }

    /// Audio settings to push once, if the freshly loaded page came up with
    /// different ones. Clears the pending value.
    pub fn take_audio_fix(&mut self) -> Option<(f64, bool)> {
        let (volume, muted) = self.pending_audio?;
        if !self.has_media {
            return None;
        }
        self.pending_audio = None;
        let drifted = (self.tab_volume - volume).abs() > 1.0 || self.tab_muted != muted;
        drifted.then_some((volume, muted))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn playing() -> InAppSession {
        InAppSession {
            url: "https://m.youtube.com/watch?v=abc".into(),
            page_title: "Some Song - YouTube".into(),
            playback_state: "playing".into(),
            media_title: "Some Song".into(),
            artist: "Some Artist".into(),
            duration: 210.0,
            current_time: 12.0,
            can_seek: true,
            has_media: true,
            ..Default::default()
        }
    }

    #[test]
    fn volume_survives_a_track_change() {
        let mut prev = playing();
        prev.tab_volume = 40.0;

        let mut next = InAppSession::next_track("https://x.test/2", "https://x.test/2", Some(&prev));
        assert_eq!(next.tab_volume, 40.0);
        // Nothing to fix until the new page reports media.
        assert_eq!(next.take_audio_fix(), None);

        // The fresh page came up at full volume → push the user's choice back.
        next.has_media = true;
        next.tab_volume = 100.0;
        assert_eq!(next.take_audio_fix(), Some((40.0, false)));
        // …and only once.
        assert_eq!(next.take_audio_fix(), None);
    }

    #[test]
    fn a_muted_page_never_mutes_the_next_track() {
        let mut prev = playing();
        prev.tab_muted = true; // the site muted itself for autoplay

        let mut next = InAppSession::next_track("https://x.test/2", "https://x.test/2", Some(&prev));
        assert!(!next.tab_muted, "mute must not ratchet across tracks");
        next.has_media = true;
        // The restore that is queued unmutes rather than re-mutes.
        assert_eq!(next.pending_audio, Some((prev.tab_volume, false)));
    }

    #[test]
    fn matching_audio_needs_no_fix() {
        let mut prev = playing();
        prev.tab_volume = 55.0;
        let mut next = InAppSession::next_track("https://x.test/2", "https://x.test/2", Some(&prev));
        next.has_media = true;
        next.tab_volume = 55.0;
        assert_eq!(next.take_audio_fix(), None);
    }
}
