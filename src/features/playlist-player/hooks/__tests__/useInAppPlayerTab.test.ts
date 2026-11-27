import { describe, expect, it } from "vitest";
import { IDLE_MEDIA, type InAppMedia } from "../../../player-window/types";
import { INAPP_BROWSER_ID } from "../../types";
import { inAppMediaToTab } from "../useInAppPlayerTab";

function activeMedia(over: Partial<InAppMedia> = {}): InAppMedia {
  return {
    ...IDLE_MEDIA,
    active: true,
    loading: false,
    url: "https://www.youtube.com/watch?v=abc123",
    title: "Track One",
    artist: "Artist A",
    playbackState: "playing",
    duration: 210,
    currentTime: 42,
    volume: 80,
    muted: false,
    canSeek: true,
    canPip: true,
    inPip: false,
    ...over,
  };
}

describe("inAppMediaToTab", () => {
  it("returns null when no in-app session is active", () => {
    expect(inAppMediaToTab(IDLE_MEDIA)).toBeNull();
  });

  it("omits media while loading so the card waits for media info", () => {
    const tab = inAppMediaToTab(activeMedia({ loading: true, playbackState: "none" }));
    expect(tab).not.toBeNull();
    expect(tab?.browserId).toBe(INAPP_BROWSER_ID);
    expect(tab?.media).toBeUndefined();
    expect(tab?.audible).toBe(false);
  });

  it("maps active playing media to the BrowserTab shape for PlaylistPlayerCard and Space", () => {
    const tab = inAppMediaToTab(activeMedia());
    expect(tab).not.toBeNull();
    expect(tab?.browserId).toBe(INAPP_BROWSER_ID);
    expect(tab?.tabId).toBe(1);
    expect(tab?.audible).toBe(true);
    expect(tab?.media).toMatchObject({
      playbackState: "playing",
      title: "Track One",
      artist: "Artist A",
      duration: 210,
      currentTime: 42,
      tabVolume: 80,
      tabMuted: false,
      canSeek: true,
      canPip: true,
      canNext: false,
      canPrev: false,
      inPip: false,
    });
  });

  it("marks muted playback as not audible", () => {
    const tab = inAppMediaToTab(activeMedia({ muted: true }));
    expect(tab?.audible).toBe(false);
    expect(tab?.muted).toBe(true);
    expect(tab?.media?.tabMuted).toBe(true);
  });
});
