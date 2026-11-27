import type { BrowserTab, DetectedBrowser } from "../../../../../types/media";
import type { MediaItem, Playlist } from "../../../../vault";
import { buildSpaceWorld, type CardPositions, type SpaceWorld } from "../lib/layout";

/** Test fixtures: a small real Space world built by `buildSpaceWorld`. Not shipped. */

export const tab = (tabId: number, windowId = 1, playing = false): BrowserTab => ({
  tabId,
  windowId,
  title: `Tab ${tabId}`,
  url: `https://example.com/${tabId}`,
  index: tabId,
  ...(playing ? { media: { title: `Song ${tabId}`, playbackState: "playing" } } : {}),
});

export const browser = (id: string, tabs: BrowserTab[] = []): DetectedBrowser => ({
  id,
  osBrowserId: id,
  displayName: id,
  tabs,
  running: true,
  extensionConnected: true,
  extensionInstalled: true,
  activationState: "active",
  tabCount: tabs.length,
  lastSyncSecs: 0,
});

export const playlist = (id: string, itemIds: string[]): Playlist => ({
  id,
  name: id,
  itemIds,
  createdAtMs: 0,
  updatedAtMs: 0,
});

export const media = (id: string): MediaItem => ({
  id,
  url: `https://example.com/${id}`,
  normalizedUrl: `https://example.com/${id}`,
  pageTitle: id,
  kind: "audio",
  addedAtMs: 0,
  playCount: 0,
});

/** Two browsers (one with two windows, one tab playing) and one playlist. */
export function testWorld(positions: CardPositions = {}): SpaceWorld {
  return buildSpaceWorld(
    [browser("brave", [tab(1, 1), tab(2, 1, true), tab(3, 2)]), browser("chrome", [tab(10, 7), tab(11, 7)])],
    [playlist("mix", ["a", "b"])],
    [media("a"), media("b")],
    positions,
  );
}
