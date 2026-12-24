//! Why an action could not be carried out.
//!
//! [`ActionError::code`] is the wire value: the UI maps it to a sentence in
//! `src/features/playlist-player/types.ts`, and agents receive it as is.

use std::fmt;

pub type ActionResult<T> = Result<T, ActionError>;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ActionError {
    /// No live connection to this browser, so nothing was sent.
    BrowserNotConnected,
    /// The browser id was empty.
    BrowserRequired,
    /// PilPod's own player has no window to act on.
    InAppNotRunning,
    /// The action exists, but not for this target.
    ActionNotSupported,
    /// The action name is not one PilPod knows.
    UnknownAction(String),
    /// Seek, volume and mute need a number.
    ValueRequired,
    PlaylistNotFound,
    PlaylistEmpty,
    ItemNotInPlaylist,
    /// Connected, but this companion is too old to open and navigate tabs.
    NavUnsupported,
    NoBrowserPicked,
    /// Nothing is playing in the playlist player.
    NoSession,
    /// The browser has not opened the player tab yet.
    PlayerOpening,
    /// The browser never opened the player tab.
    PlayerNotOpen,
    StatePoisoned,
}

impl ActionError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::BrowserNotConnected => "browser_not_connected",
            Self::BrowserRequired => "browser_required",
            Self::InAppNotRunning => "in_app_not_running",
            Self::ActionNotSupported => "action_not_supported",
            Self::UnknownAction(_) => "unknown_action",
            Self::ValueRequired => "value_required",
            Self::PlaylistNotFound => "playlist_not_found",
            Self::PlaylistEmpty => "playlist_empty",
            Self::ItemNotInPlaylist => "item_not_in_playlist",
            Self::NavUnsupported => "companion_nav_unsupported",
            Self::NoBrowserPicked => "no_browser_picked",
            Self::NoSession => "no_session",
            Self::PlayerOpening => "player_opening",
            Self::PlayerNotOpen => "player_not_open",
            Self::StatePoisoned => "state_poisoned",
        }
    }
}

impl fmt::Display for ActionError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnknownAction(name) => write!(f, "{}: {name}", self.code()),
            _ => f.write_str(self.code()),
        }
    }
}

impl std::error::Error for ActionError {}

/// Lets a Tauri command returning `Result<_, String>` use `?` on an action.
impl From<ActionError> for String {
    fn from(e: ActionError) -> Self {
        e.to_string()
    }
}
