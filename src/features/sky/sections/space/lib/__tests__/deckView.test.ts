import { describe, expect, it } from "vitest";
import { IDLE_PLAYER_STATE, type PlayerStateDto } from "../../../../../playlist-player";
import type { MediaItem, Playlist } from "../../../../../vault";
import type { TabMedia } from "../../../../../../types/media";
import { deckView, seekTarget } from "../deckView";

const item = (id: string, title: string) =>
  ({ id, url: `https://x.test/${id}`, normalizedUrl: id, pageTitle: title, kind: "video", addedAtMs: 0 }) as MediaItem;
const items = new Map([
  ["a", item("a", "First")],
  ["b", item("b", "Second")],
  ["c", item("c", "Third")],
]);
const playlist: Playlist = { id: "p1", name: "Focus", createdAtMs: 0, updatedAtMs: 0, itemIds: ["a", "b", "c"] };
const playing: PlayerStateDto = {
  ...IDLE_PLAYER_STATE,
  active: true,
  playlistId: "p1",
  status: "ready",
  currentItemId: "b",
  trackNumber: 2,
  totalTracks: 3,
};

const view = (player: Partial<PlayerStateDto>, media: TabMedia | null = null) =>
  deckView({ player: { ...playing, ...player }, playlist, items, media, playing: true, where: "In PilPod" });

describe("playlist deck view", () => {
  it("shows the current track, its number and what comes next", () => {
    const v = view({});
    expect(v).toMatchObject({
      playlistName: "Focus",
      title: "Second",
      trackLabel: "Track 2 of 3",
      status: null,
      upNext: "Third",
      where: "In PilPod",
      progress: null,
    });
  });

  it("knows what comes next at the end, with repeat, and not under shuffle", () => {
    expect(view({ currentItemId: "c" }).upNext).toBeNull();
    expect(view({ currentItemId: "c", repeat: "all" }).upNext).toBe("First");
    expect(view({ repeat: "one" }).upNext).toBe("Second");
    expect(view({ shuffle: true }).upNext).toBeNull();
  });

  it("shows progress from the tab's media and seeks by fraction", () => {
    const v = view({}, { playbackState: "playing", currentTime: 72, duration: 220 });
    expect(v.progress).toMatchObject({ current: 72, duration: 220, label: "1:12 / 3:40", canSeek: true });
    expect(v.progress?.ratio).toBeCloseTo(72 / 220, 6);
    expect(seekTarget(v.progress!, 0.5)).toBe(110);
    expect(seekTarget(v.progress!, 1.4)).toBe(220);
    expect(seekTarget(v.progress!, -1)).toBe(0);
    expect(view({}, { playbackState: "playing", currentTime: 5, duration: 0 }).progress).toBeNull();
    expect(view({}, { playbackState: "playing", currentTime: 5, duration: 10, canSeek: false }).progress?.canSeek).toBe(
      false,
    );
  });

  it("says when the player is opening, ended or failed", () => {
    expect(view({ status: "opening", target: "inApp" }).status).toBe("Opening the player window…");
    expect(view({ status: "opening", target: "browser" }).status).toBe("Opening the player tab…");
    expect(view({ status: "ended" }).status).toBe("Playlist ended");
    expect(view({ status: "error", error: "playlist_empty" }).status).toBe("This playlist has no playable items.");
  });
});
