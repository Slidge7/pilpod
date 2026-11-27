//! Space's live webview: one child webview inside the Sky window (SPACE-41).
//!
//! A native webview cannot be drawn in perspective, so Space hands off: the card
//! shows a snapshot in 3D, and when the camera has squared it to the screen this
//! webview is laid exactly over the card's screen rectangle
//! (`plans/SPACE_ENGINE.md` §6.1). The engine owns the rectangle; this module
//! only does what it is told:
//!
//! ```text
//! space_webview_open(url, rect)   create, or navigate the one that exists, and place it
//! space_webview_set_bounds(rect)  move / resize (logical px, Sky window client area)
//! space_webview_hide()            park it off-screen; the page stays loaded
//! space_webview_close()           destroy it
//! ```
//!
//! Rules:
//! - At most one live webview (owner decision SPACE-46). The label is fixed.
//! - Only `http` / `https` pages, opened from a tab already open in a connected
//!   browser (SPACE-48; the frontend picks the url, this side checks the scheme).
//!   Navigation away from http(s) is refused.
//! - The page is a remote origin: no capability names `space-live`, so it gets
//!   no Tauri command (same as the player's stage when it shows a site).
//! - "Hide" never calls `Webview::hide()` / `SetIsVisible(false)`
//!   (`plans/GPU_PERF_PLAN.md` guardrail 2): the webview is moved outside the
//!   window instead, where nothing of it can be seen.
//! - Window work runs off the webview thread (deadlocks on Windows otherwise,
//!   same discipline as `inapp_player::window`).
//! - Keyboard focus stays with the Sky page when the webview opens or navigates
//!   (Esc and the keys keep working in Space); the user moves it into the page by
//!   clicking it.
//! - When a page finishes loading, [`EVT_LIVE_LOADED`] tells the Sky page, so it
//!   can keep showing the card's picture until there is something to show
//!   instead of a blank page (SPACE-43).

use serde::Deserialize;
use tauri::webview::{PageLoadEvent, WebviewBuilder};
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Url, Webview, WebviewUrl};

use crate::space::{self, SPACE_LABEL};

/// The one live webview's label. Mirrored by `SPACE_LIVE_LABEL` in
/// `src/features/sky/sections/space/engine/plugins/nativeWebview.ts`.
pub const SPACE_LIVE_LABEL: &str = "space-live";

/// `String` payload (the page's url): the live webview finished loading a page.
/// Mirrored by `LIVE_LOADED_EVENT` in `nativeWebview.ts`.
pub const EVT_LIVE_LOADED: &str = "space://live-loaded";

/// Where a hidden webview waits: far outside any window, keeping its size so
/// showing it again is a single move.
const PARKED_AT: f64 = -32000.0;

/// A rectangle in logical pixels from the Sky window's client top-left. Equal to
/// CSS pixels in the Sky page (the page is never zoomed).
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
pub struct WebviewRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// Only web pages open in Space.
fn web_url(raw: &str) -> Result<Url, String> {
    let url = Url::parse(raw).map_err(|e| format!("bad url: {e}"))?;
    if is_web(&url) {
        Ok(url)
    } else {
        Err(format!(
            "only http(s) pages open in Space, not {}:",
            url.scheme()
        ))
    }
}

fn is_web(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
}

/// Finite, at least one pixel each way, and within reach of a real screen.
fn checked(rect: WebviewRect) -> Result<WebviewRect, String> {
    const LIMIT: f64 = 100_000.0;
    let values = [rect.x, rect.y, rect.width, rect.height];
    if values.iter().any(|v| !v.is_finite() || v.abs() > LIMIT) {
        return Err(format!("bad rect: {rect:?}"));
    }
    Ok(WebviewRect {
        width: rect.width.max(1.0),
        height: rect.height.max(1.0),
        ..rect
    })
}

async fn on_worker<T, F>(app: AppHandle, f: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(&AppHandle) -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(move || f(&app))
        .await
        .map_err(|e| format!("join error: {e}"))?
}

fn live(app: &AppHandle) -> Option<Webview> {
    app.get_webview(SPACE_LIVE_LABEL)
}

fn place(webview: &Webview, rect: WebviewRect) -> Result<(), String> {
    webview
        .set_position(LogicalPosition::new(rect.x, rect.y))
        .map_err(|e| format!("position: {e}"))?;
    webview
        .set_size(LogicalSize::new(rect.width, rect.height))
        .map_err(|e| format!("size: {e}"))
}

/// Give keyboard focus back to the Space page.
fn refocus_space(app: &AppHandle) {
    if let Some(space_wv) = app.get_webview(SPACE_LABEL) {
        if let Err(e) = space_wv.set_focus() {
            log::warn!("[space] refocus space: {e}");
        }
    }
}

fn open(app: &AppHandle, url: Url, rect: WebviewRect) -> Result<(), String> {
    if let Some(webview) = live(app) {
        if webview.url().ok().as_ref() != Some(&url) {
            webview
                .navigate(url)
                .map_err(|e| format!("navigate: {e}"))?;
            refocus_space(app);
        }
        return place(&webview, rect);
    }

    let window = app
        .get_window(SPACE_LABEL)
        .ok_or_else(|| "the Space window is not open".to_string())?;

    let data_dir = space::data_dir(app)?;

    #[allow(unused_mut)]
    let mut builder = WebviewBuilder::new(SPACE_LIVE_LABEL, WebviewUrl::External(url))
        .focused(false)
        .data_directory(data_dir)
        .on_navigation(is_web)
        .on_page_load(|webview, payload| {
            if payload.event() != PageLoadEvent::Finished {
                return;
            }
            let url = payload.url().to_string();
            if let Err(e) = webview
                .app_handle()
                .emit_to(SPACE_LABEL, EVT_LIVE_LOADED, url)
            {
                log::warn!("[space] live webview loaded announce failed: {e}");
            }
        });

    // Match the parent Space window's WebView2 arguments within `space-webview`.
    #[cfg(windows)]
    {
        builder = builder.additional_browser_args(crate::inapp_player::agent::BROWSER_ARGS);
    }

    // Added after the Space page's own webview, so it sits on top of it.
    window
        .add_child(
            builder,
            LogicalPosition::new(rect.x, rect.y),
            LogicalSize::new(rect.width, rect.height),
        )
        .map_err(|e| format!("space webview: {e}"))?;
    refocus_space(app);
    log::info!("[space] live webview opened");
    Ok(())
}

/// Open `url` over `rect`, reusing the live webview if there is one.
#[tauri::command]
pub async fn space_webview_open(
    app: AppHandle,
    url: String,
    rect: WebviewRect,
) -> Result<(), String> {
    let url = web_url(&url)?;
    let rect = checked(rect)?;
    on_worker(app, move |app| open(app, url, rect)).await
}

/// Move and resize the live webview. Also how a hidden one is shown again.
#[tauri::command]
pub async fn space_webview_set_bounds(app: AppHandle, rect: WebviewRect) -> Result<(), String> {
    let rect = checked(rect)?;
    on_worker(app, move |app| match live(app) {
        Some(webview) => place(&webview, rect),
        None => Err("no live webview".to_string()),
    })
    .await
}

/// Park the live webview outside the window. The page keeps running (see the
/// module docs for why it is not natively hidden). No-op when there is none.
#[tauri::command]
pub async fn space_webview_hide(app: AppHandle) -> Result<(), String> {
    on_worker(app, |app| match live(app) {
        Some(webview) => webview
            .set_position(LogicalPosition::new(PARKED_AT, PARKED_AT))
            .map_err(|e| format!("position: {e}")),
        None => Ok(()),
    })
    .await
}

/// Destroy the live webview. No-op when there is none.
#[tauri::command]
pub async fn space_webview_close(app: AppHandle) -> Result<(), String> {
    on_worker(app, |app| {
        if let Some(webview) = live(app) {
            webview.close().map_err(|e| format!("close: {e}"))?;
            log::info!("[space] live webview closed");
        }
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(x: f64, y: f64, width: f64, height: f64) -> WebviewRect {
        WebviewRect {
            x,
            y,
            width,
            height,
        }
    }

    #[test]
    fn only_web_pages_open() {
        assert!(web_url("https://www.youtube.com/watch?v=x").is_ok());
        assert!(web_url("http://localhost:1420/").is_ok());
        for bad in [
            "file:///C:/Windows/win.ini",
            "tauri://localhost",
            "javascript:alert(1)",
            "not a url",
        ] {
            assert!(web_url(bad).is_err(), "{bad} must be refused");
        }
    }

    #[test]
    fn rects_are_finite_and_at_least_one_pixel() {
        assert_eq!(
            checked(rect(10.0, 20.0, 0.0, -5.0)).unwrap(),
            rect(10.0, 20.0, 1.0, 1.0)
        );
        assert!(checked(rect(f64::NAN, 0.0, 100.0, 100.0)).is_err());
        assert!(checked(rect(0.0, 0.0, f64::INFINITY, 100.0)).is_err());
        assert!(checked(rect(0.0, 1e9, 100.0, 100.0)).is_err());
        // Negative positions are fine: a card can sit partly off the left edge.
        assert!(checked(rect(-40.0, -10.0, 300.0, 200.0)).is_ok());
    }
}
