//! What to store when a tab is saved: turns a synced [`BrowserTab`] into the
//! payloads the vault's own commands take. The tab is handed in, so the
//! isolation contract in `vault/mod.rs` holds.

use super::commands::{AddBookmarkArgs, AddMediaArgs};
use crate::browser_dto::{BrowserTab, TabMedia};

/// Which browser profile the tab was saved from.
#[derive(Debug, Clone, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TabSource {
    pub os_browser_id: Option<String>,
    pub profile_label: Option<String>,
}

const AUDIO_EXTENSIONS: [&str; 5] = [".mp3", ".aac", ".flac", ".wav", ".ogg"];
const VIDEO_EXTENSIONS: [&str; 4] = [".mp4", ".webm", ".m3u8", ".mpd"];

/// Fragments of an address that imply audio-only playback.
const AUDIO_HINTS: [&str; 10] = [
    "spotify", "podcast", "apple-podcasts", "deezer", "bandcamp", "mixcloud", "soundcloud",
    "music", "audiomack", "tidal",
];

/// `"video"`, `"audio"`, or `"unknown"` when the address does not say.
fn media_kind(url: &str) -> &'static str {
    let url = url.to_lowercase();
    let path = tauri::Url::parse(&url).map_or_else(|_| url.clone(), |u| u.path().to_string());
    if AUDIO_EXTENSIONS.iter().any(|e| path.ends_with(e)) {
        "audio"
    } else if VIDEO_EXTENSIONS.iter().any(|e| path.ends_with(e)) {
        "video"
    } else if AUDIO_HINTS.iter().any(|h| url.contains(h)) {
        "audio"
    } else {
        "unknown"
    }
}

/// The tab's own icon, or one looked up by site.
fn favicon(tab: &BrowserTab) -> Option<String> {
    let own = tab.favicon_url.trim();
    if !own.is_empty() {
        return Some(own.to_string());
    }
    let page = tauri::Url::parse(&tab.url).ok()?;
    if !matches!(page.scheme(), "http" | "https") {
        return None;
    }
    let mut icon = tauri::Url::parse("https://www.google.com/s2/favicons?sz=128").ok()?;
    icon.query_pairs_mut().append_pair("domain", page.host_str()?);
    Some(icon.into())
}

pub fn bookmark_from_tab(tab: &BrowserTab, source: TabSource) -> AddBookmarkArgs {
    AddBookmarkArgs {
        url: tab.url.clone(),
        title: Some(tab.title.clone()),
        favicon_url: favicon(tab),
        source_os_browser_id: source.os_browser_id,
        source_profile_label: source.profile_label,
        tags: Vec::new(),
        notes: None,
        pinned: false,
        collection_ids: Vec::new(),
    }
}

pub fn media_from_tab(tab: &BrowserTab, source: TabSource) -> AddMediaArgs {
    let text = |field: fn(&TabMedia) -> &String| tab.media.as_ref().map(|m| field(m).clone());
    AddMediaArgs {
        url: tab.url.clone(),
        page_title: Some(tab.title.clone()),
        media_title: text(|m| &m.title),
        artist: text(|m| &m.artist),
        album: text(|m| &m.album),
        artwork_url: text(|m| &m.artwork_url),
        duration_secs: tab.media.as_ref().map(|m| m.duration),
        media_match_rule: None,
        kind: Some(media_kind(&tab.url).to_string()),
        source_os_browser_id: source.os_browser_id,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tab(url: &str) -> BrowserTab {
        BrowserTab { url: url.into(), title: "  Example Page  ".into(), ..Default::default() }
    }

    fn source() -> TabSource {
        serde_json::from_value(serde_json::json!({
            "osBrowserId": "chrome", "displayName": "Chrome", "profileLabel": "Work"
        }))
        .expect("the shape the UI sends")
    }

    #[test]
    fn kind_comes_from_the_address() {
        for (url, kind) in [
            ("https://cdn.site/song.mp3", "audio"),
            ("https://cdn.site/SONG.MP3?x=1", "audio"),
            ("https://cdn.site/clip.mp4", "video"),
            ("https://open.spotify.com/track/x", "audio"),
            ("https://example.com/page", "unknown"),
        ] {
            assert_eq!(media_kind(url), kind, "{url}");
        }
    }

    #[test]
    fn a_bookmark_keeps_where_it_came_from() {
        let args = bookmark_from_tab(&tab("https://example.com/page"), source());
        assert_eq!(args.url, "https://example.com/page");
        assert_eq!(args.source_os_browser_id.as_deref(), Some("chrome"));
        assert_eq!(args.source_profile_label.as_deref(), Some("Work"));
    }

    #[test]
    fn the_icon_falls_back_to_the_site() {
        let mut t = tab("https://example.com/page");
        assert_eq!(
            favicon(&t).as_deref(),
            Some("https://www.google.com/s2/favicons?sz=128&domain=example.com")
        );
        t.favicon_url = " https://example.com/i.png ".into();
        assert_eq!(favicon(&t).as_deref(), Some("https://example.com/i.png"));
        assert_eq!(favicon(&tab("chrome://settings")), None);
    }

    #[test]
    fn a_track_carries_the_media_metadata() {
        let mut t = tab("https://open.spotify.com/track/abc");
        t.media = Some(TabMedia {
            title: "Song".into(),
            artist: "Artist".into(),
            duration: 210.0,
            ..Default::default()
        });
        let args = media_from_tab(&t, source());
        assert_eq!(args.media_title.as_deref(), Some("Song"));
        assert_eq!(args.artist.as_deref(), Some("Artist"));
        assert_eq!(args.duration_secs, Some(210.0));
        assert_eq!(args.kind.as_deref(), Some("audio"));
        assert_eq!(args.source_os_browser_id.as_deref(), Some("chrome"));
    }
}
