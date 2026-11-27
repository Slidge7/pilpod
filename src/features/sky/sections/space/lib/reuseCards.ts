import type { BrowserTab, DetectedBrowser } from "../../../../../types/media";
import { browserDisplayLabel } from "../../../../media-dashboard";
import type { MediaItem, Playlist } from "../../../../vault";
import { visibleTabs } from "../../../data/browserStats";
import { sameCardTab } from "../../../ui/tab-card/cardRules";
import { buildSpaceWorld, type CardPositions, type SpaceCard, type SpaceWorld } from "./layout";

/**
 * Keeps a card's object from one world to the next when nothing it shows changed.
 *
 * The browser stream arrives as fresh objects several times a second while anything
 * plays, and the world is rebuilt from it. Without this, every mounted card would
 * re-render on every update (each card is a new object), which with hundreds of cards
 * is wasted work, and in React's development build piles up a performance entry per
 * card per update until the page runs out of memory (found in P3 with 500 test cards).
 *
 * A card is reused when it is in the same place and district and shows the same tab
 * (`sameCardTab`, the rule TabCard itself renders by) in the same browser, or the same
 * playlist item.
 */
export function createCardReuser(): (next: SpaceWorld) => SpaceWorld {
  let previous = new Map<string, SpaceCard>();
  return (next) => {
    const cards = next.cards;
    const byId = new Map<string, SpaceCard>();
    for (let i = 0; i < cards.length; i++) {
      const old = previous.get(cards[i].id);
      if (old && sameCard(old, cards[i])) cards[i] = old;
      byId.set(cards[i].id, cards[i]);
    }
    previous = byId;
    return next;
  };
}

export function sameCard(a: SpaceCard, b: SpaceCard): boolean {
  if (a === b) return true;
  if (
    a.id !== b.id ||
    a.areaId !== b.areaId ||
    a.townId !== b.townId ||
    a.hue !== b.hue ||
    a.x !== b.x ||
    a.y !== b.y ||
    a.z !== b.z
  ) {
    return false;
  }
  if (a.kind === "tab" && b.kind === "tab") {
    return (
      a.browser.id === b.browser.id &&
      browserDisplayLabel(a.browser) === browserDisplayLabel(b.browser) &&
      sameCardTab(a.tab, b.tab)
    );
  }
  if (a.kind === "track" && b.kind === "track") return a.item === b.item && a.playlist === b.playlist;
  return false;
}

/**
 * True when `a` and `b` produce the exact same Space town/district/card layout geometry
 * (same browsers, labels, window focus, visible tab ids, window assignments and indices),
 * ignoring per-tab media progress (`currentTime`) and title/artwork updates.
 */
function sameBrowserStructure(a: readonly DetectedBrowser[], b: readonly DetectedBrowser[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  const byId = new Map<string, DetectedBrowser>();
  for (let i = 0; i < a.length; i++) byId.set(a[i].id, a[i]);
  for (let i = 0; i < b.length; i++) {
    const nb = b[i];
    const ob = byId.get(nb.id);
    if (!ob) return false;
    if (ob.displayName !== nb.displayName || browserDisplayLabel(ob) !== browserDisplayLabel(nb)) return false;
    const oldTabs = visibleTabs(ob);
    const newTabs = visibleTabs(nb);
    if (oldTabs.length !== newTabs.length) return false;
    for (let j = 0; j < oldTabs.length; j++) {
      const ot = oldTabs[j];
      const nt = newTabs[j];
      if (
        ot.tabId !== nt.tabId ||
        ot.windowId !== nt.windowId ||
        Boolean(ot.windowFocused) !== Boolean(nt.windowFocused) ||
        ot.index !== nt.index
      ) {
        return false;
      }
    }
  }
  return true;
}

export type WorldCacheResult = {
  world: SpaceWorld;
  /** True only when `buildSpaceWorld` actually ran (false on progress-only / no-op ticks). */
  rebuilt: boolean;
};

/**
 * Memoised world builder (SPACE-107): skips `buildSpaceWorld` completely on playback
 * progress updates when browser/window/tab layout, playlists, media items and saved
 * card positions have not changed.
 *
 * - Sub-second ticks (`sameCardTab` matches every tab): returns the exact previous
 *   `SpaceWorld` reference so neither React nor `SpaceEngine.setWorld` does any work.
 * - Whole-second ticks / metadata updates with unchanged geometry: patches only the
 *   changed tab card(s) in place without running `buildSpaceWorld`.
 */
export function createWorldCache(
  build: typeof buildSpaceWorld = buildSpaceWorld,
): (
  browsers: readonly DetectedBrowser[],
  playlists: readonly Playlist[],
  media: readonly MediaItem[],
  positions?: CardPositions,
) => WorldCacheResult {
  const reuse = createCardReuser();
  let lastBrowsers: readonly DetectedBrowser[] | null = null;
  let lastPlaylists: readonly Playlist[] | null = null;
  let lastMedia: readonly MediaItem[] | null = null;
  let lastPositions: CardPositions | undefined = undefined;
  let lastWorld: SpaceWorld | null = null;

  return (browsers, playlists, media, positions = {}) => {
    if (
      lastWorld &&
      lastBrowsers &&
      lastPlaylists === playlists &&
      lastMedia === media &&
      lastPositions === positions &&
      sameBrowserStructure(lastBrowsers, browsers)
    ) {
      const tabLookup = new Map<string, { tab: BrowserTab; browser: DetectedBrowser }>();
      for (let i = 0; i < browsers.length; i++) {
        const b = browsers[i];
        const tabs = visibleTabs(b);
        for (let j = 0; j < tabs.length; j++) {
          tabLookup.set(`tab:${b.id}:${tabs[j].tabId}`, { tab: tabs[j], browser: b });
        }
      }

      let patched: SpaceCard[] | null = null;
      const cards = lastWorld.cards;
      for (let i = 0; i < cards.length; i++) {
        const card = cards[i];
        if (card.kind !== "tab") continue;
        const fresh = tabLookup.get(card.id);
        if (!fresh || sameCardTab(card.tab, fresh.tab)) continue;
        if (!patched) patched = cards.slice();
        patched[i] = { ...card, tab: fresh.tab, browser: fresh.browser };
      }

      lastBrowsers = browsers;
      if (!patched) {
        return { world: lastWorld, rebuilt: false };
      }
      lastWorld = reuse({ ...lastWorld, cards: patched });
      return { world: lastWorld, rebuilt: false };
    }

    lastBrowsers = browsers;
    lastPlaylists = playlists;
    lastMedia = media;
    lastPositions = positions;
    lastWorld = reuse(build(browsers, playlists, media, positions));
    return { world: lastWorld, rebuilt: true };
  };
}
