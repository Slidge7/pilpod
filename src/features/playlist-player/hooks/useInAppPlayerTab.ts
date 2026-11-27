import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { BrowserTab } from "../../../types/media";
import {
  IDLE_MEDIA,
  INAPP_MEDIA_EVENT,
  type InAppMedia,
} from "../../player-window/types";
import { INAPP_BROWSER_ID } from "../types";

/** Mirrors `inapp_player::state::{INAPP_TAB_ID, INAPP_WINDOW_ID}`. */
const INAPP_TAB_ID = 1;
const INAPP_WINDOW_ID = 1;

/**
 * Project the in-app playlist player's live `InAppMedia` snapshot onto the
 * `BrowserTab` shape consumed by `PlaylistPlayerCard` and Space's playlist
 * decks — without ever registering the player as a browser in `browsers://update`.
 */
export function inAppMediaToTab(media: InAppMedia): BrowserTab | null {
  if (!media.active) return null;
  const playing = media.playbackState === "playing";
  return {
    tabId: INAPP_TAB_ID,
    windowId: INAPP_WINDOW_ID,
    url: media.url,
    title: media.title,
    faviconUrl: "",
    tabState: "complete",
    active: true,
    windowFocused: false,
    audible: playing && !media.muted,
    muted: media.muted,
    pinned: false,
    index: 0,
    media: media.loading
      ? undefined
      : {
          playbackState: media.playbackState,
          title: media.title,
          artist: media.artist,
          album: "",
          artworkUrl: media.artworkUrl,
          duration: media.duration,
          currentTime: media.currentTime,
          pageVisible: true,
          userIdleMs: 0,
          documentState: "complete",
          tabVolume: media.volume,
          tabMuted: media.muted,
          canSeek: media.canSeek,
          canPip: media.canPip ?? false,
          canNext: false,
          canPrev: false,
          inPip: media.inPip ?? false,
        },
    browserId: INAPP_BROWSER_ID,
  };
}

/**
 * Subscribe to the in-app player's live media state ONLY while an in-app
 * playlist session is active (`enabled === true`). Zero IPC or listener cost
 * when idle or when playing in a real browser.
 */
export function useInAppPlayerTab(enabled: boolean): BrowserTab | null {
  const [media, setMedia] = useState<InAppMedia>(IDLE_MEDIA);

  useEffect(() => {
    if (!enabled) {
      setMedia(IDLE_MEDIA);
      return;
    }

    let alive = true;
    const unlisten: Promise<UnlistenFn> = listen<InAppMedia>(
      INAPP_MEDIA_EVENT,
      (e) => {
        if (alive && e.payload) setMedia(e.payload);
      },
    );

    void invoke<InAppMedia>("inapp_get_media")
      .then((data) => {
        if (alive && data) setMedia(data);
      })
      .catch(() => {});

    return () => {
      alive = false;
      void unlisten.then((fn) => fn());
    };
  }, [enabled]);

  return useMemo(() => (enabled ? inAppMediaToTab(media) : null), [enabled, media]);
}

/**
 * Coarse playing boolean for the in-app player: flips only on play / pause / stop
 * transitions, never on per-tick `currentTime` updates. Surfaces that only care
 * whether a track is playing (like Space's scene & cards) use this so progress
 * ticks never re-render the whole tree.
 */
export function useInAppPlaying(enabled: boolean): boolean {
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    if (!enabled) {
      setPlaying(false);
      return;
    }

    let alive = true;
    const apply = (media: InAppMedia | null | undefined) => {
      if (!alive || !media) return;
      const next = media.active && !media.loading && media.playbackState === "playing";
      setPlaying((prev) => (prev === next ? prev : next));
    };

    const unlisten: Promise<UnlistenFn> = listen<InAppMedia>(INAPP_MEDIA_EVENT, (e) => apply(e.payload));
    void invoke<InAppMedia>("inapp_get_media").then(apply).catch(() => {});

    return () => {
      alive = false;
      void unlisten.then((fn) => fn());
    };
  }, [enabled]);

  return enabled && playing;
}
