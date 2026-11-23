import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  AudioSessionInfoDto,
  BrowserProfileInfo,
  BrowsersUpdatePayload,
  DetectedBrowser,
} from "../../../types/media";
import { BROWSERS_UPDATE_EVENT } from "../constants";
import { browsersEqual } from "../lib/browsersEqual";
import { isDormant, onWake } from "../../../shared/dormant";

function browserAudioEqual(
  a: Record<string, AudioSessionInfoDto>,
  b: Record<string, AudioSessionInfoDto>,
): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

type ProfilesByBrowser = Record<string, BrowserProfileInfo[]>;

const NO_PROFILES: ProfilesByBrowser = {};

function applyPayload(
  payload: BrowsersUpdatePayload,
  setBrowsers: React.Dispatch<React.SetStateAction<DetectedBrowser[]>>,
  setBrowserAudio: React.Dispatch<
    React.SetStateAction<Record<string, AudioSessionInfoDto>>
  >,
  setBrowserProfiles: React.Dispatch<React.SetStateAction<ProfilesByBrowser>>,
) {
  setBrowsers((prev) =>
    browsersEqual(prev, payload.browsers) ? prev : payload.browsers,
  );
  const audio = payload.browserAudio ?? {};
  setBrowserAudio((prev) => (browserAudioEqual(prev, audio) ? prev : audio));
  const profiles = payload.browserProfiles ?? NO_PROFILES;
  setBrowserProfiles((prev) =>
    JSON.stringify(prev) === JSON.stringify(profiles) ? prev : profiles,
  );
}

/**
 * Subscribes to `"browsers://update"` and returns browsers plus WASAPI profile audio.
 */
export function useBrowsers() {
  const [browsers, setBrowsers] = useState<DetectedBrowser[]>([]);
  const [browserAudio, setBrowserAudio] = useState<
    Record<string, AudioSessionInfoDto>
  >({});
  const [browserProfiles, setBrowserProfiles] =
    useState<ProfilesByBrowser>(NO_PROFILES);

  const refresh = useCallback(async () => {
    try {
      const payload = await invoke<BrowsersUpdatePayload>("get_browsers");
      applyPayload(payload, setBrowsers, setBrowserAudio, setBrowserProfiles);
    } catch {
      setBrowsers((prev) => (prev.length === 0 ? prev : []));
      setBrowserAudio((prev) =>
        Object.keys(prev).length === 0 ? prev : {},
      );
      setBrowserProfiles(NO_PROFILES);
    }
  }, []);

  const focusDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let unlisten: UnlistenFn | undefined;

    // While the dashboard is hidden behind the widget chip (see
    // `shared/dormant.ts`) the newest payload is kept aside rather than
    // rendered: the feed ticks several times a second while anything plays,
    // and rendering it into a window nobody can see is pure waste. Only the
    // main window is ever dormant; in every other window this is a no-op.
    let pending: BrowsersUpdatePayload | null = null;

    void listen<BrowsersUpdatePayload>(BROWSERS_UPDATE_EVENT, (ev) => {
      if (isDormant()) {
        pending = ev.payload;
        return;
      }
      pending = null;
      applyPayload(ev.payload, setBrowsers, setBrowserAudio, setBrowserProfiles);
    }).then((u) => {
      unlisten = u;
    });

    // Back on screen: show the newest state at once, then ask Rust for a
    // fresh snapshot so nothing that happened in between can be missed.
    const offWake = onWake(() => {
      const latest = pending;
      pending = null;
      if (latest) {
        applyPayload(latest, setBrowsers, setBrowserAudio, setBrowserProfiles);
      }
      // Not `refresh()`: that one empties the list when the read fails, which
      // is right for a first load and wrong for a dashboard that already has
      // good data on screen.
      void invoke<BrowsersUpdatePayload>("get_browsers")
        .then((payload) => {
          if (isDormant()) return;
          applyPayload(payload, setBrowsers, setBrowserAudio, setBrowserProfiles);
        })
        .catch(() => {});
    });

    void refresh();

    const onFocus = () => {
      if (focusDebounceRef.current !== null) return;
      focusDebounceRef.current = setTimeout(() => {
        focusDebounceRef.current = null;
        void invoke("request_browser_sync").catch(() => {});
      }, 200);
    };

    window.addEventListener("focus", onFocus);

    return () => {
      void unlisten?.();
      offWake();
      window.removeEventListener("focus", onFocus);
      if (focusDebounceRef.current !== null) {
        clearTimeout(focusDebounceRef.current);
      }
    };
  }, [refresh]);

  return { browsers, browserAudio, browserProfiles, refresh };
}
