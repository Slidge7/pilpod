//! What a user can do in PilPod, as plain Rust functions.
//!
//! One door for every caller: the Tauri commands behind the UI are thin
//! wrappers over this module, and so are the MCP tools. If an action is not
//! here, an agent cannot do it; if it is here, the UI and an agent get exactly
//! the same behaviour, checks and errors.
//!
//! Actions take an `AppHandle` plus typed input, so a caller needs no Tauri
//! `State` plumbing and cannot pass an action name that does not exist.
//! Windows-only, like the browser bridge they drive.

pub mod bulk;
mod error;
/// The playlist engine's actions. They live next to the engine because they
/// work on its private session; callers still come through here.
pub use crate::playlist_player::ops as player;
pub mod tabs;

pub use error::{ActionError, ActionResult};
