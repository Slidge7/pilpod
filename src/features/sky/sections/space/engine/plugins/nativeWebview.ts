import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

/**
 * The Rust side of Space's one live webview (`src-tauri/src/space_webview.rs`).
 * Rectangles are CSS pixels from the Sky window's top-left (`getBoundingClientRect`
 * of something in the Sky page). Only http(s) urls are accepted.
 */

/** Mirrors `SPACE_LIVE_LABEL` in space_webview.rs. */
export const SPACE_LIVE_LABEL = "space-live";

export type WebviewRect = { x: number; y: number; width: number; height: number };

/** Mirrors `EVT_LIVE_LOADED` in space_webview.rs. Payload: the page's url. */
export const LIVE_LOADED_EVENT = "space://live-loaded";

/** Call `listener` whenever the live webview finishes loading a page. Returns the unsubscribe. */
export function onLiveWebviewLoaded(listener: (url: string) => void): () => void {
  let stopped = false;
  let unlisten: (() => void) | null = null;
  void listen<string>(LIVE_LOADED_EVENT, (event) => listener(event.payload)).then((stop) => {
    if (stopped) stop();
    else unlisten = stop;
  });
  return () => {
    stopped = true;
    unlisten?.();
  };
}

/** Open `url` over `rect`, reusing the live webview if there is one. */
export function openLiveWebview(url: string, rect: WebviewRect): Promise<void> {
  return invoke("space_webview_open", { url, rect: roundRect(rect) });
}

/** Move and resize the live webview; also shows a hidden one again. */
export function setLiveWebviewBounds(rect: WebviewRect): Promise<void> {
  return invoke("space_webview_set_bounds", { rect: roundRect(rect) });
}

/** Move the live webview out of sight. The page stays loaded. */
export function hideLiveWebview(): Promise<void> {
  return invoke("space_webview_hide");
}

/** Destroy the live webview. */
export function closeLiveWebview(): Promise<void> {
  return invoke("space_webview_close");
}

/** Whole pixels, so the native edge lines up with the DOM card under it. */
export function roundRect(rect: WebviewRect): WebviewRect {
  const x = Math.round(rect.x);
  const y = Math.round(rect.y);
  return {
    x,
    y,
    width: Math.round(rect.x + rect.width) - x,
    height: Math.round(rect.y + rect.height) - y,
  };
}
