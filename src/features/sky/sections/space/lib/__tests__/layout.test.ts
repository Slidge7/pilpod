import { describe, expect, it } from "vitest";
import type { BrowserTab, DetectedBrowser } from "../../../../../../types/media";
import type { MediaItem, Playlist } from "../../../../../vault";
import { buildSpaceWorld, matchesCard, MAX_CARD_Y, MIN_CARD_Y } from "../layout";
const tab = (tabId: number, windowId = 1): BrowserTab => ({
  tabId,
  windowId,
  title: `Tab ${tabId}`,
  url: `https://example.com/${tabId}`,
  index: tabId,
});
const browser = (id: string, tabs: BrowserTab[] = []): DetectedBrowser => ({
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
const playlist = (id: string, itemIds: string[]): Playlist => ({
  id,
  name: id,
  itemIds,
  createdAtMs: 0,
  updatedAtMs: 0,
});
const media = (id: string): MediaItem => ({
  id,
  url: `https://example.com/${id}`,
  normalizedUrl: `https://example.com/${id}`,
  pageTitle: id,
  kind: "audio",
  addedAtMs: 0,
  playCount: 0,
});

describe("PilPod Space world", () => {
  it("places each browser in its own town and each real window in a district", () => {
    const world = buildSpaceWorld([browser("chrome", [tab(1), tab(2, 2)]), browser("edge", [tab(1)])], [], []);
    expect(world.towns.map((town) => town.id)).toEqual(["browser:chrome", "browser:edge", "playlists"]);
    expect(world.cards).toHaveLength(3);
    expect(new Set(world.cards.map((card) => card.id)).size).toBe(3);
    for (const card of world.cards) {
      const area = world.areas.find((area) => area.id === card.areaId)!;
      const town = world.towns.find((town) => town.id === card.townId)!;
      expect(card.x).toBeGreaterThan(area.x);
      expect(card.x).toBeLessThan(area.x + area.w);
      expect(card.z).toBeGreaterThan(area.z);
      expect(card.z).toBeLessThan(area.z + area.d);
      expect(area.x).toBeGreaterThan(town.x);
      expect(area.x + area.w).toBeLessThan(town.x + town.w);
      expect(area.z).toBeGreaterThan(town.z);
      expect(area.z + area.d).toBeLessThan(town.z + town.d);
    }
  });
  it("keeps every playlist in the dedicated town, with shared tracks represented in each district", () => {
    const world = buildSpaceWorld(
      [],
      [playlist("focus", ["song", "missing"]), playlist("later", ["song"]), playlist("empty", [])],
      [media("song")],
    );
    expect(world.towns).toHaveLength(1);
    expect(world.areas).toHaveLength(3);
    expect(world.cards).toHaveLength(2);
    expect(world.cards.every((card) => card.townId === "playlists")).toBe(true);
    expect(world.cards.map((card) => card.id).sort()).toEqual(["track:focus:song", "track:later:song"]);
  });
  it("does not expose tabs hidden by Sky's extension activation gate", () => {
    const locked = { ...browser("locked", [tab(1)]), activationState: "inactive" as const };
    const world = buildSpaceWorld([locked], [], []);
    expect(world.cards).toHaveLength(0);
    expect(world.towns.find((town) => town.browser)?.count).toBe(0);
  });
  it("does not rearrange cards when focus or media progress changes", () => {
    const a = browser("chrome", [tab(1), tab(2, 2)]);
    const b = {
      ...a,
      tabs: a.tabs.map((tab) => ({
        ...tab,
        windowFocused: tab.windowId === 2,
        media: { currentTime: 10, playbackState: "playing" },
      })),
    };
    const locations = (world: ReturnType<typeof buildSpaceWorld>) => world.cards.map(({ id, x, z }) => ({ id, x, z }));
    expect(locations(buildSpaceWorld([a], [], []))).toEqual(locations(buildSpaceWorld([b], [], [])));
  });
  it("clamps saved positions inside the owning district and supports persisted card height adjustment", () => {
    const a = browser("chrome", [tab(1), tab(2)]);
    const world = buildSpaceWorld([a], [], [], {
      "tab:chrome:1": { x: -9000, y: 480, z: 90000 },
      "tab:chrome:2": { x: 200, y: 99999, z: 300 },
    });
    const card1 = world.cards.find((c) => c.id === "tab:chrome:1")!;
    const card2 = world.cards.find((c) => c.id === "tab:chrome:2")!;
    const area = world.areas.find((area) => area.id === card1.areaId)!;
    expect(card1.x).toBeGreaterThan(area.x);
    expect(card1.z).toBeLessThan(area.z + area.d);
    expect(card1.y).toBe(480);
    expect(card2.y).toBe(MAX_CARD_Y);
    expect(buildSpaceWorld([a], [], [], { "tab:chrome:1": { x: 200, y: -500, z: 300 } }).cards[0].y).toBe(MIN_CARD_Y);
    expect(a.tabs[0]).toEqual(tab(1));
  });
  it("packs large browser towns without overlapping or dropping cards", () => {
    const world = buildSpaceWorld(
      Array.from({ length: 7 }, (_, b) =>
        browser(
          `browser${b}`,
          Array.from({ length: 75 }, (_, i) => tab(i, i % 3)),
        ),
      ),
      [],
      [],
    );
    expect(world.cards).toHaveLength(525);
    for (const a of world.towns)
      for (const b of world.towns)
        if (a.id !== b.id) {
          const overlaps = a.x < b.x + b.w && a.x + a.w > b.x && a.z < b.z + b.d && a.z + a.d > b.z;
          expect(overlaps).toBe(false);
        }
  });
  it("searches live media and saved tracks without modifying the world", () => {
    const a = browser("Chrome", [
      { ...tab(1), media: { title: "Night Drive", artist: "Luna", playbackState: "paused" } },
    ]);
    const world = buildSpaceWorld([a], [playlist("Focus", ["song"])], [{ ...media("song"), artist: "Luna" }]);
    expect(world.cards.filter((card) => matchesCard(card, "luna"))).toHaveLength(2);
    expect(world.cards.filter((card) => matchesCard(card, "CHROME night"))).toHaveLength(1);
    expect(world.cards.filter((card) => matchesCard(card, "missing"))).toHaveLength(0);
  });
});
